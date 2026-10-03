# Raksha-Setu Data Loss Prevention (DLP) Specification

## Overview

Raksha-Setu is designed for verified defence personnel handling sensitive operational communications. To protect sensitive data from exfiltration and unauthorized dissemination, three complementary security mechanisms are implemented:

1. **Android Window Security (`FLAG_SECURE`)**: System-level prevention of screenshots, screen recordings, and task-switcher previews.
2. **iOS Detection & Content Shielding**: Real-time event detection of screenshots and dynamic content redaction during screen recordings.
3. **Forensic Tiled Watermarking**: Dynamic, semi-transparent watermark overlaid across all screens to defeat the "analog hole" (photographing the screen with an external device).

---

## 1. Android Protection: `FLAG_SECURE`

### How It Works
- `FLAG_SECURE` is applied directly to the Android `Window` within `MainActivity.onCreate()` using:
  ```kotlin
  window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
  ```
- Android's Window Manager and SurfaceFlinger compositor enforce this flag at the hardware/OS compositor layer.
- When `FLAG_SECURE` is set:
  - **Screenshots**: The OS rejects screenshot capture commands (hardware button combinations, quick settings, or programmatic capture).
  - **Screen Recording**: Native and third-party screen recorders capture a blank or black surface for the application window.
  - **Recent Apps / Task Switcher**: The preview card shown in the recent applications switcher is blacked out/blanked, preventing sensitive chat previews from remaining in memory or OS caches.
  - **Screen Casting**: Miracast and HDMI video output of the secure window are blanked unless the display pipeline is encrypted with HDCP.

### Native Bridge (`raksha/dlp`)
- `enableSecure`: Sets `FLAG_SECURE` on the window (`window.addFlags(...)`).
- `disableSecure`: Clears `FLAG_SECURE` (`window.clearFlags(...)`).
- `isCaptured`: Returns `null` on Android, as Android enforces protection directly at the compositor level rather than reporting capture status to applications.

### Security Limitations
- **External Camera / Analog Hole**: `FLAG_SECURE` cannot stop an adversary or unauthorized user from holding up a second physical camera and photographing the display. (Mitigated by the Forensic Watermark, detailed below).
- **Compromised/Rooted OS**: An Android device with an untrusted custom ROM, Xposed framework, or kernel patch hook on `SurfaceFlinger` could ignore `FLAG_SECURE`. (Mitigated by device integrity attestation).

---

## 2. iOS Protection: Screenshot & Recording Detection

### How It Works
> **Crucial Architectural Note**: Apple iOS does **NOT** provide any public API to block, intercept, or cancel screenshot capture. Any app claiming to "block" screenshots on iOS is misleading. The iOS operating system captures the framebuffer immediately when the hardware buttons are pressed, *prior* to notifying the foreground application.

Instead of impossible blocking, Raksha-Setu employs **detection** and **proactive shielding**:

1. **Screenshot Detection**:
   - The app registers an observer for `UIApplication.userDidTakeScreenshotNotification`.
   - When triggered, native iOS dispatches the `screenshotTaken` method call over `raksha/dlp` to Flutter.
   - Flutter's `DlpService` raises an event, allowing the client to:
     - Log an immutable security audit event.
     - Display an in-app warning banner notifying the user that screenshot capture has been recorded.
     - Transmit an incident alert to the defence backend security monitoring server.

2. **Screen Recording Detection & Content Shielding**:
   - iOS supports detecting active screen recording or AirPlay screen mirroring via `UIScreen.capturedDidChangeNotification` and the `UIScreen.main.isCaptured` property (iOS 11.0+).
   - When `UIScreen.main.isCaptured == true`, native iOS dispatches `captureChanged(true)` over `raksha/dlp`.
   - Dart's `WatermarkOverlay` immediately removes and replaces the underlying classified chat widget with a secure opaque shield:
     > *"Screen Recording Detected — Raksha-Setu secure content has been hidden to prevent unauthorized capture. Stop screen recording or AirPlay mirroring to restore visibility."*
   - Once recording ceases (`isCaptured == false`), native iOS dispatches `captureChanged(false)`, and the chat view is seamlessly restored.

### Native Bridge (`raksha/dlp`)
- `isCaptured`: Queries `UIScreen.main.isCaptured` (returns `true` or `false`).
- `enableSecure` / `disableSecure`: Returns `false`, acknowledging that OS-level blocking cannot be enforced on iOS.

### Security Limitations
- iOS screenshot detection occurs *post-capture* (after the image is written to the system Camera Roll). The app cannot purge the image from the user's Photos library without intrusive photo permissions.
- Content shielding operates while recording is in progress; instantaneous single-frame captures (screenshots) require the forensic watermark for retrospective attribution.

---

## 3. Forensic Tiled Watermark

### How It Works
- Implemented in `lib/core/dlp/watermark_overlay.dart` using Flutter's `Stack`, `IgnorePointer`, and `CustomPaint`.
- **Rotated Tiling**: Repeats dynamically calculated text rotated at **-30 degrees** across the entire screen viewport in a staggered brick pattern.
- **Visual Weight**: Text is rendered in grey at **~0.18 opacity** (`Color.fromRGBO(128, 128, 128, 0.18)`). It remains legible on top of both light and dark operational backgrounds without impeding readability or touch interaction.
- **Dynamic Identification**:
  - Contains the user's unique service code and live timestamp: e.g. `RS-7K2Q9 · 03 Oct 14:32`.
  - Driven by an internal periodic timer updating every minute so leaked images can be placed within a strict 60-second operational window.
  - Cancels all timers and subscriptions in `dispose()` to prevent memory leaks.
- **Touch Passthrough**: Enclosed in `IgnorePointer(ignoring: true)` so all tap, drag, scroll, and keyboard gestures pass directly to the underlying chat UI.

### Purpose Against the Analog Hole
When personnel attempt to leak sensitive material by taking a photo of the phone display using an external camera or another mobile device:
- The tiled watermark is captured directly in the photograph.
- The unique user code immediately attributes the leak to the specific operator.
- The minute-accurate timestamp correlates with operational access logs and server audit trails.

---

## Manual Test Checklist

| # | Test Scenario | Platform | Verification Steps | Expected Result |
|---|---------------|----------|--------------------|-----------------|
| **1** | **Android Screenshot Blocking** | Android | 1. Open Raksha-Setu DLP Demo.<br>2. Press `Power + Volume Down` (or swipe gesture). | The OS displays an alert: *"Can't take screenshot due to security policy"* or *"Couldn't save screenshot"*. No screenshot is captured. |
| **2** | **Android Recent-Apps Blanking** | Android | 1. Open Raksha-Setu DLP Demo.<br>2. Press the Recent Apps / Overview button or swipe up into the app switcher. | The preview card for Raksha-Setu is blank / solid black. No chat messages or classified text are visible in the switcher. |
| **3** | **iOS Screenshot Detection** | iOS | 1. Open Raksha-Setu DLP Demo.<br>2. Press `Side Button + Volume Up` (or `Home + Power`). | An in-app security alert banner appears: *"DLP Alert: Screenshot detected at HH:mm:ss"*. The screenshot detection counter increments in the DLP status dashboard. |
| **4** | **iOS Screen Recording Shield** | iOS | 1. Open Raksha-Setu DLP Demo.<br>2. Swipe into Control Center and tap **Screen Recording**.<br>3. Return to the app. | The chat view is immediately hidden and replaced by the secure cover: *"Screen Recording Detected"*. Once recording is stopped from the status bar, chat content reappears. |
| **5** | **Forensic Watermark Visibility** | Android & iOS | 1. Open Raksha-Setu DLP Demo on device.<br>2. Using an external camera or phone, photograph the screen from ~30-50 cm away.<br>3. Inspect the resulting photo. | The repeated watermark `RS-7K2Q9 · [Date Time]` is clearly legible across the chat bubbles in the captured photo. |

---

## Copy Prevention

### Overview
To protect sensitive operational communications against casual extraction and exfiltration, Raksha-Setu implements multi-layered copy prevention controls at the Flutter widget and application lifecycle layers:

1. **`ProtectedText` (`lib/core/dlp/protected_text.dart`)**:
   - Wraps sensitive message text in `SelectionContainer.disabled`.
   - Prevents touch selection handles, drag selections, and long-press selection triggers within the UI.

2. **`NoCopyTextField` (`lib/core/dlp/no_copy_text_field.dart`)**:
   - Hardened input field used for composing messages with:
     - `enableInteractiveSelection: false`: Suppresses text selection handles and selection gestures.
     - `contextMenuBuilder`: Overridden to return an empty widget (`SizedBox.shrink`), eliminating Cut, Copy, Paste, and Share context menus.
     - `enableSuggestions: false`: Disables OS suggestion caching.
     - `autocorrect: false`: Prevents spelling correction services from storing words in operational lexicons.
     - `enableIMEPersonalizedLearning: false`: Flags the input so compliant IMEs do not harvest input into user dictionaries.

3. **`ClipboardGuard` (`lib/core/dlp/clipboard_guard.dart`)**:
   - A `WidgetsBindingObserver` that monitors lifecycle changes and clears the system clipboard (`Clipboard.setData(const ClipboardData(text: ''))`) when the app transitions to `AppLifecycleState.paused`.
   - **Scope & Integration Note**: `ClipboardGuard` currently runs only on the DLP demo page and must be started on the real chat screens later.

### Security Limits & Threat Vectors
These copy prevention controls provide defense-in-depth UI resistance; however, they do not claim to be unbreakable. The following inherent security limitations apply:

- **Retyping (Manual Transcription)**: No software control can prevent a user from manually reading displayed text and typing it out on another device or physical notebook.
- **Photographing ("Analog Hole")**: Optical capture of the physical device display using an external camera or smartphone bypasses software-level protections (mitigated post-incident by the forensic watermark).
- **Screen Readers & Accessibility Services**: OS-level accessibility frameworks (e.g. TalkBack on Android, VoiceOver on iOS) read the semantic accessibility node tree to aid users, allowing accessibility services or malicious accessibility-permissioned apps to extract on-screen text.
- **Rooted or Jailbroken Devices**: On devices where root or kernel access has been compromised, an attacker can attach debuggers (e.g. Frida), dump process memory, inspect the Flutter engine's render objects, or hook system compositor surfaces.
- **Third-Party Keyboards**: Rogue or unvetted third-party input method editors (IMEs) may log raw keystrokes or ignore flags like `enableIMEPersonalizedLearning: false`.
- **Clipboard Clearing Limitations on Newer Android Versions**:
  - Starting in Android 10 (API level 29), background apps are restricted from reading or mutating the system clipboard unless they hold default input method or active accessibility status. As a result, clearing the clipboard on `AppLifecycleState.paused` is best-effort and may be denied or delayed by the platform.
  - Furthermore, device vendor clipboard history managers (e.g. Samsung Clipboard, Gboard clipboard manager) or system clipboard history services retain previous clipboard items, meaning previously copied data may persist in OS-level history even after the active clipboard buffer is cleared.

