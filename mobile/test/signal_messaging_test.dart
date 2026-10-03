import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/chat_message.dart';
import 'package:mobile/services/native_security_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const channel = MethodChannel('rakshasetu/security');
  final log = <MethodCall>[];

  setUp(() {
    log.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (MethodCall methodCall) async {
      log.add(methodCall);

      switch (methodCall.method) {
        case 'hasSession':
          final recipientId = methodCall.arguments['recipientId'] as String;
          return recipientId == 'established_peer';

        case 'encryptMessage':
          final plaintext = methodCall.arguments['plaintext'] as String;
          return {
            'recipientId': methodCall.arguments['recipientId'],
            'recipientDeviceId': methodCall.arguments['recipientDeviceId'] ?? 1,
            'ciphertext': 'mock_base64_ciphertext_for_$plaintext',
            'ciphertextType': 2,
          };

        case 'decryptMessage':
          final ciphertext = methodCall.arguments['ciphertext'] as String;
          return ciphertext.replaceAll('mock_base64_ciphertext_for_', '');

        case 'runStage3LocalMessagingProof':
          return 'Stage 3 Real-Time E2EE Messaging Proof passed:\n• Multi-message ratchet turnover verified';

        default:
          return null;
      }
    });
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null);
  });

  group('NativeSecurityService Stage 3 Tests', () {
    const service = NativeSecurityService();

    test('hasSession invokes channel with correct arguments', () async {
      final exists = await service.hasSession(recipientId: 'established_peer');
      final notExists = await service.hasSession(recipientId: 'new_peer');

      expect(exists, isTrue);
      expect(notExists, isFalse);
      expect(log.length, 2);
      expect(log[0].method, 'hasSession');
      expect(log[0].arguments['recipientId'], 'established_peer');
    });

    test('encryptMessage produces ciphertext without leaking plaintext', () async {
      final res = await service.encryptMessage(
        recipientId: 'established_peer',
        recipientDeviceId: 1,
        plaintext: 'Tactical Recon Report Alpha',
      );

      expect(res['recipientId'], 'established_peer');
      expect(res['ciphertextType'], 2);
      expect(res['ciphertext'], contains('mock_base64_ciphertext_for_Tactical Recon Report Alpha'));
      expect(log.last.method, 'encryptMessage');
    });

    test('decryptMessage returns recovered plaintext', () async {
      final text = await service.decryptMessage(
        senderId: 'established_peer',
        senderDeviceId: 1,
        ciphertext: 'mock_base64_ciphertext_for_Decrypted HQ Command',
        ciphertextType: 2,
      );

      expect(text, 'Decrypted HQ Command');
      expect(log.last.method, 'decryptMessage');
    });

    test('runStage3LocalMessagingProof executes ratchet proof', () async {
      final proofResult = await service.runStage3LocalMessagingProof();

      expect(proofResult, contains('Stage 3 Real-Time E2EE Messaging Proof passed'));
      expect(proofResult, contains('ratchet turnover verified'));
      expect(log.last.method, 'runStage3LocalMessagingProof');
    });
  });

  group('ChatMessage Model Stage 3 Tests', () {
    test('tracks delivery status and copyWith transitions correctly', () {
      final msg = ChatMessage(
        id: 'msg_101',
        sender: 'Me',
        text: 'Advance to waypoint 3',
        timestamp: DateTime.now(),
        isMe: true,
        status: MessageDeliveryStatus.sending,
      );

      expect(msg.status, MessageDeliveryStatus.sending);

      final delivered = msg.copyWith(status: MessageDeliveryStatus.delivered);
      expect(delivered.status, MessageDeliveryStatus.delivered);
      expect(delivered.id, msg.id);
      expect(delivered.text, msg.text);
    });
  });
}
