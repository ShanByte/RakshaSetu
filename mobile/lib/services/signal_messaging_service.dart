import 'dart:async';
import 'dart:convert';
import 'dart:io';
import '../models/chat_message.dart';
import 'native_security_service.dart';
import 'signal_key_exchange_service.dart';

/// Manages end-to-end encrypted messaging via native libsignal and backend relay.
///
/// CRYPTOGRAPHIC INVARIANTS:
/// - Plaintext NEVER leaves device memory unencrypted.
/// - Outgoing messages are encrypted locally into PreKeySignalMessage or SignalMessage.
/// - Incoming messages are decrypted locally by native libsignal SessionCipher.
/// - Backend operates purely as an encrypted zero-knowledge relay.
class SignalMessagingService {
  final NativeSecurityService _nativeSecurity;
  final SignalKeyExchangeService _keyExchangeService;
  final String _defaultBaseUrl;

  WebSocket? _webSocket;
  StreamSubscription? _wsSubscription;
  bool _isConnectingWs = false;

  // Stored messages per conversation: peerUserId -> List<ChatMessage>
  final Map<String, List<ChatMessage>> _conversationHistory = {};

  // Broadcast controller for message updates
  final StreamController<Map<String, List<ChatMessage>>> _conversationsController =
      StreamController<Map<String, List<ChatMessage>>>.broadcast();

  Stream<Map<String, List<ChatMessage>>> get conversationsStream =>
      _conversationsController.stream;

  SignalMessagingService({
    NativeSecurityService? nativeSecurity,
    SignalKeyExchangeService? keyExchangeService,
    String? baseUrl,
  })  : _nativeSecurity = nativeSecurity ?? const NativeSecurityService(),
        _keyExchangeService = keyExchangeService ?? SignalKeyExchangeService(),
        _defaultBaseUrl = baseUrl ?? 'http://10.0.2.2:3000';

  String get baseUrl => _defaultBaseUrl;

  List<ChatMessage> getMessagesForPeer(String peerUserId) {
    return List.unmodifiable(_conversationHistory[peerUserId] ?? []);
  }

  /// Connects to real-time WebSocket relay.
  Future<void> connectWebSocket({required String accessToken}) async {
    if (_webSocket != null || _isConnectingWs) return;
    _isConnectingWs = true;

    try {
      final wsUri = Uri.parse(
        '${_defaultBaseUrl.replaceFirst('http', 'ws')}/ws?token=$accessToken',
      );

      final socket = await WebSocket.connect(wsUri.toString()).timeout(
        const Duration(seconds: 5),
      );

      _webSocket = socket;
      _isConnectingWs = false;

      _wsSubscription = socket.listen(
        (data) async {
          await _handleIncomingWebSocketData(data, accessToken);
        },
        onError: (err) {
          _cleanupWebSocket();
        },
        onDone: () {
          _cleanupWebSocket();
        },
      );
    } catch (_) {
      _cleanupWebSocket();
    }
  }

  void _cleanupWebSocket() {
    _isConnectingWs = false;
    _wsSubscription?.cancel();
    _wsSubscription = null;
    try {
      _webSocket?.close();
    } catch (_) {}
    _webSocket = null;
  }

  Future<void> _handleIncomingWebSocketData(dynamic data, String accessToken) async {
    try {
      final raw = jsonDecode(data.toString()) as Map<String, dynamic>;
      final type = raw['type'] as String?;

      if (type == 'message') {
        final senderId = raw['senderId'] as String;
        final senderDeviceId = (raw['senderDeviceId'] as num?)?.toInt() ?? 1;
        final ciphertext = raw['ciphertext'] as String;
        final ciphertextType = (raw['ciphertextType'] as num?)?.toInt() ?? 2;
        final messageId = raw['id'] as String;
        final clientMsgId = raw['clientMessageId'] as String?;
        final timestampMs = (raw['timestamp'] as num?)?.toInt() ?? DateTime.now().millisecondsSinceEpoch;

        // Decrypt locally using native libsignal SessionCipher
        final decryptedText = await _nativeSecurity.decryptMessage(
          senderId: senderId,
          senderDeviceId: senderDeviceId,
          ciphertext: ciphertext,
          ciphertextType: ciphertextType,
        );

        final receivedMsg = ChatMessage(
          id: clientMsgId ?? messageId,
          sender: senderId,
          text: decryptedText,
          timestamp: DateTime.fromMillisecondsSinceEpoch(timestampMs),
          isMe: false,
          status: MessageDeliveryStatus.delivered,
          ciphertextType: ciphertextType,
          peerUserId: senderId,
        );

        _recordMessage(senderId, receivedMsg);

        // Acknowledge receipt
        await acknowledgeMessages(
          accessToken: accessToken,
          messageIds: [messageId],
        );
      } else if (type == 'delivery_ack') {
        final clientMsgId = raw['clientMessageId'] as String?;
        final messageId = raw['messageId'] as String?;
        _markMessageDelivered(clientMsgId: clientMsgId, messageId: messageId);
      }
    } catch (_) {
      // Ignore parse/decryption errors for non-message frames
    }
  }

  void _markMessageDelivered({String? clientMsgId, String? messageId}) {
    bool updated = false;
    for (final list in _conversationHistory.values) {
      for (int i = 0; i < list.length; i++) {
        final msg = list[i];
        if ((clientMsgId != null && msg.id == clientMsgId) ||
            (messageId != null && msg.id == messageId)) {
          list[i] = msg.copyWith(status: MessageDeliveryStatus.delivered);
          updated = true;
        }
      }
    }
    if (updated) {
      _conversationsController.add(Map.unmodifiable(_conversationHistory));
    }
  }

  void _recordMessage(String peerUserId, ChatMessage message) {
    final list = _conversationHistory.putIfAbsent(peerUserId, () => []);
    // Prevent duplicate entries
    if (!list.any((m) => m.id == message.id)) {
      list.add(message);
      _conversationsController.add(Map.unmodifiable(_conversationHistory));
    }
  }

  /// Sends an end-to-end encrypted Signal message to the target peer.
  ///
  /// Flow:
  /// 1. Check if session exists in native Keystore-backed store.
  /// 2. If not, fetch peer's public bundle from backend and establish session.
  /// 3. Native layer encrypts plaintext locally using Double Ratchet SessionCipher.
  /// 4. Ciphertext is dispatched to backend relay via WebSocket or REST.
  /// 5. Message delivery state is updated.
  Future<ChatMessage> sendMessage({
    required String peerUserId,
    required String plaintext,
    required String accessToken,
    int peerDeviceId = 1,
  }) async {
    final clientMessageId = 'msg_${DateTime.now().millisecondsSinceEpoch}';

    // Temporary local message item with 'sending' status
    final localMessage = ChatMessage(
      id: clientMessageId,
      sender: 'Me',
      text: plaintext,
      timestamp: DateTime.now(),
      isMe: true,
      status: MessageDeliveryStatus.sending,
      peerUserId: peerUserId,
    );
    _recordMessage(peerUserId, localMessage);

    try {
      // 1. Check if native Signal session exists
      final hasSession = await _nativeSecurity.hasSession(
        recipientId: peerUserId,
        recipientDeviceId: peerDeviceId,
      );

      if (!hasSession) {
        // Fetch pre-key bundle from backend
        final bundle = await _keyExchangeService.fetchPeerPreKeyBundle(
          accessToken: accessToken,
          peerUserId: peerUserId,
          baseUrl: _defaultBaseUrl,
        );

        // Establish session in PersistentSignalProtocolStore
        await _nativeSecurity.establishSessionWithBundle(
          targetUserId: peerUserId,
          targetDeviceId: peerDeviceId,
          bundle: bundle,
        );
      }

      // 2. Encrypt plaintext locally via libsignal
      final encryptionResult = await _nativeSecurity.encryptMessage(
        recipientId: peerUserId,
        recipientDeviceId: peerDeviceId,
        plaintext: plaintext,
      );

      final ciphertext = encryptionResult['ciphertext'] as String;
      final ciphertextType = (encryptionResult['ciphertextType'] as num).toInt();

      // 3. Dispatch to backend encrypted relay
      bool delivered = false;

      // Try active WebSocket first if open
      if (_webSocket != null && _webSocket!.readyState == WebSocket.open) {
        try {
          _webSocket!.add(
            jsonEncode({
              'type': 'send_message',
              'recipientId': peerUserId,
              'recipientDeviceId': peerDeviceId,
              'ciphertext': ciphertext,
              'ciphertextType': ciphertextType,
              'clientMessageId': clientMessageId,
            }),
          );
          delivered = true;
        } catch (_) {
          delivered = false;
        }
      }

      // Fallback or secondary dispatch via REST
      if (!delivered) {
        final restUrl = Uri.parse('$_defaultBaseUrl/api/v1/messages');
        final client = HttpClient();
        client.connectionTimeout = const Duration(seconds: 10);

        try {
          final request = await client.postUrl(restUrl);
          request.headers.contentType = ContentType.json;
          request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $accessToken');
          request.write(
            jsonEncode({
              'recipientId': peerUserId,
              'recipientDeviceId': peerDeviceId,
              'ciphertext': ciphertext,
              'ciphertextType': ciphertextType,
              'clientMessageId': clientMessageId,
            }),
          );

          final response = await request.close();
          final body = await response.transform(utf8.decoder).join();

          if (response.statusCode == 201) {
            final json = jsonDecode(body) as Map<String, dynamic>;
            delivered = json['status'] == 'delivered';
          }
        } finally {
          client.close();
        }
      }

      // Update message status
      final finalStatus = delivered
          ? MessageDeliveryStatus.delivered
          : MessageDeliveryStatus.sent;

      final updatedMessage = localMessage.copyWith(
        status: finalStatus,
        ciphertextType: ciphertextType,
      );

      _updateMessage(peerUserId, clientMessageId, updatedMessage);
      return updatedMessage;
    } catch (e) {
      final failedMessage = localMessage.copyWith(
        status: MessageDeliveryStatus.failed,
      );
      _updateMessage(peerUserId, clientMessageId, failedMessage);
      return failedMessage;
    }
  }

  void _updateMessage(String peerUserId, String msgId, ChatMessage updated) {
    final list = _conversationHistory[peerUserId];
    if (list != null) {
      final index = list.indexWhere((m) => m.id == msgId);
      if (index != -1) {
        list[index] = updated;
        _conversationsController.add(Map.unmodifiable(_conversationHistory));
      }
    }
  }

  /// Retrieves undelivered messages from backend REST relay and decrypts them.
  Future<List<ChatMessage>> fetchPendingMessages({
    required String accessToken,
  }) async {
    final targetUrl = Uri.parse('$_defaultBaseUrl/api/v1/messages?unreadOnly=true');
    final client = HttpClient();
    client.connectionTimeout = const Duration(seconds: 10);

    final decryptedList = <ChatMessage>[];

    try {
      final request = await client.getUrl(targetUrl);
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $accessToken');
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();

      if (response.statusCode == 200) {
        final data = jsonDecode(body) as Map<String, dynamic>;
        final messages = (data['messages'] as List<dynamic>?) ?? [];
        final ackIds = <String>[];

        for (final m in messages) {
          final msgMap = m as Map<String, dynamic>;
          final msgId = msgMap['id'] as String;
          final senderId = msgMap['senderId'] as String;
          final senderDeviceId = (msgMap['senderDeviceId'] as num?)?.toInt() ?? 1;
          final ciphertext = msgMap['ciphertext'] as String;
          final ciphertextType = (msgMap['ciphertextType'] as num?)?.toInt() ?? 2;
          final timestampMs = (msgMap['timestamp'] as num?)?.toInt() ?? DateTime.now().millisecondsSinceEpoch;

          try {
            final plaintext = await _nativeSecurity.decryptMessage(
              senderId: senderId,
              senderDeviceId: senderDeviceId,
              ciphertext: ciphertext,
              ciphertextType: ciphertextType,
            );

            final chatMsg = ChatMessage(
              id: msgId,
              sender: senderId,
              text: plaintext,
              timestamp: DateTime.fromMillisecondsSinceEpoch(timestampMs),
              isMe: false,
              status: MessageDeliveryStatus.delivered,
              ciphertextType: ciphertextType,
              peerUserId: senderId,
            );

            _recordMessage(senderId, chatMsg);
            decryptedList.add(chatMsg);
            ackIds.add(msgId);
          } catch (_) {
            // Decryption failure for this specific message
          }
        }

        if (ackIds.isNotEmpty) {
          await acknowledgeMessages(
            accessToken: accessToken,
            messageIds: ackIds,
          );
        }
      }
    } finally {
      client.close();
    }

    return decryptedList;
  }

  /// Acknowledges delivery of messages to backend.
  Future<void> acknowledgeMessages({
    required String accessToken,
    required List<String> messageIds,
  }) async {
    if (messageIds.isEmpty) return;

    final targetUrl = Uri.parse('$_defaultBaseUrl/api/v1/messages/ack');
    final client = HttpClient();
    client.connectionTimeout = const Duration(seconds: 10);

    try {
      final request = await client.postUrl(targetUrl);
      request.headers.contentType = ContentType.json;
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $accessToken');
      request.write(jsonEncode({'messageIds': messageIds}));
      final response = await request.close();
      await response.drain();
    } finally {
      client.close();
    }
  }

  void dispose() {
    _cleanupWebSocket();
    _conversationsController.close();
  }
}
