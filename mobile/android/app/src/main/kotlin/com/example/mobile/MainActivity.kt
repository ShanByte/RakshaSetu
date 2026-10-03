package com.example.mobile

import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import com.example.mobile.security.SecurityBridge

class MainActivity : FlutterActivity() {

    private val CHANNEL = "rakshasetu/security"

    private val securityBridge = SecurityBridge()

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            CHANNEL
        ).setMethodCallHandler { call, result ->
            securityBridge.handleMethodCall(call, result)
        }
    }
}