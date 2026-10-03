import 'package:flutter/material.dart';
import 'chat_screen.dart';

/// Screen listing recent conversations.
class ChatListScreen extends StatelessWidget {
  const ChatListScreen({super.key});

  static const List<Map<String, String>> _conversations = [
    {
      'name': 'Control Center (HQ)',
      'role': 'Base Operations Node',
      'lastMessage': 'Standby for tactical data telemetry sync.',
      'time': '10:45 AM',
      'unread': '2',
    },
    {
      'name': 'Field Team Alpha',
      'role': 'Forward Reconnaissance',
      'lastMessage': 'Perimeter patrol checkpoint reached.',
      'time': '09:30 AM',
      'unread': '0',
    },
    {
      'name': 'Emergency Medical Unit',
      'role': 'Support Division',
      'lastMessage': 'Medical supplies inventory updated.',
      'time': 'Yesterday',
      'unread': '1',
    },
    {
      'name': 'Disaster Response Squad 4',
      'role': 'Rescue Coordination',
      'lastMessage': 'Mesh relay channel established.',
      'time': 'Yesterday',
      'unread': '0',
    },
  ];

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Conversations'),
        actions: [
          IconButton(
            icon: const Icon(Icons.contacts_outlined),
            tooltip: 'Contacts',
            onPressed: () {
              Navigator.pushNamed(context, '/contacts');
            },
          ),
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
                hintText: 'Search chats or node callsigns...',
                elevation: const WidgetStatePropertyAll(0.5),
              ),
            ),
            Expanded(
              child: ListView.separated(
                itemCount: _conversations.length,
                separatorBuilder: (context, index) => const Divider(height: 1),
                itemBuilder: (context, index) {
                  final chat = _conversations[index];
                  final unreadCount = int.tryParse(chat['unread'] ?? '0') ?? 0;

                  return ListTile(
                    leading: CircleAvatar(
                      backgroundColor: theme.colorScheme.primaryContainer,
                      child: Text(
                        chat['name']!.characters.first,
                        style: TextStyle(
                          color: theme.colorScheme.onPrimaryContainer,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                    title: Text(
                      chat['name']!,
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                    subtitle: Text(
                      chat['lastMessage']!,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    trailing: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text(
                          chat['time']!,
                          style: theme.textTheme.labelSmall?.copyWith(
                            color: theme.colorScheme.outline,
                          ),
                        ),
                        if (unreadCount > 0) ...[
                          const SizedBox(height: 4),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(
                              color: theme.colorScheme.primary,
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Text(
                              '$unreadCount',
                              style: TextStyle(
                                color: theme.colorScheme.onPrimary,
                                fontSize: 11,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                    onTap: () {
                      Navigator.push(
                        context,
                        MaterialPageRoute(
                          builder: (_) => ChatScreen(
                            contactName: chat['name']!,
                            contactRole: chat['role']!,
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
          Navigator.pushNamed(context, '/contacts');
        },
        child: const Icon(Icons.message_outlined),
      ),
    );
  }
}
