import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Service responsible for Data Loss Prevention (DLP) native platform integration.
///
/// Wraps the `raksha/dlp` [MethodChannel] to:
/// - Enable/disable window security (`FLAG_SECURE` on Android to block screenshots and recording).
/// - Detect screenshot capture events on iOS (where screenshots cannot be blocked).
/// - Detect live screen-recording state changes on iOS.
///
/// Gracefully handles [PlatformException] and missing channels across platforms.
class DlpService {
  static const String _channelName = 'raksha/dlp';
  static final DlpService _instance = DlpService._internal();

  /// Returns the singleton instance of [DlpService].
  factory DlpService() => _instance;

  /// Singleton accessor.
  static DlpService get instance => _instance;

  final MethodChannel _channel;
  final StreamController<void> _screenshotController =
      StreamController<void>.broadcast();
  final StreamController<bool> _captureController =
      StreamController<bool>.broadcast();

  bool? _isCaptured;

  /// Optional direct callback triggered when an iOS screenshot event is detected.
  VoidCallback? onScreenshot;

  /// Optional direct callback triggered when an iOS screen recording state change is detected.
  void Function(bool isCaptured)? onCapture;

  DlpService._internal([MethodChannel? channel])
      : _channel = channel ?? const MethodChannel(_channelName) {
    _channel.setMethodCallHandler(_handleMethodCall);
  }

  /// Broadcast stream that emits whenever a screenshot event is detected on iOS.
  Stream<void> get onScreenshotTaken => _screenshotController.stream;

  /// Broadcast stream that emits whenever screen recording status changes on iOS.
  Stream<bool> get onCaptureChanged => _captureController.stream;

  /// Returns whether the screen is currently being captured/recorded on iOS.
  ///
  /// Returns `false` on platforms where recording detection is not applicable or not currently detected.
  bool get isScreenCaptured => _isCaptured ?? false;

  /// Raw capture state: `null` on Android/unsupported platforms, `bool` on iOS.
  bool? get rawCapturedState => _isCaptured;

  /// Handles incoming method calls dispatched from native Android/iOS code.
  Future<dynamic> _handleMethodCall(MethodCall call) async {
    switch (call.method) {
      case 'screenshotTaken':
        _screenshotController.add(null);
        onScreenshot?.call();
        break;
      case 'captureChanged':
        final bool isCaptured = call.arguments is bool ? call.arguments as bool : false;
        _isCaptured = isCaptured;
        _captureController.add(isCaptured);
        onCapture?.call(isCaptured);
        break;
      default:
        break;
    }
  }

  /// Enables secure window mode on Android (`FLAG_SECURE`).
  ///
  /// On Android, this blocks screenshots, screen recording, and blanks recent-app previews.
  /// On iOS, blocking is not supported by the OS and returns `false`.
  Future<bool> enableSecure() async {
    try {
      final bool? result = await _channel.invokeMethod<bool>('enableSecure');
      return result ?? false;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    } catch (_) {
      return false;
    }
  }

  /// Disables secure window mode on Android (clears `FLAG_SECURE`).
  ///
  /// Returns `true` if successfully disabled on Android, `false` otherwise.
  Future<bool> disableSecure() async {
    try {
      final bool? result = await _channel.invokeMethod<bool>('disableSecure');
      return result ?? false;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    } catch (_) {
      return false;
    }
  }

  /// Queries the current screen capture/recording status from the native platform.
  ///
  /// On iOS: returns `true` if screen is being captured/recorded, `false` otherwise.
  /// On Android: returns `null` (screen recording detection is not supported; protection is enforced via FLAG_SECURE).
  Future<bool?> checkIsCaptured() async {
    try {
      final bool? result = await _channel.invokeMethod<bool?>('isCaptured');
      if (result != null) {
        _isCaptured = result;
      }
      return result;
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    } catch (_) {
      return null;
    }
  }

  /// Disposes internal broadcast stream controllers.
  void dispose() {
    _screenshotController.close();
    _captureController.close();
  }
}
