import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// A [WidgetsBindingObserver] that clears the system clipboard when the
/// application transitions to the paused state ([AppLifecycleState.paused]).
///
/// Security note:
/// This is a best-effort defense-in-depth measure and may not run or succeed
/// on newer Android versions (such as Android 10+ background clipboard access
/// restrictions, Android 12+ clipboard access indicators, or OEM clipboard
/// history managers). It does not claim to be unbreakable.
class ClipboardGuard with WidgetsBindingObserver {
  bool _isObserving = false;

  /// Starts observing application lifecycle changes.
  void start() {
    if (!_isObserving) {
      WidgetsBinding.instance.addObserver(this);
      _isObserving = true;
    }
  }

  /// Stops observing application lifecycle changes.
  void stop() {
    if (_isObserving) {
      WidgetsBinding.instance.removeObserver(this);
      _isObserving = false;
    }
  }

  /// Disposes the observer.
  void dispose() {
    stop();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) {
      _clearClipboard();
    }
  }

  /// Clears the clipboard by overwriting it with empty text.
  ///
  /// Note: Best effort only. Newer Android versions limit background clipboard
  /// mutation or retain past clipboard entries in system clipboard managers.
  Future<void> _clearClipboard() async {
    try {
      await Clipboard.setData(const ClipboardData(text: ''));
    } catch (_) {
      // Silently ignore failures on unsupported platforms or when restricted by OS.
    }
  }
}
