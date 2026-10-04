import 'package:flutter/material.dart';
import '../../services/auth_service.dart';
import '../../services/signal_key_exchange_service.dart';
import '../../widgets/raksha_badge.dart';

/// Real backend-connected login and OTP verification screen for RakshaSetu.
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _phoneController = TextEditingController(text: '+919876543210');
  final _otpController = TextEditingController();

  final AuthService _authService = AuthService();
  final SignalKeyExchangeService _keyExchangeService = SignalKeyExchangeService();

  bool _isRequestingOtp = false;
  bool _isLoggingIn = false;
  bool _otpSent = false;
  String? _statusInfo;
  String? _errorMessage;

  @override
  void dispose() {
    _phoneController.dispose();
    _otpController.dispose();
    super.dispose();
  }

  Future<void> _handleRequestOtp() async {
    final phone = _phoneController.text.trim();
    if (phone.isEmpty) {
      setState(() {
        _errorMessage = 'Phone number is required to request OTP.';
      });
      return;
    }

    setState(() {
      _isRequestingOtp = true;
      _errorMessage = null;
      _statusInfo = null;
    });

    try {
      final res = await _authService.requestOtp(phone: phone);
      if (!mounted) return;

      setState(() {
        _otpSent = true;
        final devOtp = res['devOtp'] as String?;
        if (devOtp != null) {
          _otpController.text = devOtp;
          _statusInfo = 'OTP sent! Development OTP: $devOtp (auto-filled for testing)';
        } else {
          _statusInfo = 'Verification code sent if phone number is registered & approved.';
        }
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.toString().replaceFirst('Exception: ', '');
      });
    } finally {
      if (mounted) {
        setState(() {
          _isRequestingOtp = false;
        });
      }
    }
  }

  Future<void> _handleLogin() async {
    final phone = _phoneController.text.trim();
    final otp = _otpController.text.trim();

    if (phone.isEmpty || otp.isEmpty) {
      setState(() {
        _errorMessage = 'Both phone number and 6-digit OTP are required.';
      });
      return;
    }

    if (!RegExp(r'^\d{6}$').hasMatch(otp)) {
      setState(() {
        _errorMessage = 'OTP must be a 6-digit numeric string.';
      });
      return;
    }

    setState(() {
      _isLoggingIn = true;
      _errorMessage = null;
    });

    try {
      final loginResult = await _authService.login(phone: phone, otp: otp);
      final accessToken = loginResult['accessToken'] as String;

      // Ensure public pre-keys are published to backend for E2EE session discovery
      try {
        await _keyExchangeService.publishPreKeyBundle(accessToken: accessToken);
      } catch (_) {
        // Prekey publishing warning; non-fatal if backend prekey table is populated later
      }

      if (!mounted) return;
      Navigator.pushReplacementNamed(context, '/home');
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.toString().replaceFirst('Exception: ', '');
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoggingIn = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 24.0, vertical: 16.0),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Center(child: RakshaBrandShield(size: 64)),
                const SizedBox(height: 20),
                Text(
                  'RakshaSetu',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.headlineMedium?.copyWith(
                    fontWeight: FontWeight.bold,
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  'Sign in to secure communications node',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
                const SizedBox(height: 28),

                // Error message banner
                if (_errorMessage != null) ...[
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: theme.colorScheme.errorContainer,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Row(
                      children: [
                        Icon(Icons.error_outline, color: theme.colorScheme.error),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            _errorMessage!,
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: theme.colorScheme.onErrorContainer,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                ],

                // Status info banner
                if (_statusInfo != null) ...[
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: theme.colorScheme.primaryContainer.withAlpha(90),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: theme.colorScheme.primary.withAlpha(60)),
                    ),
                    child: Row(
                      children: [
                        Icon(Icons.info_outline, color: theme.colorScheme.primary, size: 20),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            _statusInfo!,
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: theme.colorScheme.onPrimaryContainer,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                ],

                // Phone field
                TextField(
                  controller: _phoneController,
                  keyboardType: TextInputType.phone,
                  decoration: const InputDecoration(
                    labelText: 'Registered Phone Number',
                    prefixIcon: Icon(Icons.phone_outlined),
                    border: OutlineInputBorder(),
                    hintText: '+919876543210 (E.164)',
                  ),
                ),
                const SizedBox(height: 12),

                // Request OTP button
                OutlinedButton.icon(
                  onPressed: _isRequestingOtp ? null : _handleRequestOtp,
                  icon: _isRequestingOtp
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.sms_outlined),
                  label: Text(
                    _isRequestingOtp
                        ? 'Requesting OTP...'
                        : (_otpSent ? 'Resend Verification Code' : 'Request OTP Code'),
                  ),
                ),
                const SizedBox(height: 16),

                // OTP field
                TextField(
                  controller: _otpController,
                  keyboardType: TextInputType.number,
                  maxLength: 6,
                  decoration: const InputDecoration(
                    labelText: '6-Digit Verification Code',
                    prefixIcon: Icon(Icons.pin_outlined),
                    border: OutlineInputBorder(),
                    hintText: '123456',
                    counterText: '',
                  ),
                ),
                const SizedBox(height: 20),

                // Login button
                FilledButton.icon(
                  onPressed: _isLoggingIn ? null : _handleLogin,
                  icon: _isLoggingIn
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                        )
                      : const Icon(Icons.login),
                  label: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 12.0),
                    child: Text(
                      _isLoggingIn ? 'Authenticating Node...' : 'Sign In to Node',
                      style: const TextStyle(fontSize: 16),
                    ),
                  ),
                ),
                const SizedBox(height: 16),

                // Register Link
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(
                      "Don't have an account?",
                      style: theme.textTheme.bodyMedium,
                    ),
                    TextButton(
                      onPressed: () {
                        Navigator.pushNamed(context, '/register');
                      },
                      child: const Text('Register Node'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
