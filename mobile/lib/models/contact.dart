/// Represents a contact / network node for UI display.
class ContactItem {
  final String id;
  final String name;
  final String role;
  final String status;
  final bool isOnline;

  const ContactItem({
    required this.id,
    required this.name,
    required this.role,
    required this.status,
    this.isOnline = false,
  });
}
