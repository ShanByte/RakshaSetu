import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:mobile/core/dlp/dlp_service.dart';

/// Full-screen forensic watermark overlay and anti-screen-recording guard.
///
/// Features:
/// 1. Tiled watermark rotated at -30 degrees with semi-transparent grey text (~0.18 opacity),
///    displaying user code and a live timestamp (e.g. `RS-7K2Q9 · 03 Oct 14:32`).
/// 2. Automatic minute-by-minute timestamp refresh with proper lifecycle cleanup.
/// 3. Transparent interaction pass-through using [IgnorePointer].
/// 4. Replaces underlying content with a high-security shielding cover when iOS screen recording
///    is detected (`isCaptured == true`).
class WatermarkOverlay extends StatefulWidget {
  /// The underlying child widget (e.g., chat screen or classified view).
  final Widget child;

  /// User identification code stamped into the watermark.
  ///
  /// Defaults to placeholder [defaultUserCode] until backend profile integration is connected.
  final String? userCode;

  /// Optional custom instance of [DlpService] (defaults to [DlpService.instance]).
  final DlpService? dlpService;

  // TODO: Replace default placeholder with authenticated user code fetched from backend session service.
  static const String defaultUserCode = 'RS-7K2Q9';

  const WatermarkOverlay({
    super.key,
    required this.child,
    this.userCode,
    this.dlpService,
  });

  @override
  State<WatermarkOverlay> createState() => _WatermarkOverlayState();
}

class _WatermarkOverlayState extends State<WatermarkOverlay> {
  static const List<String> _months = <String>[
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];

  late final DlpService _dlpService;
  StreamSubscription<bool>? _captureSubscription;
  Timer? _timer;
  late String _formattedTimestamp;
  bool _isCaptured = false;

  @override
  void initState() {
    super.initState();
    _dlpService = widget.dlpService ?? DlpService.instance;
    _formattedTimestamp = _formatTimestamp(DateTime.now());

    // Check initial capture status (especially relevant on iOS if recording was started prior to launch)
    _dlpService.checkIsCaptured().then((bool? captured) {
      if (mounted && captured != null) {
        setState(() {
          _isCaptured = captured;
        });
      }
    });

    // Listen to real-time screen capture changes from iOS
    _captureSubscription = _dlpService.onCaptureChanged.listen((bool isCaptured) {
      if (mounted) {
        setState(() {
          _isCaptured = isCaptured;
        });
      }
    });

    // Refresh timestamp every minute
    _timer = Timer.periodic(const Duration(minutes: 1), (_) {
      if (mounted) {
        setState(() {
          _formattedTimestamp = _formatTimestamp(DateTime.now());
        });
      }
    });
  }

  @override
  void dispose() {
    // Cancel the periodic timer and stream subscription to prevent memory leaks
    _timer?.cancel();
    _captureSubscription?.cancel();
    super.dispose();
  }

  String _formatTimestamp(DateTime dt) {
    final String day = dt.day.toString().padLeft(2, '0');
    final String month = _months[dt.month - 1];
    final String hour = dt.hour.toString().padLeft(2, '0');
    final String minute = dt.minute.toString().padLeft(2, '0');
    return '$day $month $hour:$minute';
  }

  Widget _buildRecordingShieldCover(BuildContext context) {
    return Container(
      color: const Color(0xFF0F172A), // Secure dark slate background
      alignment: Alignment.center,
      padding: const EdgeInsets.symmetric(horizontal: 32),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: Colors.red.withValues(alpha: 0.15),
              shape: BoxShape.circle,
              border: Border.all(color: Colors.redAccent, width: 2),
            ),
            child: const Icon(
              Icons.videocam_off_rounded,
              color: Colors.redAccent,
              size: 56,
            ),
          ),
          const SizedBox(height: 24),
          const Text(
            'Screen Recording Detected',
            textAlign: TextAlign.center,
            style: TextStyle(
              color: Colors.white,
              fontSize: 22,
              fontWeight: FontWeight.bold,
              letterSpacing: 0.5,
              decoration: TextDecoration.none,
            ),
          ),
          const SizedBox(height: 12),
          const Text(
            'Raksha-Setu secure content has been hidden to prevent unauthorized capture. Stop screen recording or AirPlay mirroring to restore visibility.',
            textAlign: TextAlign.center,
            style: TextStyle(
              color: Color(0xFF94A3B8),
              fontSize: 14,
              height: 1.5,
              fontWeight: FontWeight.normal,
              decoration: TextDecoration.none,
            ),
          ),
          const SizedBox(height: 28),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: const Color(0xFF1E293B),
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: const Color(0xFF334155)),
            ),
            child: const Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.lock_outline, size: 16, color: Colors.amberAccent),
                SizedBox(width: 8),
                Text(
                  'DLP Active · Content Shielded',
                  style: TextStyle(
                    color: Colors.amberAccent,
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    decoration: TextDecoration.none,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    // When iOS reports isCaptured == true, replace chat content with the shield cover
    final Widget currentContent = _isCaptured
        ? _buildRecordingShieldCover(context)
        : widget.child;

    final String watermarkString =
        '${widget.userCode ?? WatermarkOverlay.defaultUserCode} · $_formattedTimestamp';

    return Stack(
      fit: StackFit.expand,
      children: [
        currentContent,
        Positioned.fill(
          child: IgnorePointer(
            ignoring: true,
            child: CustomPaint(
              painter: _WatermarkPainter(
                watermarkText: watermarkString,
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// Custom painter that draws repeating tiled watermark text rotated at -30 degrees.
class _WatermarkPainter extends CustomPainter {
  final String watermarkText;

  _WatermarkPainter({required this.watermarkText});

  @override
  void paint(Canvas canvas, Size size) {
    if (watermarkText.isEmpty || size.isEmpty) {
      return;
    }

    final TextSpan textSpan = TextSpan(
      text: watermarkText,
      style: const TextStyle(
        color: Color.fromRGBO(128, 128, 128, 0.18), // Grey at ~0.18 opacity
        fontSize: 13,
        fontWeight: FontWeight.w600,
        letterSpacing: 1.1,
        decoration: TextDecoration.none,
      ),
    );

    final TextPainter textPainter = TextPainter(
      text: textSpan,
      textDirection: TextDirection.ltr,
    )..layout();

    const double rotationAngle = -30 * (math.pi / 180); // ~ -30 degrees
    const double stepX = 220.0;
    const double stepY = 120.0;

    int rowIndex = 0;
    for (double y = -80.0; y < size.height + 120.0; y += stepY) {
      final double xOffset = (rowIndex % 2 == 0) ? 0.0 : (stepX / 2);
      for (double x = -100.0; x < size.width + 120.0; x += stepX) {
        canvas.save();
        canvas.translate(x + xOffset, y);
        canvas.rotate(rotationAngle);
        textPainter.paint(
          canvas,
          Offset(-textPainter.width / 2, -textPainter.height / 2),
        );
        canvas.restore();
      }
      rowIndex++;
    }
  }

  @override
  bool shouldRepaint(covariant _WatermarkPainter oldDelegate) {
    return oldDelegate.watermarkText != watermarkText;
  }
}
