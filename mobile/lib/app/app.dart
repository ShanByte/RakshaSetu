import 'package:flutter/material.dart';
import '../core/dlp/clipboard_guard.dart';
import '../core/dlp/watermark_overlay.dart';
import '../screens/auth/login_screen.dart';
import '../screens/auth/register_screen.dart';
import '../screens/chat/chat_screen.dart';
import '../screens/contacts/contacts_screen.dart';
import '../screens/home/home_screen.dart';
import '../screens/profile/profile_screen.dart';
import '../screens/security/security_screen.dart';
import '../screens/splash/splash_screen.dart';
import '../services/auth_service.dart';

/// RakshaSetu MaterialApp configuration with Material 3 theming and named routes.
class RakshaSetuApp extends StatefulWidget {
  const RakshaSetuApp({super.key});

  static const Color _primarySeed = Color(0xFF0D47A1);

  @override
  State<RakshaSetuApp> createState() => _RakshaSetuAppState();
}

class _RakshaSetuAppState extends State<RakshaSetuApp> {
  late final ClipboardGuard _clipboardGuard;

  @override
  void initState() {
    super.initState();
    _clipboardGuard = ClipboardGuard();
    _clipboardGuard.start();
  }

  @override
  void dispose() {
    _clipboardGuard.stop();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'RakshaSetu',
      debugShowCheckedModeBanner: false,
      themeMode: ThemeMode.system,

      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: RakshaSetuApp._primarySeed,
          brightness: Brightness.light,
        ),
        appBarTheme: const AppBarTheme(
          centerTitle: false,
          elevation: 0,
        ),
        cardTheme: const CardThemeData(
          elevation: 0,
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: Colors.grey.shade50,
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 14,
          ),
        ),
      ),

      darkTheme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: RakshaSetuApp._primarySeed,
          brightness: Brightness.dark,
        ),
        appBarTheme: const AppBarTheme(
          centerTitle: false,
          elevation: 0,
        ),
        cardTheme: const CardThemeData(
          elevation: 0,
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
          ),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 14,
          ),
        ),
      ),

      // DLP watermark wraps the actual application content with the authenticated officer's code.
      // This keeps MaterialApp responsible for Directionality.
      builder: (context, child) {
        return ValueListenableBuilder<String?>(
          valueListenable: AuthService().sessionUserCodeNotifier,
          builder: (context, sessionUserCode, _) {
            return WatermarkOverlay(
              userCode: sessionUserCode,
              child: child ?? const SizedBox.shrink(),
            );
          },
        );
      },

      initialRoute: '/splash',

      routes: {
        '/splash': (context) => const SplashScreen(),
        '/login': (context) => const LoginScreen(),
        '/register': (context) => const RegisterScreen(),
        '/home': (context) => const HomeScreen(),
        '/chat': (context) => const ChatScreen(),
        '/contacts': (context) => const ContactsScreen(),
        '/profile': (context) => const ProfileScreen(),
        '/security': (context) => const SecurityScreen(),
      },
    );
  }
}