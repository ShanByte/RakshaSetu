import 'package:flutter/material.dart';
import '../../models/contact.dart';
import '../chat/chat_screen.dart';

/// Screen listing verified contacts and operational nodes.
class ContactsScreen extends StatelessWidget {
  const ContactsScreen({super.key});

  static const List<ContactItem> _contacts = [
    ContactItem(
      id: 'node_hq_01',
      name: 'Command Control Center',
      role: 'Operations HQ',
      status: 'Active Relay',
      isOnline: true,
    ),
    ContactItem(
      id: 'node_fld_02',
      name: 'Commander R. Verma',
      role: 'Field Director',
      status: 'In Sector 4',
      isOnline: true,
    ),
    ContactItem(
      id: 'node_med_03',
      name: 'Dr. S. Nair',
      role: 'Medical Response',
      status: 'Field Hospital',
      isOnline: false,
    ),
    ContactItem(
      id: 'node_res_04',
      name: 'Rescue Squad Alpha',
      role: 'Rapid Deployment',
      status: 'Standby',
      isOnline: true,
    ),
    ContactItem(
      id: 'node_log_05',
      name: 'Logistics Division',
      role: 'Supply Chain Node',
      status: 'Offline',
      isOnline: false,
    ),
  ];

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Contacts & Nodes'),
        actions: [
          IconButton(
            icon: const Icon(Icons.security_outlined),
            tooltip: 'Security Bridge',
            onPressed: () {
              Navigator.pushNamed(context, '/security');
            },
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 8.0),
              child: SearchBar(
                leading: const Icon(Icons.search),
                hintText: 'Search contacts by name or callsign...',
                elevation: const WidgetStatePropertyAll(0.5),
              ),
            ),
            Expanded(
              child: ListView.separated(
                itemCount: _contacts.length,
                separatorBuilder: (context, index) => const Divider(height: 1),
                itemBuilder: (context, index) {
                  final contact = _contacts[index];

                  return ListTile(
                    leading: Stack(
                      children: [
                        CircleAvatar(
                          backgroundColor: theme.colorScheme.primaryContainer,
                          child: Text(
                            contact.name.characters.first,
                            style: TextStyle(
                              color: theme.colorScheme.onPrimaryContainer,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                        Positioned(
                          right: 0,
                          bottom: 0,
                          child: Container(
                            width: 12,
                            height: 12,
                            decoration: BoxDecoration(
                              color: contact.isOnline ? Colors.green : Colors.grey,
                              shape: BoxShape.circle,
                              border: Border.all(
                                color: theme.colorScheme.surface,
                                width: 2,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                    title: Text(
                      contact.name,
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                    subtitle: Text('${contact.role} • ${contact.status}'),
                    trailing: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        IconButton(
                          icon: const Icon(Icons.chat_bubble_outline),
                          tooltip: 'Open Chat',
                          onPressed: () {
                            Navigator.push(
                              context,
                              MaterialPageRoute(
                                builder: (_) => ChatScreen(
                                  contactName: contact.name,
                                  contactRole: contact.role,
                                ),
                              ),
                            );
                          },
                        ),
                      ],
                    ),
                    onTap: () {
                      Navigator.push(
                        context,
                        MaterialPageRoute(
                          builder: (_) => ChatScreen(
                            contactName: contact.name,
                            contactRole: contact.role,
                          ),
                        ),
                      );
                    },
                  );
                },
              ),
            ),
          ],
        ),
      ),
      floatingActionButton: FloatingActionButton(
        onPressed: () {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('Contact sync will connect to decentralized registry.'),
            ),
          );
        },
        child: const Icon(Icons.person_add_outlined),
      ),
    );
  }
}
