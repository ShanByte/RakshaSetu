package com.example.mobile

import android.os.Bundle
import android.view.WindowManager
import androidx.annotation.NonNull
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import com.example.mobile.security.SecurityBridge

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : FlutterActivity() {

    private val CHANNEL = "rakshasetu/security"
    private val DLP_CHANNEL = "raksha/dlp"

    private lateinit var securityBridge: SecurityBridge

    private fun jsonToMap(json: JSONObject): Map<String, Any?> {
        val map = mutableMapOf<String, Any?>()
        val keys = json.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            var value = json.get(key)
            if (value is JSONObject) {
                value = jsonToMap(value)
            } else if (value is JSONArray) {
                value = jsonToList(value)
            }
            map[key] = value
        }
        return map
    }

    private fun jsonToList(array: JSONArray): List<Any?> {
        val list = mutableListOf<Any?>()
        for (i in 0 until array.length()) {
            var value = array.get(i)
            if (value is JSONObject) {
                value = jsonToMap(value)
            } else if (value is JSONArray) {
                value = jsonToList(value)
            }
            list.add(value)
        }
        return list
    }

    private val securityReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val action = intent?.getStringExtra("action") ?: return
            try {
                when (action) {
                    "getBundle" -> {
                        val bundle = securityBridge.getSignalPreKeyBundle()
                        val json = JSONObject(bundle).toString()
                        setResult(Activity.RESULT_OK, json, null)
                    }
                    "establishSession" -> {
                        val targetUserId = intent.getStringExtra("targetUserId") ?: ""
                        val targetDeviceId = intent.getIntExtra("targetDeviceId", 1)
                        val bundleJson = if (intent.hasExtra("bundleBase64")) {
                            String(android.util.Base64.decode(intent.getStringExtra("bundleBase64"), android.util.Base64.DEFAULT), Charsets.UTF_8)
                        } else {
                            intent.getStringExtra("bundleJson") ?: "{}"
                        }
                        val bundleMap = jsonToMap(JSONObject(bundleJson))
                        val res = securityBridge.establishSessionWithBundle(targetUserId, targetDeviceId, bundleMap)
                        setResult(Activity.RESULT_OK, JSONObject(res).toString(), null)
                    }
                    "encryptMessage" -> {
                        val recipientId = intent.getStringExtra("recipientId") ?: ""
                        val recipientDeviceId = intent.getIntExtra("recipientDeviceId", 1)
                        val plaintext = if (intent.hasExtra("plaintextBase64")) {
                            String(android.util.Base64.decode(intent.getStringExtra("plaintextBase64"), android.util.Base64.DEFAULT), Charsets.UTF_8)
                        } else {
                            intent.getStringExtra("plaintext") ?: ""
                        }
                        val res = securityBridge.encryptMessage(recipientId, recipientDeviceId, plaintext)
                        setResult(Activity.RESULT_OK, JSONObject(res).toString(), null)
                    }
                    "decryptMessage" -> {
                        val senderId = intent.getStringExtra("senderId") ?: ""
                        val senderDeviceId = intent.getIntExtra("senderDeviceId", 1)
                        val ciphertext = intent.getStringExtra("ciphertext") ?: ""
                        val ciphertextType = intent.getIntExtra("ciphertextType", 2)
                        val plain = securityBridge.decryptMessage(senderId, senderDeviceId, ciphertext, ciphertextType)
                        val plainB64 = android.util.Base64.encodeToString(plain.toByteArray(Charsets.UTF_8), android.util.Base64.NO_WRAP)
                        setResult(Activity.RESULT_OK, plainB64, null)
                    }
                    "hasSession" -> {
                        val userId = intent.getStringExtra("userId") ?: ""
                        val deviceId = intent.getIntExtra("deviceId", 1)
                        val exists = securityBridge.hasSession(userId, deviceId)
                        setResult(Activity.RESULT_OK, exists.toString(), null)
                    }
                    else -> {
                        setResult(Activity.RESULT_CANCELED, "Unknown action: $action", null)
                    }
                }
            } catch (e: Throwable) {
                setResult(Activity.RESULT_CANCELED, "Error: ${e.message}", null)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Initialize the native security bridge with Android application context.
        securityBridge = SecurityBridge(applicationContext)

        // Register RPC receiver for fast integration tests across emulators
        val filter = IntentFilter("com.example.mobile.SECURITY_RPC")
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(securityReceiver, filter, Context.RECEIVER_EXPORTED)
        } else {
            registerReceiver(securityReceiver, filter)
        }

        // Protect RakshaSetu content from Android screenshots,
        // screen recording, and recent-app preview capture.
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun onDestroy() {
        super.onDestroy()
        try {
            unregisterReceiver(securityReceiver)
        } catch (_: Exception) {}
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
                    if (BuildConfig.DEBUG) {
                        window.clearFlags(
                            WindowManager.LayoutParams.FLAG_SECURE
                        )
                        result.success(true)
                    } else {
                        // Fail closed: In release builds, disabling FLAG_SECURE is strictly prohibited.
                        result.error(
                            "SECURITY_RESTRICTION",
                            "Clearing FLAG_SECURE is disabled in release builds.",
                            null
                        )
                    }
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