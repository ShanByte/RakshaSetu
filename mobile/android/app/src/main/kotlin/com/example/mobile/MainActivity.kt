package com.example.mobile

import android.os.Bundle
import android.view.WindowManager
import androidx.annotation.NonNull
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import com.example.mobile.security.SecurityBridge

class MainActivity : FlutterActivity() {

    private val CHANNEL = "rakshasetu/security"
    private val DLP_CHANNEL = "raksha/dlp"

    private lateinit var securityBridge: SecurityBridge

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Initialize the native security bridge with Android application context.
        securityBridge = SecurityBridge(applicationContext)

        // Protect RakshaSetu content from Android screenshots,
        // screen recording, and recent-app preview capture.
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun configureFlutterEngine(@NonNull flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        // -----------------------------------------------------------------
        // RakshaSetu native security channel
        // -----------------------------------------------------------------

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            CHANNEL
        ).setMethodCallHandler { call, result ->
            securityBridge.handleMethodCall(call, result)
        }

        // -----------------------------------------------------------------
        // RakshaSetu DLP / screenshot protection channel
        // -----------------------------------------------------------------

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            DLP_CHANNEL
        ).setMethodCallHandler { call, result ->

            when (call.method) {

                "enableSecure" -> {
                    window.addFlags(
                        WindowManager.LayoutParams.FLAG_SECURE
                    )

                    result.success(true)
                }

                "disableSecure" -> {
                    window.clearFlags(
                        WindowManager.LayoutParams.FLAG_SECURE
                    )

                    result.success(true)
                }

                "isCaptured" -> {
                    // Android does not expose a reliable synchronous
                    // screenshot/screen-recording state through this bridge.
                    result.success(null)
                }

                else -> {
                    result.notImplemented()
                }
            }
        }
    }
}