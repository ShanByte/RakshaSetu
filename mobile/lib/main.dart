import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile/features/dlp_demo/dlp_demo_page.dart';

void main() {
  runApp(const RakshaSetuApp());
}

class RakshaSetuApp extends StatelessWidget {
  const RakshaSetuApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'RakshaSetu',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: Colors.blue),
        useMaterial3: true,
      ),
      home: const SecurityTestPage(),
    );
  }
}

class SecurityTestPage extends StatefulWidget {
  const SecurityTestPage({super.key});

  @override
  State<SecurityTestPage> createState() => _SecurityTestPageState();
}

class _SecurityTestPageState extends State<SecurityTestPage> {
  static const MethodChannel _channel = MethodChannel('rakshasetu/security');

  String _status = 'Not tested yet';

  Future<void> _testNativeAndroid() async {
    try {
      final result = await _channel.invokeMethod<String>('testNative');

      setState(() {
        _status = result ?? 'Native Android returned no result';
      });
    } on PlatformException catch (e) {
      setState(() {
        _status = 'Native error: ${e.message}';
      });
    } catch (e) {
      setState(() {
        _status = 'Error: $e';
      });
    }
  }

  Future<void> _checkIdentityStatus() async {
    try {
      final result = await _channel.invokeMethod<String>('getIdentityStatus');

      setState(() {
        _status = result ?? 'Native Android returned no result';
      });
    } on PlatformException catch (e) {
      setState(() {
        _status = 'Native error: ${e.message}';
      });
    } catch (e) {
      setState(() {
        _status = 'Error: $e';
      });
    }
  }

  Future<void> _generateIdentity() async {
    try {
      final result = await _channel.invokeMethod<String>('generateIdentity');

      setState(() {
        _status = result ?? 'Native Android returned no result';
      });
    } on PlatformException catch (e) {
      setState(() {
        _status = 'Native error: ${e.message}';
      });
    } catch (e) {
      setState(() {
        _status = 'Error: $e';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('RakshaSetu Security Test')),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Icon(Icons.security, size: 72),
              const SizedBox(height: 24),
              const Text(
                'Native Android Bridge',
                style: TextStyle(fontSize: 24, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 12),
              const Text(
                'Testing Flutter → Kotlin communication',
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 32),
              ElevatedButton.icon(
                onPressed: _testNativeAndroid,
                icon: const Icon(Icons.android),
                label: const Text('Test Native Android'),
              ),
              const SizedBox(height: 12),
              ElevatedButton.icon(
                onPressed: _checkIdentityStatus,
                icon: const Icon(Icons.badge_outlined),
                label: const Text('Check Identity Status'),
              ),
              const SizedBox(height: 12),
              ElevatedButton.icon(
                onPressed: _generateIdentity,
                icon: const Icon(Icons.vpn_key_outlined),
                label: const Text('Generate Identity'),
              ),
              const SizedBox(height: 12),
              ElevatedButton.icon(
                style: ElevatedButton.styleFrom(
                  backgroundColor: Colors.indigo,
                  foregroundColor: Colors.white,
                ),
                onPressed: () {
                  Navigator.push(
                    context,
                    MaterialPageRoute<void>(
                      builder: (context) => const DlpDemoPage(),
                    ),
                  );
                },
                icon: const Icon(Icons.shield),
                label: const Text('Open DLP Security Demo'),
              ),
              const SizedBox(height: 24),
              Text(
                _status,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
