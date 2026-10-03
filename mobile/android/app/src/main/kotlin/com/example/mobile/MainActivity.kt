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
        // Enable FLAG_SECURE by default to block screenshots, screen recording,
        // and blank recent-apps overview preview on Android.
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            CHANNEL
        ).setMethodCallHandler { call, result ->
            securityBridge.handleMethodCall(call, result)
        }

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
                    // Android does not have a screen recording detection API equivalent to iOS;
                    // protection is handled proactively via FLAG_SECURE at the window compositor level.
                    result.success(null)
                }
                else -> {
                    result.notImplemented()
                }
            }
        }
    }
}