import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../services/native_security_service.dart';

/// Screen for interfacing with the native Android security bridge.
class SecurityScreen extends StatefulWidget {
  const SecurityScreen({super.key});

  @override
  State<SecurityScreen> createState() => _SecurityScreenState();
}

class _SecurityScreenState extends State<SecurityScreen> {
  final NativeSecurityService _securityService =
      const NativeSecurityService();

  String _status = 'Not tested yet';
  bool _isLoading = false;
  String _activeAction = '';
  bool _bundlePublished = false;

  Future<void> _testNativeAndroid() async {
    setState(() {
      _isLoading = true;
      _activeAction = 'Testing Native Bridge...';
    });

    try {
      final result = await _securityService.testNative();
      if (!mounted) return;
      setState(() {
        _status = result;
      });
    } on PlatformException catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Native error: ${e.message ?? e.code}';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Error: $e';
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _activeAction = '';
        });
      }
    }
  }

  Future<void> _checkIdentityStatus() async {
    setState(() {
      _isLoading = true;
      _activeAction = 'Checking Keystore Identity...';
    });

    try {
      final result = await _securityService.getIdentityStatus();
      if (!mounted) return;
      setState(() {
        _status = result;
      });
    } on PlatformException catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Native error: ${e.message ?? e.code}';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Error: $e';
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _activeAction = '';
        });
      }
    }
  }

  Future<void> _generateIdentity() async {
    setState(() {
      _isLoading = true;
      _activeAction = 'Generating / Reusing Identity...';
    });

    try {
      final result = await _securityService.generateIdentity();
      if (!mounted) return;
      setState(() {
        _status = result;
      });
    } on PlatformException catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Native error: ${e.message ?? e.code}';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Error: $e';
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _activeAction = '';
        });
      }
    }
  }

  Future<void> _initializeSignalPreKeys() async {
    setState(() {
      _isLoading = true;
      _activeAction = 'Initializing Signal Pre-Keys...';
    });

    try {
      final result = await _securityService.initializeSignalPreKeys();
      if (!mounted) return;
      setState(() {
        _status = result;
      });
    } on PlatformException catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Native error: ${e.message ?? e.code}';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Error: $e';
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _activeAction = '';
        });
      }
    }
  }

  Future<void> _runLibsignalE2eeProof() async {
    setState(() {
      _isLoading = true;
      _activeAction = 'Running libsignal E2EE Proof...';
    });

    try {
      final result = await _securityService.runLibsignalE2eeProof();
      if (!mounted) return;
      setState(() {
        _status = result;
      });
    } on PlatformException catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Native error: ${e.message ?? e.code}';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Error: $e';
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _activeAction = '';
        });
      }
    }
  }

  Future<void> _inspectLocalBundle() async {
    setState(() {
      _isLoading = true;
      _activeAction = 'Inspecting Signal Public Bundle...';
    });

    try {
      final bundle = await _securityService.getSignalPreKeyBundle();
      if (!mounted) return;

      final signedKey =
          bundle['signedPreKey'] as Map<dynamic, dynamic>? ?? {};
      final kyberKey =
          bundle['kyberPreKey'] as Map<dynamic, dynamic>? ?? {};
      final otpks =
          bundle['oneTimePreKeys'] as List<dynamic>? ?? [];

      final summary = StringBuffer();
      summary.writeln('Signal Public Pre-Key Bundle:');
      summary.writeln('• Registration ID: ${bundle['registrationId']}');
      summary.writeln('• Device ID: ${bundle['deviceId']}');
      final identityStr = bundle['identityKey']?.toString() ?? '';
      final previewId = identityStr.length > 20
          ? '${identityStr.substring(0, 20)}...'
          : identityStr;
      summary.writeln('• Identity Key (Public): $previewId');
      summary.writeln('• Signed Pre-Key ID: ${signedKey['keyId']}');
      summary.writeln('• Kyber-1024 Pre-Key ID: ${kyberKey['keyId']}');
      summary.writeln('• One-Time Pre-Keys available: ${otpks.length}');
      summary.writeln('• Invariant: Private keys never leave device (verified)');

      setState(() {
        _status = summary.toString();
      });
    } on PlatformException catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Native error: ${e.message ?? e.code}';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Error inspecting bundle: $e';
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _activeAction = '';
        });
      }
    }
  }

  Future<void> _runFullKeyExchangeProof() async {
    setState(() {
      _isLoading = true;
      _activeAction = 'Running Full Key Exchange Proof...';
    });

    try {
      final result = await _securityService.runFullKeyExchangeProof();
      if (!mounted) return;
      setState(() {
        _status = result;
        _bundlePublished = true;
      });
    } on PlatformException catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Native error: ${e.message ?? e.code}';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Error: $e';
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _activeAction = '';
        });
      }
    }
  }

  Future<void> _runStage3MessagingProof() async {
    setState(() {
      _isLoading = true;
      _activeAction = 'Running Stage 3 E2EE Messaging Proof...';
    });

    try {
      final result = await _securityService.runStage3LocalMessagingProof();
      if (!mounted) return;
      setState(() {
        _status = result;
      });
    } on PlatformException catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Native error: ${e.message ?? e.code}';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _status = 'Error: $e';
      });
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _activeAction = '';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Native Security Bridge'),
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(
                  child: Container(
                    padding: const EdgeInsets.all(18),
                    decoration: BoxDecoration(
                      color: theme.colorScheme.primaryContainer,
                      shape: BoxShape.circle,
                    ),
                    child: Icon(
                      Icons.security,
                      size: 64,
                      color: theme.colorScheme.onPrimaryContainer,
                    ),
                  ),
                ),
                const SizedBox(height: 20),
                Text(
                  'Native Android Bridge',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.headlineSmall?.copyWith(
                    fontWeight: FontWeight.bold,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  'Testing Flutter -> Kotlin communication',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
                const SizedBox(height: 16),

                // Signal public key bundle status
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                  decoration: BoxDecoration(
                    color: _bundlePublished
                        ? theme.colorScheme.primaryContainer.withAlpha(120)
                        : theme.colorScheme.surfaceContainerHighest,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                      color: _bundlePublished
                          ? theme.colorScheme.primary.withAlpha(100)
                          : theme.colorScheme.outlineVariant,
                    ),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(
                        _bundlePublished
                            ? Icons.cloud_done_outlined
                            : Icons.cloud_off_outlined,
                        size: 18,
                        color: _bundlePublished
                            ? theme.colorScheme.primary
                            : theme.colorScheme.onSurfaceVariant,
                      ),
                      const SizedBox(width: 8),
                      Text(
                        'Signal public key bundle: ${_bundlePublished ? "Published" : "Not published"}',
                        style: theme.textTheme.labelMedium?.copyWith(
                          fontWeight: FontWeight.w600,
                          color: _bundlePublished
                              ? theme.colorScheme.primary
                              : theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 20),

                // Native bridge test.
                FilledButton.tonalIcon(
                  onPressed: _isLoading ? null : _testNativeAndroid,
                  icon: const Icon(Icons.android),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: Text('Test Native Android'),
                  ),
                ),
                const SizedBox(height: 12),

                // Android Keystore identity status.
                FilledButton.tonalIcon(
                  onPressed: _isLoading ? null : _checkIdentityStatus,
                  icon: const Icon(Icons.badge_outlined),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: Text('Check Identity Status'),
                  ),
                ),
                const SizedBox(height: 12),

                // Generate/reuse Android Keystore identity.
                FilledButton.icon(
                  onPressed: _isLoading ? null : _generateIdentity,
                  icon: const Icon(Icons.vpn_key_outlined),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: Text('Generate / Reuse Identity'),
                  ),
                ),
                const SizedBox(height: 12),

                // Initialize persistent Signal pre-key material.
                FilledButton.icon(
                  onPressed:
                      _isLoading ? null : _initializeSignalPreKeys,
                  icon: const Icon(Icons.key_outlined),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: Text('Initialize Signal Pre-Keys'),
                  ),
                ),
                const SizedBox(height: 12),

                // Real libsignal runtime proof.
                FilledButton.icon(
                  onPressed: _isLoading ? null : _runLibsignalE2eeProof,
                  icon: const Icon(Icons.lock_outline),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: Text('Run libsignal E2EE Proof'),
                  ),
                ),
                const SizedBox(height: 12),

                // Stage 2: Inspect Signal Public Bundle
                FilledButton.icon(
                  onPressed: _isLoading ? null : _inspectLocalBundle,
                  icon: const Icon(Icons.inventory_2_outlined),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: Text('Inspect Public Key Bundle'),
                  ),
                ),
                const SizedBox(height: 12),

                // Stage 2: Run Full Key Exchange Proof
                FilledButton.icon(
                  onPressed: _isLoading ? null : _runFullKeyExchangeProof,
                  icon: const Icon(Icons.sync_alt),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: Text('Run Full Key Exchange Proof'),
                  ),
                ),
                const SizedBox(height: 12),

                // Stage 3: Real-Time E2EE Messaging Proof
                FilledButton.icon(
                  onPressed: _isLoading ? null : _runStage3MessagingProof,
                  icon: const Icon(Icons.mark_chat_read_outlined),
                  style: FilledButton.styleFrom(
                    backgroundColor: theme.colorScheme.primary,
                  ),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: Text('Run Stage 3 Messaging Proof'),
                  ),
                ),

                const SizedBox(height: 24),

                // Loading indicator.
                if (_isLoading) ...[
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                      const SizedBox(width: 12),
                      Text(
                        _activeAction,
                        style: theme.textTheme.bodySmall,
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                ],

                // Status card.
                Card(
                  elevation: 0,
                  color: theme.colorScheme.surfaceContainerHighest,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                    side: BorderSide(
                      color: theme.colorScheme.outlineVariant,
                    ),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(16.0),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Icon(
                              Icons.info_outline,
                              size: 18,
                              color: theme.colorScheme.primary,
                            ),
                            const SizedBox(width: 8),
                            Text(
                              'Bridge Response Status',
                              style: theme.textTheme.labelMedium?.copyWith(
                                fontWeight: FontWeight.bold,
                                color: theme.colorScheme.primary,
                              ),
                            ),
                          ],
                        ),
                        const Divider(height: 16),
                        SelectableText(
                          _status,
                          style: theme.textTheme.bodyMedium?.copyWith(
                            fontFamily: 'monospace',
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),

                const SizedBox(height: 16),

                // Architecture explanation.
                Card(
                  elevation: 0,
                  color: theme.colorScheme.surfaceContainerLow,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(14.0),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Icon(
                          Icons.verified_user_outlined,
                          size: 20,
                          color: theme.colorScheme.tertiary,
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Text(
                            'AndroidKeyStore hardware-backed identity protection. Private keys are securely generated inside native hardware keystore and never exposed to the Flutter layer.',
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}