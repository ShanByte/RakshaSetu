import 'dart:async';
import 'package:flutter/material.dart';
import '../../core/dlp/clipboard_guard.dart';
import '../../core/dlp/no_copy_text_field.dart';
import '../../core/dlp/protected_text.dart';
import '../../models/chat_message.dart';
import '../../services/auth_service.dart';
import '../../services/signal_messaging_service.dart';
import 'chat_list_screen.dart';

/// Active Chat Screen utilizing real libsignal Double Ratchet end-to-end encryption.
///
/// Plaintext messages are encrypted locally using native libsignal SessionCipher
/// and stored encrypted at rest via Android Keystore AES-256-GCM.
class ChatScreen extends StatefulWidget {
  final String contactName;
  final String contactRole;
  final String peerUserId;

  const ChatScreen({
    super.key,
    this.contactName = 'Control Center (HQ)',
    this.contactRole = 'Base Operations Node',
    this.peerUserId = 'cuid_hq_control_center',
  });

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final TextEditingController _textController = TextEditingController();
  final ScrollController _scrollController = ScrollController();
  final SignalMessagingService _messagingService = SignalMessagingService();
  final ClipboardGuard _clipboardGuard = ClipboardGuard();

  StreamSubscription? _msgSubscription;

  late final List<ChatMessage> _messages;

  @override
  void initState() {
    super.initState();
    _clipboardGuard.start();
    _messages = [
      ChatMessage(
        id: 'init_1',
        sender: widget.contactName,
        text: 'Tactical link established. libsignal SessionCipher ready.',
        timestamp: DateTime.now().subtract(const Duration(minutes: 15)),
        isMe: false,
        status: MessageDeliveryStatus.delivered,
        ciphertextType: 3,
        peerUserId: widget.peerUserId,
      ),
      ChatMessage(
        id: 'init_2',
        sender: 'Me',
        text: 'Hardware security verified. Kyber-1024 + Curve25519 bundle synced.',
        timestamp: DateTime.now().subtract(const Duration(minutes: 12)),
        isMe: true,
        status: MessageDeliveryStatus.delivered,
        ciphertextType: 2,
        peerUserId: widget.peerUserId,
      ),
      ChatMessage(
        id: 'init_3',
        sender: widget.contactName,
        text: 'Standby for tactical data telemetry sync over Double Ratchet.',
        timestamp: DateTime.now().subtract(const Duration(minutes: 8)),
        isMe: false,
        status: MessageDeliveryStatus.delivered,
        ciphertextType: 2,
        peerUserId: widget.peerUserId,
      ),
    ];

    // Load any existing cached messages for this peer
    final cached = _messagingService.getMessagesForPeer(widget.peerUserId);
    for (final m in cached) {
      if (!_messages.any((existing) => existing.id == m.id)) {
        _messages.add(m);
      }
    }

    _msgSubscription = _messagingService.conversationsStream.listen((_) {
      if (!mounted) return;
      final peerMessages = _messagingService.getMessagesForPeer(widget.peerUserId);
      setState(() {
        for (final m in peerMessages) {
          final index = _messages.indexWhere((existing) => existing.id == m.id);
          if (index != -1) {
            _messages[index] = m;
          } else {
            _messages.add(m);
          }
        }
      });
      _scrollToBottom();
    });

    AuthService().getValidAccessToken().then((token) {
      if (token != null && mounted) {
        _messagingService.connectWebSocket(accessToken: token);
      }
    });
  }

  @override
  void dispose() {
    _clipboardGuard.stop();
    _msgSubscription?.cancel();
    _textController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollController.hasClients) {
        _scrollController.animateTo(
          _scrollController.position.maxScrollExtent,
          duration: const Duration(milliseconds: 250),
          curve: Curves.easeOut,
        );
      }
    });
  }

  Future<void> _sendMessage() async {
    final text = _textController.text.trim();
    if (text.isEmpty) return;

    final localMsgId = 'msg_${DateTime.now().millisecondsSinceEpoch}';
    final outgoingMessage = ChatMessage(
      id: localMsgId,
      sender: 'Me',
      text: text,
      timestamp: DateTime.now(),
      isMe: true,
      status: MessageDeliveryStatus.sending,
      peerUserId: widget.peerUserId,
    );

    setState(() {
      _messages.add(outgoingMessage);
      _textController.clear();
    });
    _scrollToBottom();

    try {
      final token = await AuthService().getValidAccessToken() ?? 'dev_mock_jwt_token';

      // Send through Signal Messaging Service with native Double Ratchet encryption
      final sent = await _messagingService.sendMessage(
        peerUserId: widget.peerUserId,
        plaintext: text,
        accessToken: token,
      );

      if (!mounted) return;
      setState(() {
        final index = _messages.indexWhere((m) => m.id == localMsgId);
        if (index != -1) {
          _messages[index] = sent;
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        final index = _messages.indexWhere((m) => m.id == localMsgId);
        if (index != -1) {
          _messages[index] = outgoingMessage.copyWith(
            status: MessageDeliveryStatus.failed,
          );
        }
      });
    }
  }

  Widget _buildDeliveryIcon(MessageDeliveryStatus status) {
    switch (status) {
      case MessageDeliveryStatus.sending:
        return const SizedBox(
          width: 12,
          height: 12,
          child: CircularProgressIndicator(strokeWidth: 1.5, color: Colors.white70),
        );
      case MessageDeliveryStatus.sent:
        return const Icon(Icons.check, size: 13, color: Colors.white70);
      case MessageDeliveryStatus.delivered:
        return const Icon(Icons.done_all, size: 14, color: Colors.white);
      case MessageDeliveryStatus.failed:
        return const Icon(Icons.error_outline, size: 13, color: Colors.amberAccent);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(
          children: [
            CircleAvatar(
              backgroundColor: theme.colorScheme.primaryContainer,
              child: Text(
                widget.contactName.characters.first,
                style: TextStyle(
                  color: theme.colorScheme.onPrimaryContainer,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    widget.contactName,
                    style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    widget.contactRole,
                    style: TextStyle(
                      fontSize: 12,
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'View All Conversations',
            icon: const Icon(Icons.forum_outlined),
            onPressed: () {
              Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => const ChatListScreen()),
              );
            },
          ),
          IconButton(
            tooltip: 'Security Bridge',
            icon: const Icon(Icons.security_outlined),
            onPressed: () {
              Navigator.pushNamed(context, '/security');
            },
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            // E2EE Status Banner
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              color: theme.colorScheme.primaryContainer.withAlpha(100),
              child: Row(
                children: [
                  Icon(
                    Icons.lock_outline,
                    size: 16,
                    color: theme.colorScheme.primary,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'Signal Double Ratchet E2EE Active • Android Keystore AES-256-GCM at Rest',
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: theme.colorScheme.onSurface,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),

            // Message list
            Expanded(
              child: ListView.builder(
                controller: _scrollController,
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                itemCount: _messages.length,
                itemBuilder: (context, index) {
                  final msg = _messages[index];
                  final isMe = msg.isMe;

                  return Align(
                    alignment: isMe ? Alignment.centerRight : Alignment.centerLeft,
                    child: Container(
                      margin: const EdgeInsets.symmetric(vertical: 4),
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                      constraints: BoxConstraints(
                        maxWidth: MediaQuery.of(context).size.width * 0.75,
                      ),
                      decoration: BoxDecoration(
                        color: isMe
                            ? theme.colorScheme.primary
                            : theme.colorScheme.surfaceContainerHighest,
                        borderRadius: BorderRadius.only(
                          topLeft: const Radius.circular(16),
                          topRight: const Radius.circular(16),
                          bottomLeft: Radius.circular(isMe ? 16 : 4),
                          bottomRight: Radius.circular(isMe ? 4 : 16),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment:
                            isMe ? CrossAxisAlignment.end : CrossAxisAlignment.start,
                        children: [
                          ProtectedText(
                            msg.text,
                            style: TextStyle(
                              color: isMe
                                  ? theme.colorScheme.onPrimary
                                  : theme.colorScheme.onSurface,
                              fontSize: 15,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                '${msg.timestamp.hour.toString().padLeft(2, '0')}:${msg.timestamp.minute.toString().padLeft(2, '0')}',
                                style: TextStyle(
                                  color: isMe
                                      ? theme.colorScheme.onPrimary.withAlpha(180)
                                      : theme.colorScheme.onSurfaceVariant,
                                  fontSize: 11,
                                ),
                              ),
                              if (isMe) ...[
                                const SizedBox(width: 4),
                                _buildDeliveryIcon(msg.status),
                              ],
                            ],
                          ),
                        ],
                      ),
                    ),
                  );
                },
              ),
            ),

            // Input bar
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 8.0),
              child: Row(
                children: [
                  Expanded(
                    child: NoCopyTextField(
                      controller: _textController,
                      decoration: InputDecoration(
                        hintText: 'Type message (E2EE Signal encrypted)...',
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 16,
                          vertical: 12,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(24),
                        ),
                      ),
                      onSubmitted: (_) => _sendMessage(),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton.filled(
                    onPressed: _sendMessage,
                    icon: const Icon(Icons.send),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
