package com.example.mobile.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import org.signal.libsignal.protocol.IdentityKeyPair
import org.signal.libsignal.protocol.SessionBuilder
import org.signal.libsignal.protocol.SessionCipher
import org.signal.libsignal.protocol.SignalProtocolAddress
import org.signal.libsignal.protocol.ecc.ECKeyPair
import org.signal.libsignal.protocol.kem.KEMKeyPair
import org.signal.libsignal.protocol.kem.KEMKeyType
import org.signal.libsignal.protocol.logging.AndroidSignalProtocolLogger
import org.signal.libsignal.protocol.logging.SignalProtocolLoggerProvider
import org.signal.libsignal.protocol.message.PreKeySignalMessage
import org.signal.libsignal.protocol.message.SignalMessage
import org.signal.libsignal.protocol.state.KyberPreKeyRecord
import org.signal.libsignal.protocol.state.PreKeyBundle
import org.signal.libsignal.protocol.state.PreKeyRecord
import org.signal.libsignal.protocol.state.SignedPreKeyRecord
import org.signal.libsignal.protocol.state.impl.InMemorySignalProtocolStore
import org.signal.libsignal.protocol.util.KeyHelper
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.time.Instant
import java.security.spec.ECGenParameterSpec

class SecurityBridge {

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val IDENTITY_ALIAS = "rakshasetu_identity"
        private const val EC_CURVE = "secp256r1"
    }

    fun verifyLibsignal(): String {
        return try {
            SignalProtocolLoggerProvider.setProvider(
                AndroidSignalProtocolLogger()
            )

            val registrationId =
                KeyHelper.generateRegistrationId(false)

            val address =
                SignalProtocolAddress("rakshasetu_node", 1)

            "libsignal dependency verified:\n" +
                "• Version: 0.86.9\n" +
                "• Registration ID: $registrationId\n" +
                "• Protocol Address: ${address.name}:${address.deviceId}\n" +
                "• Native JNI binary loaded successfully"

        } catch (e: Throwable) {
            "libsignal verification error: " +
                "${e.javaClass.simpleName} - ${e.localizedMessage}"
        }
    }

    /**
     * Runs a local Alice -> Bob libsignal encryption/decryption proof.
     *
     * This is an in-memory protocol test.
     * It does not send anything over the backend/network.
     */
    fun runLibsignalE2eeProof(): String {
        return try {
            SignalProtocolLoggerProvider.setProvider(
                AndroidSignalProtocolLogger()
            )

            // ------------------------------------------------------------
            // Alice
            // ------------------------------------------------------------

            val aliceIdentity = IdentityKeyPair.generate()

            val aliceRegistrationId =
                KeyHelper.generateRegistrationId(false)

            val aliceStore = InMemorySignalProtocolStore(
                aliceIdentity,
                aliceRegistrationId
            )

            val aliceAddress =
                SignalProtocolAddress("alice", 1)

            // ------------------------------------------------------------
            // Bob
            // ------------------------------------------------------------

            val bobIdentity = IdentityKeyPair.generate()

            val bobRegistrationId =
                KeyHelper.generateRegistrationId(false)

            val bobStore = InMemorySignalProtocolStore(
                bobIdentity,
                bobRegistrationId
            )

            val bobAddress =
                SignalProtocolAddress("bob", 1)

            // ------------------------------------------------------------
            // Bob's one-time pre-key
            // ------------------------------------------------------------

            val preKeyId = 1

            val preKeyPair =
                ECKeyPair.generate()

            bobStore.storePreKey(
                preKeyId,
                PreKeyRecord(
                    preKeyId,
                    preKeyPair
                )
            )

            // ------------------------------------------------------------
            // Bob's signed pre-key
            // ------------------------------------------------------------

            val signedPreKeyId = 1

            val signedPreKeyPair =
                ECKeyPair.generate()

            val signedPreKeySignature =
                bobIdentity.privateKey.calculateSignature(
                    signedPreKeyPair.publicKey.serialize()
                )

            bobStore.storeSignedPreKey(
                signedPreKeyId,
                SignedPreKeyRecord(
                    signedPreKeyId,
                    Instant.now().toEpochMilli(),
                    signedPreKeyPair,
                    signedPreKeySignature
                )
            )

            // ------------------------------------------------------------
            // Bob's Kyber pre-key
            // ------------------------------------------------------------

            val kyberPreKeyId = 1

            val kyberKeyPair =
                KEMKeyPair.generate(
                    KEMKeyType.KYBER_1024
                )

            val kyberSignature =
                bobIdentity.privateKey.calculateSignature(
                    kyberKeyPair.publicKey.serialize()
                )

            bobStore.storeKyberPreKey(
                kyberPreKeyId,
                KyberPreKeyRecord(
                    kyberPreKeyId,
                    Instant.now().toEpochMilli(),
                    kyberKeyPair,
                    kyberSignature
                )
            )

            // ------------------------------------------------------------
            // Bob publishes a pre-key bundle.
            // Alice needs this to establish the Signal session.
            // ------------------------------------------------------------

            val bobBundle = PreKeyBundle(
                bobRegistrationId,
                bobAddress.deviceId,
                preKeyId,
                preKeyPair.publicKey,
                signedPreKeyId,
                signedPreKeyPair.publicKey,
                signedPreKeySignature,
                bobIdentity.publicKey,
                kyberPreKeyId,
                kyberKeyPair.publicKey,
                kyberSignature
            )

            // ------------------------------------------------------------
            // Alice processes Bob's bundle.
            // This establishes the Signal session.
            // ------------------------------------------------------------

            SessionBuilder(
                aliceStore,
                bobAddress
            ).process(bobBundle)

            // ------------------------------------------------------------
            // Alice encrypts a message.
            // ------------------------------------------------------------

            val plaintext =
                "RakshaSetu libsignal E2EE proof"

            val ciphertext =
                SessionCipher(
                    aliceStore,
                    bobAddress
                ).encrypt(
                    plaintext.toByteArray(Charsets.UTF_8)
                )

            val serializedCiphertext =
                ciphertext.serialize()

            // ------------------------------------------------------------
            // Bob decrypts Alice's message.
            // ------------------------------------------------------------

            val bobCipher =
                SessionCipher(
                    bobStore,
                    aliceAddress
                )

            val decrypted = when (ciphertext.type) {

                3 -> {
                    bobCipher.decrypt(
                        PreKeySignalMessage(
                            serializedCiphertext
                        )
                    )
                }

                2 -> {
                    bobCipher.decrypt(
                        SignalMessage(
                            serializedCiphertext
                        )
                    )
                }

                else -> {
                    throw IllegalStateException(
                        "Unexpected libsignal ciphertext type: " +
                            ciphertext.type
                    )
                }
            }

            val recovered =
                String(
                    decrypted,
                    Charsets.UTF_8
                )

            // ------------------------------------------------------------
            // Verify the decrypted plaintext.
            // ------------------------------------------------------------

            if (recovered != plaintext) {
                throw IllegalStateException(
                    "E2EE proof failed: decrypted plaintext does not match"
                )
            }

            "libsignal E2EE proof passed:\n" +
                "• Alice session established\n" +
                "• Bob pre-key bundle processed\n" +
                "• Message encrypted successfully\n" +
                "• Ciphertext type: ${ciphertext.type}\n" +
                "• Message decrypted successfully\n" +
                "• Plaintext integrity verified"

        } catch (e: Throwable) {

            "libsignal E2EE proof error: " +
                "${e.javaClass.simpleName} - ${e.localizedMessage}"
        }
    }

    fun handleMethodCall(
        call: MethodCall,
        result: MethodChannel.Result
    ) {
        when (call.method) {

            // ------------------------------------------------------------
            // Existing native test
            // ------------------------------------------------------------

            "testNative" -> {
                val libsignalStatus =
                    verifyLibsignal()

                result.success(
                    "Hello from Android Kotlin!\n$libsignalStatus"
                )
            }

            // ------------------------------------------------------------
            // Existing libsignal verification
            // ------------------------------------------------------------

            "verifyLibsignal" -> {
                val libsignalStatus =
                    verifyLibsignal()

                result.success(libsignalStatus)
            }

            // ------------------------------------------------------------
            // New actual Alice -> Bob E2EE proof
            // ------------------------------------------------------------

            "runLibsignalE2eeProof" -> {
                result.success(
                    runLibsignalE2eeProof()
                )
            }

            // ------------------------------------------------------------
            // Existing Android Keystore identity status
            // ------------------------------------------------------------

            "getIdentityStatus" -> {
                try {
                    val keyStore =
                        KeyStore.getInstance(
                            ANDROID_KEYSTORE
                        ).apply {
                            load(null)
                        }

                    if (keyStore.containsAlias(IDENTITY_ALIAS)) {
                        result.success(
                            "Identity initialized"
                        )
                    } else {
                        result.success(
                            "Identity not initialized"
                        )
                    }

                } catch (e: Exception) {

                    result.error(
                        "KEYSTORE_STATUS_ERROR",
                        "Failed to check identity status: " +
                            e.localizedMessage,
                        null
                    )
                }
            }

            // ------------------------------------------------------------
            // Existing Android Keystore identity generation
            // ------------------------------------------------------------

            "generateIdentity" -> {
                try {
                    val keyStore =
                        KeyStore.getInstance(
                            ANDROID_KEYSTORE
                        ).apply {
                            load(null)
                        }

                    if (keyStore.containsAlias(IDENTITY_ALIAS)) {

                        val cert =
                            keyStore.getCertificate(
                                IDENTITY_ALIAS
                            )

                        val publicKey =
                            cert?.publicKey

                        if (publicKey != null) {

                            val publicKeyBase64 =
                                Base64.encodeToString(
                                    publicKey.encoded,
                                    Base64.NO_WRAP
                                )

                            result.success(
                                "Existing identity reused\n" +
                                    "Public Key: $publicKeyBase64"
                            )

                            return
                        }
                    }

                    val keyPairGenerator =
                        KeyPairGenerator.getInstance(
                            KeyProperties.KEY_ALGORITHM_EC,
                            ANDROID_KEYSTORE
                        )

                    val parameterSpec =
                        KeyGenParameterSpec.Builder(
                            IDENTITY_ALIAS,
                            KeyProperties.PURPOSE_SIGN or
                                KeyProperties.PURPOSE_VERIFY
                        ).run {

                            setAlgorithmParameterSpec(
                                ECGenParameterSpec(
                                    EC_CURVE
                                )
                            )

                            setDigests(
                                KeyProperties.DIGEST_SHA256,
                                KeyProperties.DIGEST_SHA512
                            )

                            build()
                        }

                    keyPairGenerator.initialize(
                        parameterSpec
                    )

                    val keyPair =
                        keyPairGenerator.generateKeyPair()

                    val publicKeyBase64 =
                        Base64.encodeToString(
                            keyPair.public.encoded,
                            Base64.NO_WRAP
                        )

                    // The private key remains protected inside
                    // AndroidKeyStore and is never returned to Flutter.
                    result.success(
                        "Identity generated successfully\n" +
                            "Public Key: $publicKeyBase64"
                    )

                } catch (e: Exception) {

                    result.error(
                        "KEYSTORE_GENERATE_ERROR",
                        "Failed to generate identity: " +
                            e.localizedMessage,
                        null
                    )
                }
            }

            // ------------------------------------------------------------
            // Unknown method
            // ------------------------------------------------------------

            else -> {
                result.notImplemented()
            }
        }
    }
}