import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var dlpChannel: FlutterMethodChannel?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    defer {
      if let controller = window?.rootViewController as? FlutterViewController {
        setupDlpChannel(binaryMessenger: controller.binaryMessenger)
      }
    }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "RakshaDlpPlugin")
    setupDlpChannel(binaryMessenger: registrar.messenger())
  }

  private func setupDlpChannel(binaryMessenger: FlutterBinaryMessenger) {
    guard dlpChannel == nil else { return }

    let channel = FlutterMethodChannel(name: "raksha/dlp", binaryMessenger: binaryMessenger)
    dlpChannel = channel

    channel.setMethodCallHandler { (call: FlutterMethodCall, result: @escaping FlutterResult) in
      switch call.method {
      case "isCaptured":
        if #available(iOS 11.0, *) {
          result(UIScreen.main.isCaptured)
        } else {
          result(false)
        }
      case "enableSecure", "disableSecure":
        // iOS does not support blocking screenshots or screen recording via FLAG_SECURE.
        // Returns false indicating blocking cannot be performed natively on iOS.
        result(false)
      default:
        result(FlutterMethodNotImplemented)
      }
    }

    NotificationCenter.default.addObserver(
      forName: UIApplication.userDidTakeScreenshotNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.dlpChannel?.invokeMethod("screenshotTaken", arguments: nil)
    }

    if #available(iOS 11.0, *) {
      NotificationCenter.default.addObserver(
        forName: UIScreen.capturedDidChangeNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        let isCaptured = UIScreen.main.isCaptured
        self?.dlpChannel?.invokeMethod("captureChanged", arguments: isCaptured)
      }
    }
  }
}
