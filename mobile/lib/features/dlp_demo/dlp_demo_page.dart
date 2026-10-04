import 'dart:async';
import 'package:flutter/material.dart';
import 'package:mobile/core/dlp/clipboard_guard.dart';
import 'package:mobile/core/dlp/dlp_service.dart';
import 'package:mobile/core/dlp/no_copy_text_field.dart';
import 'package:mobile/core/dlp/protected_text.dart';
import 'package:mobile/core/dlp/watermark_overlay.dart';

/// Interactive demonstration screen for Raksha-Setu Data Loss Prevention (DLP) features.
///
/// Demonstrates:
/// - Android screenshot & screen-recording blocking via `FLAG_SECURE`.
/// - iOS screenshot and screen-recording detection (iOS cannot block screenshots).
/// - Dynamic tiled watermark overlay (`RS-7K2Q9 · DD MMM HH:mm`) across chat content.
/// - In-app status line and alert banners for detected DLP security events.
class DlpDemoPage extends StatefulWidget {
  const DlpDemoPage({super.key});

  @override
  State<DlpDemoPage> createState() => _DlpDemoPageState();
}

class _DlpDemoPageState extends State<DlpDemoPage> {
  final DlpService _dlpService = DlpService.instance;
  final ClipboardGuard _clipboardGuard = ClipboardGuard();
  final TextEditingController _composeController = TextEditingController();

  StreamSubscription<void>? _screenshotSubscription;
  StreamSubscription<bool>? _captureSubscription;

  // FLAG_SECURE is enabled by default in native Android onCreate
  bool _isSecureEnabled = true;
  int _screenshotEventCount = 0;
  String? _lastScreenshotTime;
  bool _isRecordingDetected = false;
  String _statusMessage = 'DLP Security Active · FLAG_SECURE: Enabled';

  @override
  void initState() {
    super.initState();
    _clipboardGuard.start();

    // Listen for iOS screenshot detection events
    _screenshotSubscription = _dlpService.onScreenshotTaken.listen((_) {
      if (!mounted) return;
      final DateTime now = DateTime.now();
      final String timeStr =
          '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}:${now.second.toString().padLeft(2, '0')}';
      setState(() {
        _screenshotEventCount++;
        _lastScreenshotTime = timeStr;
        _statusMessage = '⚠️ iOS Screenshot detected at $timeStr!';
      });

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          backgroundColor: Colors.red.shade900,
          content: Row(
            children: [
              const Icon(Icons.warning_amber_rounded, color: Colors.white),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  'DLP Alert: Screenshot detected at $timeStr (iOS notification received)',
                  style: const TextStyle(fontWeight: FontWeight.bold),
                ),
              ),
            ],
          ),
          duration: const Duration(seconds: 4),
        ),
      );
    });

    // Listen for iOS screen recording state changes
    _captureSubscription = _dlpService.onCaptureChanged.listen((bool isCaptured) {
      if (!mounted) return;
      setState(() {
        _isRecordingDetected = isCaptured;
        _statusMessage = isCaptured
            ? '🚨 Screen Recording Detected! Content Shielded.'
            : 'DLP Security Active · Recording Stopped';
      });
    });

    // Check initial capture status
    _dlpService.checkIsCaptured().then((bool? captured) {
      if (mounted && captured != null) {
        setState(() {
          _isRecordingDetected = captured;
        });
      }
    });
  }

  @override
  void dispose() {
    _clipboardGuard.dispose();
    _composeController.dispose();
    _screenshotSubscription?.cancel();
    _captureSubscription?.cancel();
    super.dispose();
  }

  /// Prompts the user with a mandatory security warning dialog before disabling FLAG_SECURE.
  Future<void> _handleToggleSecure() async {
    if (_isSecureEnabled) {
      // Disabling requires confirmation and visible warning
      final bool? confirm = await showDialog<bool>(
        context: context,
        builder: (BuildContext dialogContext) => AlertDialog(
          backgroundColor: const Color(0xFF1E293B),
          title: const Row(
            children: [
              Icon(Icons.warning_rounded, color: Colors.orangeAccent),
              SizedBox(width: 8),
              Text('Security Warning', style: TextStyle(color: Colors.white)),
            ],
          ),
          content: const Text(
            'WARNING: Disabling FLAG_SECURE will allow screenshots, screen recording, and task-switcher previews on Android. '
            'This exposes sensitive defence communications.\n\nAre you sure you want to disable protection for testing?',
            style: TextStyle(color: Color(0xFFCBD5E1)),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('Cancel', style: TextStyle(color: Colors.white70)),
            ),
            ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: Colors.redAccent,
                foregroundColor: Colors.white,
              ),
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('Disable Protection'),
            ),
          ],
        ),
      );

      if (confirm == true) {
        final bool success = await _dlpService.disableSecure();
        if (mounted) {
          setState(() {
            _isSecureEnabled = !success;
            _statusMessage = success
                ? '⚠️ FLAG_SECURE Disabled: Vulnerable to capture on Android'
                : 'Failed to disable FLAG_SECURE (or platform unsupported)';
          });
        }
      }
    } else {
      final bool success = await _dlpService.enableSecure();
      if (mounted) {
        setState(() {
          _isSecureEnabled = success;
          _statusMessage = success
              ? 'DLP Security Active · FLAG_SECURE: Enabled'
              : 'Failed to enable FLAG_SECURE (or platform unsupported)';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0F172A), // Dark tactical background
      appBar: AppBar(
        backgroundColor: const Color(0xFF1E293B),
        foregroundColor: Colors.white,
        elevation: 0,
        title: const Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Raksha-Setu DLP Demo',
              style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
            ),
            Text(
              'DEFENCE SECURE CHANNEL // RESTRICTED',
              style: TextStyle(fontSize: 10, color: Colors.amberAccent, letterSpacing: 0.8),
            ),
          ],
        ),
      ),
      // The entire chat body is enclosed in the forensic WatermarkOverlay
      body: WatermarkOverlay(
        child: Column(
          children: [
            _buildDlpDashboard(),
            Expanded(child: _buildChatList()),
            _buildComposeBox(),
            _buildBottomStatusBar(),
          ],
        ),
      ),
    );
  }

  /// Dashboard displaying real-time security controls and detection state.
  Widget _buildDlpDashboard() {
    return Container(
      margin: const EdgeInsets.all(12),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: const Color(0xFF1E293B),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: _isSecureEnabled ? const Color(0xFF334155) : Colors.redAccent.withValues(alpha: 0.5),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                _isSecureEnabled ? Icons.shield_rounded : Icons.gpp_bad_rounded,
                color: _isSecureEnabled ? Colors.greenAccent : Colors.redAccent,
                size: 20,
              ),
              const SizedBox(width: 8),
              const Text(
                'DLP Enforcement & Detection Status',
                style: TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.bold,
                  fontSize: 13,
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          // Android FLAG_SECURE toggle row
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Android FLAG_SECURE',
                    style: TextStyle(color: Colors.white70, fontSize: 12),
                  ),
                  Text(
                    _isSecureEnabled ? 'Active (Screenshots Blocked)' : 'Disabled (Permitted)',
                    style: TextStyle(
                      color: _isSecureEnabled ? Colors.greenAccent : Colors.redAccent,
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ),
              ElevatedButton(
                style: ElevatedButton.styleFrom(
                  backgroundColor: _isSecureEnabled ? Colors.red.shade900 : Colors.teal.shade800,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  minimumSize: Size.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                onPressed: _handleToggleSecure,
                child: Text(
                  _isSecureEnabled ? 'Disable (Test)' : 'Enable Protection',
                  style: const TextStyle(fontSize: 11),
                ),
              ),
            ],
          ),
          const Divider(color: Color(0xFF334155), height: 16),
          // iOS detection indicators
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'iOS Screenshot Detection',
                      style: TextStyle(color: Colors.white70, fontSize: 11),
                    ),
                    Text(
                      _screenshotEventCount == 0
                          ? 'Listening · None detected'
                          : 'Detected: $_screenshotEventCount event(s) (${_lastScreenshotTime ?? ''})',
                      style: TextStyle(
                        color: _screenshotEventCount > 0 ? Colors.amberAccent : Colors.white60,
                        fontSize: 11,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: _isRecordingDetected ? Colors.red.withValues(alpha: 0.2) : Colors.black26,
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  _isRecordingDetected ? 'Recording: ACTIVE' : 'Recording: Normal',
                  style: TextStyle(
                    fontSize: 10,
                    color: _isRecordingDetected ? Colors.redAccent : Colors.white60,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  /// Sample defence chat messages covered by the watermark.
  Widget _buildChatList() {
    return ListView(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      children: [
        _buildChatBubble(
          sender: 'HQ Commander',
          message: 'Situation report for Sector 4 forward observation post.',
          time: '14:28',
          isMe: false,
        ),
        _buildChatBubble(
          sender: 'Me (Capt. Roy)',
          message: 'Sector 4 perimeter secure. Observation posts Alpha and Bravo report normal activity.',
          time: '14:30',
          isMe: true,
        ),
        _buildChatBubble(
          sender: 'HQ Commander',
          message: 'Acknowledged. Encrypted frequency rotation scheduled for 1800 hrs. Confirm readiness.',
          time: '14:31',
          isMe: false,
        ),
        _buildChatBubble(
          sender: 'Me (Capt. Roy)',
          message: 'Confirmed. Keys staged and ready. Raksha-Setu secure comms protocol active.',
          time: '14:32',
          isMe: true,
        ),
      ],
    );
  }

  Widget _buildChatBubble({
    required String sender,
    required String message,
    required String time,
    required bool isMe,
  }) {
    return Align(
      alignment: isMe ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 6),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        constraints: const BoxConstraints(maxWidth: 280),
        decoration: BoxDecoration(
          color: isMe ? const Color(0xFF1D4ED8) : const Color(0xFF1E293B),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: isMe ? const Color(0xFF3B82F6) : const Color(0xFF334155),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              sender,
              style: TextStyle(
                color: isMe ? Colors.white70 : Colors.amberAccent,
                fontSize: 11,
                fontWeight: FontWeight.bold,
              ),
            ),
            const SizedBox(height: 4),
            ProtectedText(
              message,
              style: const TextStyle(color: Colors.white, fontSize: 13, height: 1.3),
            ),
            const SizedBox(height: 4),
            Align(
              alignment: Alignment.bottomRight,
              child: Text(
                time,
                style: const TextStyle(color: Colors.white54, fontSize: 10),
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// Secure compose box using NoCopyTextField with copy prevention and no share/forward buttons.
  Widget _buildComposeBox() {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: const BoxDecoration(
        color: Color(0xFF1E293B),
        border: Border(
          top: BorderSide(color: Color(0xFF334155)),
        ),
      ),
      child: SafeArea(
        top: false,
        child: Row(
          children: [
            Expanded(
              child: Container(
                decoration: BoxDecoration(
                  color: const Color(0xFF0F172A),
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: const Color(0xFF334155)),
                ),
                padding: const EdgeInsets.symmetric(horizontal: 14),
                child: NoCopyTextField(
                  controller: _composeController,
                  style: const TextStyle(color: Colors.white, fontSize: 13),
                  decoration: const InputDecoration(
                    hintText: 'Protected message (copying disabled)...',
                    hintStyle: TextStyle(color: Colors.white38, fontSize: 12),
                    border: InputBorder.none,
                    isDense: true,
                    contentPadding: EdgeInsets.symmetric(vertical: 10),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            IconButton(
              icon: const Icon(Icons.send_rounded, color: Color(0xFF3B82F6), size: 20),
              onPressed: () {
                _composeController.clear();
              },
            ),
          ],
        ),
      ),
    );
  }

  /// Live persistent status line at the bottom of the screen.
  Widget _buildBottomStatusBar() {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      color: const Color(0xFF090D16),
      child: Row(
        children: [
          Container(
            width: 8,
            height: 8,
            decoration: BoxDecoration(
              color: _isSecureEnabled ? Colors.greenAccent : Colors.orangeAccent,
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              _statusMessage,
              style: const TextStyle(
                color: Color(0xFF94A3B8),
                fontSize: 11,
                fontWeight: FontWeight.w500,
              ),
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
    );
  }
}
