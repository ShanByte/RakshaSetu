package com.example.mobile

import android.os.Bundle
import android.view.WindowManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import com.example.mobile.security.SecurityBridge

class MainActivity : FlutterActivity() {

    private val CHANNEL = "rakshasetu/security"
    private val DLP_CHANNEL = "raksha/dlp"

    private val securityBridge = SecurityBridge()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Protect RakshaSetu content from Android screenshots,
        // screen recording, and recent-app preview capture.
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        // Existing RakshaSetu security/libsignal channel.
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            CHANNEL
        ).setMethodCallHandler { call, result ->
            securityBridge.handleMethodCall(call, result)
        }

        // DLP channel for Flutter screen-protection controls.
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            DLP_CHANNEL
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "enableSecure" -> {
                    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    result.success(true)
                }

                "disableSecure" -> {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    result.success(true)
                }

                "isCaptured" -> {
                    // Android uses FLAG_SECURE proactively rather than
                    // reporting screen-recording state like iOS.
                    result.success(null)
                }

                else -> {
                    result.notImplemented()
                }
            }
        }
    }
}