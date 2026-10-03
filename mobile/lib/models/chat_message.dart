enum MessageDeliveryStatus {
  sending,
  sent,
  delivered,
  failed,
}

/// Represents a chat message item for UI display.
class ChatMessage {
  final String id;
  final String sender;
  final String text;
  final DateTime timestamp;
  final bool isMe;
  final MessageDeliveryStatus status;
  final int? ciphertextType;
  final String? peerUserId;

  const ChatMessage({
    required this.id,
    required this.sender,
    required this.text,
    required this.timestamp,
    required this.isMe,
    this.status = MessageDeliveryStatus.delivered,
    this.ciphertextType,
    this.peerUserId,
  });

  ChatMessage copyWith({
    String? id,
    String? sender,
    String? text,
    DateTime? timestamp,
    bool? isMe,
    MessageDeliveryStatus? status,
    int? ciphertextType,
    String? peerUserId,
  }) {
    return ChatMessage(
      id: id ?? this.id,
      sender: sender ?? this.sender,
      text: text ?? this.text,
      timestamp: timestamp ?? this.timestamp,
      isMe: isMe ?? this.isMe,
      status: status ?? this.status,
      ciphertextType: ciphertextType ?? this.ciphertextType,
      peerUserId: peerUserId ?? this.peerUserId,
    );
  }
}
