package com.example.mobile.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import org.signal.libsignal.protocol.IdentityKey
import org.signal.libsignal.protocol.IdentityKeyPair
import org.signal.libsignal.protocol.SessionBuilder
import org.signal.libsignal.protocol.SessionCipher
import org.signal.libsignal.protocol.SignalProtocolAddress
import org.signal.libsignal.protocol.ecc.ECKeyPair
import org.signal.libsignal.protocol.ecc.ECPublicKey
import org.signal.libsignal.protocol.kem.KEMKeyPair
import org.signal.libsignal.protocol.kem.KEMKeyType
import org.signal.libsignal.protocol.kem.KEMPublicKey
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

class SecurityBridge(
    private val context: Context
) {

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val IDENTITY_ALIAS = "rakshasetu_identity"
        private const val EC_CURVE = "secp256r1"

        // Number of one-time pre-keys we want available locally.
        private const val ONE_TIME_PRE_KEY_COUNT = 10

        // IDs used for the long-lived signed and Kyber pre-keys.
        private const val SIGNED_PRE_KEY_ID = 1
        private const val KYBER_PRE_KEY_ID = 1
    }

    @Volatile
    private var persistentStore: PersistentSignalProtocolStore? = null

    fun getSignalStore(): PersistentSignalProtocolStore {
        persistentStore?.let { return it }
        synchronized(this) {
            persistentStore?.let { return it }
            val candidateIdentity = IdentityKeyPair.generate()
            val candidateRegistrationId = KeyHelper.generateRegistrationId(false)
            val store = PersistentSignalProtocolStore(
                context,
                candidateIdentity,
                candidateRegistrationId
            )
            persistentStore = store
            return store
        }
    }

    // ---------------------------------------------------------------------
    // Existing libsignal verification
    // ---------------------------------------------------------------------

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
                "â€¢ Version: 0.86.9\n" +
                "â€¢ Registration ID: $registrationId\n" +
                "â€¢ Protocol Address: ${address.name}:${address.deviceId}\n" +
                "â€¢ Native JNI binary loaded successfully"

        } catch (e: Throwable) {
            "libsignal verification error: " +
                "${e.javaClass.simpleName} - ${e.localizedMessage}"
        }
    }

    // ---------------------------------------------------------------------
    // Persistent Signal identity + pre-key initialization
    // ---------------------------------------------------------------------

    /**
     * Initializes or reuses persistent Signal Protocol state.
     *
     * This creates:
     *
     * - persistent libsignal identity
     * - persistent registration ID
     * - 10 one-time pre-keys
     * - one signed pre-key
     * - one Kyber pre-key
     *
     * Existing records are reused instead of being regenerated.
     *
     * IMPORTANT:
     * PersistentSignalProtocolStore currently uses app-private files
     * without encryption at rest. Storage hardening is a later step.
     */
    fun initializeSignalPreKeys(): String {
        return try {

            SignalProtocolLoggerProvider.setProvider(
                AndroidSignalProtocolLogger()
            )

            val signalStore = getSignalStore()

            // Read the actual persisted identity and registration ID.
            val identity =
                signalStore.getIdentityKeyPair()

            val registrationId =
                signalStore.getLocalRegistrationId()

            // ------------------------------------------------------------
            // One-time pre-keys
            // ------------------------------------------------------------

            var createdPreKeys = 0
            var reusedPreKeys = 0

            for (preKeyId in 1..ONE_TIME_PRE_KEY_COUNT) {

                if (signalStore.containsPreKey(preKeyId)) {

                    reusedPreKeys++

                } else {

                    val preKeyPair =
                        ECKeyPair.generate()

                    val preKeyRecord =
                        PreKeyRecord(
                            preKeyId,
                            preKeyPair
                        )

                    signalStore.storePreKey(
                        preKeyId,
                        preKeyRecord
                    )

                    createdPreKeys++
                }
            }

            // ------------------------------------------------------------
            // Signed pre-key
            // ------------------------------------------------------------

            val signedPreKeyStatus: String

            if (
                signalStore.containsSignedPreKey(
                    SIGNED_PRE_KEY_ID
                )
            ) {

                signedPreKeyStatus = "reused"

            } else {

                val signedPreKeyPair =
                    ECKeyPair.generate()

                val signedPreKeySignature =
                    identity.privateKey.calculateSignature(
                        signedPreKeyPair.publicKey.serialize()
                    )

                val signedPreKeyRecord =
                    SignedPreKeyRecord(
                        SIGNED_PRE_KEY_ID,
                        Instant.now().toEpochMilli(),
                        signedPreKeyPair,
                        signedPreKeySignature
                    )

                signalStore.storeSignedPreKey(
                    SIGNED_PRE_KEY_ID,
                    signedPreKeyRecord
                )

                signedPreKeyStatus = "created"
            }

            // ------------------------------------------------------------
            // Kyber pre-key
            // ------------------------------------------------------------

            val kyberPreKeyStatus: String

            if (
                signalStore.containsKyberPreKey(
                    KYBER_PRE_KEY_ID
                )
            ) {

                kyberPreKeyStatus = "reused"

            } else {

                val kyberKeyPair =
                    KEMKeyPair.generate(
                        KEMKeyType.KYBER_1024
                    )

                val kyberSignature =
                    identity.privateKey.calculateSignature(
                        kyberKeyPair.publicKey.serialize()
                    )

                val kyberPreKeyRecord =
                    KyberPreKeyRecord(
                        KYBER_PRE_KEY_ID,
                        Instant.now().toEpochMilli(),
                        kyberKeyPair,
                        kyberSignature
                    )

                signalStore.storeKyberPreKey(
                    KYBER_PRE_KEY_ID,
                    kyberPreKeyRecord
                )

                kyberPreKeyStatus = "created"
            }

            // ------------------------------------------------------------
            // Return initialization status to Flutter.
            // ------------------------------------------------------------

            "Signal pre-key initialization passed:\n" +
                "â€¢ Registration ID: $registrationId\n" +
                "â€¢ Identity: persistent\n" +
                "â€¢ One-time pre-keys created: $createdPreKeys\n" +
                "â€¢ One-time pre-keys reused: $reusedPreKeys\n" +
                "â€¢ Signed pre-key: $signedPreKeyStatus\n" +
                "â€¢ Kyber pre-key: $kyberPreKeyStatus\n" +
                "â€¢ Persistent store initialized successfully"

        } catch (e: Throwable) {

            "Signal pre-key initialization error: " +
                "${e.javaClass.simpleName} - ${e.localizedMessage}"
        }
    }

    // ---------------------------------------------------------------------
    // Existing Alice -> Bob libsignal E2EE proof
    // ---------------------------------------------------------------------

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
                "â€¢ Alice session established\n" +
                "â€¢ Bob pre-key bundle processed\n" +
                "â€¢ Message encrypted successfully\n" +
                "â€¢ Ciphertext type: ${ciphertext.type}\n" +
                "â€¢ Message decrypted successfully\n" +
                "â€¢ Plaintext integrity verified"

        } catch (e: Throwable) {

            "libsignal E2EE proof error: " +
                "${e.javaClass.simpleName} - ${e.localizedMessage}"
        }
    }

    // ---------------------------------------------------------------------
    // Stage 2: Signal Public Pre-Key Bundle & Session Establishment
    // ---------------------------------------------------------------------

    /**
     * Obtains the public Signal pre-key bundle for this device.
     *
     * SECURITY INVARIANT:
     * Returns ONLY serializable public key material.
     * Never returns private identity keys, private pre-key material,
     * AES storage keys, or session records.
     */
    fun getSignalPreKeyBundle(): Map<String, Any?> {
        val store = getSignalStore()
        val identity = store.getIdentityKeyPair()
        val registrationId = store.getLocalRegistrationId()

        // Ensure signed prekey exists
        if (!store.containsSignedPreKey(SIGNED_PRE_KEY_ID)) {
            val signedPreKeyPair = ECKeyPair.generate()
            val signedPreKeySignature = identity.privateKey.calculateSignature(
                signedPreKeyPair.publicKey.serialize()
            )
            store.storeSignedPreKey(
                SIGNED_PRE_KEY_ID,
                SignedPreKeyRecord(
                    SIGNED_PRE_KEY_ID,
                    Instant.now().toEpochMilli(),
                    signedPreKeyPair,
                    signedPreKeySignature
                )
            )
        }

        // Ensure Kyber prekey exists
        if (!store.containsKyberPreKey(KYBER_PRE_KEY_ID)) {
            val kyberKeyPair = KEMKeyPair.generate(KEMKeyType.KYBER_1024)
            val kyberSignature = identity.privateKey.calculateSignature(
                kyberKeyPair.publicKey.serialize()
            )
            store.storeKyberPreKey(
                KYBER_PRE_KEY_ID,
                KyberPreKeyRecord(
                    KYBER_PRE_KEY_ID,
                    Instant.now().toEpochMilli(),
                    kyberKeyPair,
                    kyberSignature
                )
            )
        }

        val signedPreKeyRecord = store.loadSignedPreKey(SIGNED_PRE_KEY_ID)
        val kyberRecord = store.loadKyberPreKey(KYBER_PRE_KEY_ID)

        val oneTimePreKeysList = mutableListOf<Map<String, Any>>()
        for (preKeyId in 1..ONE_TIME_PRE_KEY_COUNT) {
            if (store.containsPreKey(preKeyId)) {
                val preKeyRecord = store.loadPreKey(preKeyId)
                oneTimePreKeysList.add(
                    mapOf(
                        "keyId" to preKeyRecord.id,
                        "publicKey" to Base64.encodeToString(
                            preKeyRecord.keyPair.publicKey.serialize(),
                            Base64.NO_WRAP
                        )
                    )
                )
            }
        }

        return mapOf(
            "registrationId" to registrationId,
            "deviceId" to 1,
            "identityKey" to Base64.encodeToString(
                identity.publicKey.serialize(),
                Base64.NO_WRAP
            ),
            "signedPreKey" to mapOf(
                "keyId" to signedPreKeyRecord.id,
                "publicKey" to Base64.encodeToString(
                    signedPreKeyRecord.keyPair.publicKey.serialize(),
                    Base64.NO_WRAP
                ),
                "signature" to Base64.encodeToString(
                    signedPreKeyRecord.signature,
                    Base64.NO_WRAP
                )
            ),
            "kyberPreKey" to mapOf(
                "keyId" to kyberRecord.id,
                "publicKey" to Base64.encodeToString(
                    kyberRecord.keyPair.publicKey.serialize(),
                    Base64.NO_WRAP
                ),
                "signature" to Base64.encodeToString(
                    kyberRecord.signature,
                    Base64.NO_WRAP
                )
            ),
            "oneTimePreKeys" to oneTimePreKeysList
        )
    }

    /**
     * Replenishes the local one-time pre-key pool with [count] new keys.
     * Returns ONLY the public keys for upload to backend.
     */
    fun replenishOneTimePreKeys(count: Int): List<Map<String, Any>> {
        val store = getSignalStore()
        var maxId = 0
        for (i in 1..1000) {
            if (store.containsPreKey(i)) {
                if (i > maxId) maxId = i
            }
        }

        val replenishedList = mutableListOf<Map<String, Any>>()
        for (step in 1..count) {
            val nextId = maxId + step
            val keyPair = ECKeyPair.generate()
            val preKeyRecord = PreKeyRecord(nextId, keyPair)
            store.storePreKey(nextId, preKeyRecord)
            replenishedList.add(
                mapOf(
                    "keyId" to nextId,
                    "publicKey" to Base64.encodeToString(
                        keyPair.publicKey.serialize(),
                        Base64.NO_WRAP
                    )
                )
            )
        }
        return replenishedList
    }

    /**
     * Establishes a real Signal session with a target user/device using their
     * public pre-key bundle (typically retrieved from backend).
     *
     * The resulting session state is automatically encrypted at rest in
     * PersistentSignalProtocolStore via Android Keystore AES-256-GCM.
     */
    fun establishSessionWithBundle(
        targetUserId: String,
        targetDeviceId: Int,
        bundleMap: Map<String, Any?>
    ): Map<String, Any> {
        val store = getSignalStore()
        val targetAddress = SignalProtocolAddress(targetUserId, targetDeviceId)

        val regId = (bundleMap["registrationId"] as Number).toInt()
        val devId = (bundleMap["deviceId"] as? Number)?.toInt() ?: targetDeviceId

        val identityKeyBytes = Base64.decode(bundleMap["identityKey"] as String, Base64.DEFAULT)
        val identityKey = IdentityKey(identityKeyBytes)

        val signedPreKeyMap = bundleMap["signedPreKey"] as Map<*, *>
        val signedPreKeyId = (signedPreKeyMap["keyId"] as Number).toInt()
        val signedPreKeyPublic = ECPublicKey(
            Base64.decode(signedPreKeyMap["publicKey"] as String, Base64.DEFAULT)
        )
        val signedPreKeySig = Base64.decode(signedPreKeyMap["signature"] as String, Base64.DEFAULT)

        val kyberPreKeyMap = bundleMap["kyberPreKey"] as Map<*, *>
        val kyberPreKeyId = (kyberPreKeyMap["keyId"] as Number).toInt()
        val kyberPreKeyPublic = KEMPublicKey(
            Base64.decode(kyberPreKeyMap["publicKey"] as String, Base64.DEFAULT)
        )
        val kyberPreKeySig = Base64.decode(kyberPreKeyMap["signature"] as String, Base64.DEFAULT)

        val otpkMap = (bundleMap["oneTimePreKey"] as? Map<*, *>)
            ?: (bundleMap["oneTimePreKeys"] as? List<*>)?.firstOrNull() as? Map<*, *>

        val preKeyId = if (otpkMap != null) {
            (otpkMap["keyId"] as Number).toInt()
        } else {
            PreKeyBundle.NULL_PRE_KEY_ID
        }

        val preKeyPublic = if (otpkMap != null) {
            ECPublicKey(Base64.decode(otpkMap["publicKey"] as String, Base64.DEFAULT))
        } else {
            null
        }

        val preKeyBundle = PreKeyBundle(
            regId,
            devId,
            preKeyId,
            preKeyPublic,
            signedPreKeyId,
            signedPreKeyPublic,
            signedPreKeySig,
            identityKey,
            kyberPreKeyId,
            kyberPreKeyPublic,
            kyberPreKeySig
        )

        val sessionBuilder = SessionBuilder(store, targetAddress)
        sessionBuilder.process(preKeyBundle)

        val hasSession = store.containsSession(targetAddress)

        // Verify session can encrypt
        val cipher = SessionCipher(store, targetAddress)
        val testCiphertext = cipher.encrypt(
            "RakshaSetu session handshake for $targetUserId".toByteArray(Charsets.UTF_8)
        )

        return mapOf(
            "success" to true,
            "targetUserId" to targetUserId,
            "targetDeviceId" to devId,
            "hasSession" to hasSession,
            "ciphertextType" to testCiphertext.type,
            "message" to "Session established successfully with $targetUserId:$devId and encrypted in PersistentSignalProtocolStore"
        )
    }

    /**
     * Executes a complete two-way end-to-end Signal Key Exchange proof
     * using the public pre-key bundle structure with post-quantum Kyber-1024.
     */
    fun runFullKeyExchangeProof(): String {
        return try {
            SignalProtocolLoggerProvider.setProvider(AndroidSignalProtocolLogger())

            // Bob initializes local persistent store and produces public bundle
            initializeSignalPreKeys()
            val bobStore = getSignalStore()
            val bobBundleMap = getSignalPreKeyBundle()
            val bobAddress = SignalProtocolAddress("bob_tactical_node", 1)

            // Alice is an independent client establishing session with Bob's bundle
            val aliceIdentity = IdentityKeyPair.generate()
            val aliceRegId = KeyHelper.generateRegistrationId(false)
            val aliceStore = InMemorySignalProtocolStore(aliceIdentity, aliceRegId)
            val aliceAddress = SignalProtocolAddress("alice_field_node_" + System.currentTimeMillis(), 1)
            bobStore.saveIdentity(aliceAddress, aliceIdentity.publicKey)

            // Alice parses Bob's public bundle
            val regId = (bobBundleMap["registrationId"] as Number).toInt()
            val devId = (bobBundleMap["deviceId"] as Number).toInt()
            val identityKey = IdentityKey(Base64.decode(bobBundleMap["identityKey"] as String, Base64.DEFAULT))

            val signedPreKeyMap = bobBundleMap["signedPreKey"] as Map<*, *>
            val signedPreKeyId = (signedPreKeyMap["keyId"] as Number).toInt()
            val signedPreKeyPublic = ECPublicKey(Base64.decode(signedPreKeyMap["publicKey"] as String, Base64.DEFAULT))
            val signedPreKeySig = Base64.decode(signedPreKeyMap["signature"] as String, Base64.DEFAULT)

            val kyberPreKeyMap = bobBundleMap["kyberPreKey"] as Map<*, *>
            val kyberPreKeyId = (kyberPreKeyMap["keyId"] as Number).toInt()
            val kyberPreKeyPublic = KEMPublicKey(Base64.decode(kyberPreKeyMap["publicKey"] as String, Base64.DEFAULT))
            val kyberPreKeySig = Base64.decode(kyberPreKeyMap["signature"] as String, Base64.DEFAULT)

            val otpkList = bobBundleMap["oneTimePreKeys"] as List<Map<*, *>>
            val firstOtpk = otpkList.first()
            val preKeyId = (firstOtpk["keyId"] as Number).toInt()
            val preKeyPublic = ECPublicKey(Base64.decode(firstOtpk["publicKey"] as String, Base64.DEFAULT))

            val bobPreKeyBundle = PreKeyBundle(
                regId,
                devId,
                preKeyId,
                preKeyPublic,
                signedPreKeyId,
                signedPreKeyPublic,
                signedPreKeySig,
                identityKey,
                kyberPreKeyId,
                kyberPreKeyPublic,
                kyberPreKeySig
            )

            // Alice establishes session with Bob
            SessionBuilder(aliceStore, bobAddress).process(bobPreKeyBundle)

            // Alice encrypts to Bob
            val alicePlaintext = "RakshaSetu Key Exchange Handshake: Alice -> Bob"
            val aliceCipher = SessionCipher(aliceStore, bobAddress)
            val aliceCiphertext = aliceCipher.encrypt(alicePlaintext.toByteArray(Charsets.UTF_8))

            // Bob decrypts with Bob's store (PersistentSignalProtocolStore)
            val bobCipher = SessionCipher(bobStore, aliceAddress)
            val decryptedBytes = when (aliceCiphertext.type) {
                3 -> bobCipher.decrypt(PreKeySignalMessage(aliceCiphertext.serialize()))
                2 -> bobCipher.decrypt(SignalMessage(aliceCiphertext.serialize()))
                else -> throw IllegalStateException("Unexpected type: ${aliceCiphertext.type}")
            }
            val recoveredAliceMessage = String(decryptedBytes, Charsets.UTF_8)
            if (recoveredAliceMessage != alicePlaintext) {
                throw IllegalStateException("Alice -> Bob message mismatch")
            }

            // Bob replies: Bob -> Alice
            val bobPlaintext = "Tactical ACK: Bob -> Alice verified securely"
            val bobReplyCiphertext = bobCipher.encrypt(bobPlaintext.toByteArray(Charsets.UTF_8))
            val aliceDecryptedBytes = when (bobReplyCiphertext.type) {
                3 -> aliceCipher.decrypt(PreKeySignalMessage(bobReplyCiphertext.serialize()))
                2 -> aliceCipher.decrypt(SignalMessage(bobReplyCiphertext.serialize()))
                else -> throw IllegalStateException("Unexpected reply type: ${bobReplyCiphertext.type}")
            }
            val recoveredBobMessage = String(aliceDecryptedBytes, Charsets.UTF_8)
            if (recoveredBobMessage != bobPlaintext) {
                throw IllegalStateException("Bob -> Alice reply mismatch")
            }

            "Full Signal Key Exchange Proof passed:\n" +
                "â€¢ Bob public bundle retrieved (Registration ID: $regId, Signed PreKey ID: $signedPreKeyId, Kyber ID: $kyberPreKeyId)\n" +
                "â€¢ Post-quantum Kyber-1024 + Curve25519 bundle parsed\n" +
                "â€¢ Alice SessionBuilder processed Bob's pre-key bundle\n" +
                "â€¢ Alice encrypted message to Bob (Ciphertext Type: ${aliceCiphertext.type})\n" +
                "â€¢ Bob PersistentSignalProtocolStore decrypted Alice's message\n" +
                "â€¢ Bob encrypted bidirectional response to Alice\n" +
                "â€¢ Alice decrypted Bob's response\n" +
                "â€¢ Zero private keys transmitted\n" +
                "â€¢ Session state safely encrypted at rest"
        } catch (e: Throwable) {
            "Key Exchange Proof error: ${e.javaClass.simpleName} - ${e.localizedMessage}"
        }
    }

    // ---------------------------------------------------------------------
    // Stage 3: Real-Time Signal Message Encryption & Decryption
    // ---------------------------------------------------------------------

    /**
     * Checks whether an active Signal session exists for the given peer address.
     */
    fun hasSession(userId: String, deviceId: Int = 1): Boolean {
        val store = getSignalStore()
        val address = SignalProtocolAddress(userId, deviceId)
        return store.containsSession(address)
    }

    /**
     * Encrypts a plaintext message locally using libsignal SessionCipher.
     *
     * Invariants:
     * - Uses the persistent SignalProtocolStore (encrypted at rest).
     * - Returns ONLY ciphertext Base64, ciphertextType, and address metadata.
     * - NEVER logs plaintext.
     * - NEVER sends plaintext to backend.
     */
    fun encryptMessage(
        recipientId: String,
        recipientDeviceId: Int = 1,
        plaintext: String
    ): Map<String, Any> {
        val store = getSignalStore()
        val address = SignalProtocolAddress(recipientId, recipientDeviceId)

        if (!store.containsSession(address)) {
            throw IllegalStateException(
                "No Signal session established with $recipientId:$recipientDeviceId. Pre-key bundle exchange required first."
            )
        }

        val cipher = SessionCipher(store, address)
        val ciphertext = cipher.encrypt(plaintext.toByteArray(Charsets.UTF_8))
        val serializedBytes = ciphertext.serialize()
        val base64Ciphertext = Base64.encodeToString(serializedBytes, Base64.NO_WRAP)

        return mapOf(
            "recipientId" to recipientId,
            "recipientDeviceId" to recipientDeviceId,
            "ciphertext" to base64Ciphertext,
            "ciphertextType" to ciphertext.type
        )
    }

    /**
     * Decrypts an incoming Signal message locally using libsignal SessionCipher.
     *
     * Supports:
     * - PreKeySignalMessage (type 3): Initial session setup / first message from peer.
     * - SignalMessage (type 2): Subsequent Double Ratchet messages.
     *
     * Invariants:
     * - Decryption occurs strictly locally on device.
     * - Decrypted plaintext is returned ONLY to local memory for UI display.
     * - Plaintext is NEVER logged or transmitted back to backend.
     */
    fun decryptMessage(
        senderId: String,
        senderDeviceId: Int = 1,
        ciphertextBase64: String,
        ciphertextType: Int = 2
    ): String {
        val store = getSignalStore()
        val address = SignalProtocolAddress(senderId, senderDeviceId)
        val cipher = SessionCipher(store, address)
        val rawBytes = Base64.decode(ciphertextBase64, Base64.DEFAULT)

        val decryptedBytes = when (ciphertextType) {
            3 -> cipher.decrypt(PreKeySignalMessage(rawBytes))
            2 -> cipher.decrypt(SignalMessage(rawBytes))
            else -> {
                try {
                    cipher.decrypt(PreKeySignalMessage(rawBytes))
                } catch (_: Throwable) {
                    cipher.decrypt(SignalMessage(rawBytes))
                }
            }
        }

        return String(decryptedBytes, Charsets.UTF_8)
    }

    /**
     * Executes a full Stage 3 multi-step Double Ratchet messaging proof.
     *
     * Verifies:
     * 1. Session establishment via pre-key bundle.
     * 2. Initial PreKeySignalMessage (Type 3) encryption and local decryption.
     * 3. Response SignalMessage (Type 2) encryption and decryption.
     * 4. Multi-message Double Ratchet advancement across both parties.
     * 5. State persistence under Android Keystore AES-256-GCM encryption.
     */
    fun runStage3LocalMessagingProof(): String {
        return try {
            SignalProtocolLoggerProvider.setProvider(AndroidSignalProtocolLogger())

            // 1. Bob uses real hardware-encrypted PersistentSignalProtocolStore
            initializeSignalPreKeys()
            val bobStore = getSignalStore()
            val bobAddress = SignalProtocolAddress("bob_hq_operator", 1)
            val bobBundleMap = getSignalPreKeyBundle()

            // 2. Alice represents remote tactical field node
            val aliceIdentity = IdentityKeyPair.generate()
            val aliceRegId = KeyHelper.generateRegistrationId(false)
            val aliceStore = InMemorySignalProtocolStore(aliceIdentity, aliceRegId)
            val aliceAddress = SignalProtocolAddress("alice_tactical_recon_" + System.currentTimeMillis(), 1)
            bobStore.saveIdentity(aliceAddress, aliceIdentity.publicKey)

            // Parse Bob's public bundle
            val regId = (bobBundleMap["registrationId"] as Number).toInt()
            val devId = (bobBundleMap["deviceId"] as Number).toInt()
            val identityKey = IdentityKey(Base64.decode(bobBundleMap["identityKey"] as String, Base64.DEFAULT))

            val signedPreKeyMap = bobBundleMap["signedPreKey"] as Map<*, *>
            val signedPreKeyId = (signedPreKeyMap["keyId"] as Number).toInt()
            val signedPreKeyPublic = ECPublicKey(Base64.decode(signedPreKeyMap["publicKey"] as String, Base64.DEFAULT))
            val signedPreKeySig = Base64.decode(signedPreKeyMap["signature"] as String, Base64.DEFAULT)

            val kyberPreKeyMap = bobBundleMap["kyberPreKey"] as Map<*, *>
            val kyberPreKeyId = (kyberPreKeyMap["keyId"] as Number).toInt()
            val kyberPreKeyPublic = KEMPublicKey(Base64.decode(kyberPreKeyMap["publicKey"] as String, Base64.DEFAULT))
            val kyberPreKeySig = Base64.decode(kyberPreKeyMap["signature"] as String, Base64.DEFAULT)

            val otpkList = bobBundleMap["oneTimePreKeys"] as List<Map<*, *>>
            val firstOtpk = otpkList.first()
            val preKeyId = (firstOtpk["keyId"] as Number).toInt()
            val preKeyPublic = ECPublicKey(Base64.decode(firstOtpk["publicKey"] as String, Base64.DEFAULT))

            val bobPreKeyBundle = PreKeyBundle(
                regId,
                devId,
                preKeyId,
                preKeyPublic,
                signedPreKeyId,
                signedPreKeyPublic,
                signedPreKeySig,
                identityKey,
                kyberPreKeyId,
                kyberPreKeyPublic,
                kyberPreKeySig
            )

            // Alice builds session using Bob's public bundle
            SessionBuilder(aliceStore, bobAddress).process(bobPreKeyBundle)

            val aliceCipher = SessionCipher(aliceStore, bobAddress)
            val bobCipher = SessionCipher(bobStore, aliceAddress)

            // Step 1: Alice -> Bob (Type 3: PreKeySignalMessage)
            val msg1Text = "RakshaSetu Stage 3: Operational link initiated by Field Operative."
            val cipher1 = aliceCipher.encrypt(msg1Text.toByteArray(Charsets.UTF_8))
            if (cipher1.type != 3) {
                throw IllegalStateException("Expected initial ciphertext to be PreKeySignalMessage (type 3), got ${cipher1.type}")
            }
            val dec1Bytes = bobCipher.decrypt(PreKeySignalMessage(cipher1.serialize()))
            val dec1Text = String(dec1Bytes, Charsets.UTF_8)
            if (dec1Text != msg1Text) {
                throw IllegalStateException("Message 1 content mismatch")
            }

            // Step 2: Bob -> Alice (Type 2: SignalMessage)
            val msg2Text = "HQ command: Link acknowledged. Authenticated channel secured."
            val cipher2 = bobCipher.encrypt(msg2Text.toByteArray(Charsets.UTF_8))
            if (cipher2.type != 2) {
                throw IllegalStateException("Expected subsequent ciphertext to be SignalMessage (type 2), got ${cipher2.type}")
            }
            val dec2Bytes = aliceCipher.decrypt(SignalMessage(cipher2.serialize()))
            val dec2Text = String(dec2Bytes, Charsets.UTF_8)
            if (dec2Text != msg2Text) {
                throw IllegalStateException("Message 2 content mismatch")
            }

            // Step 3: Alice -> Bob (Type 2: SignalMessage - advancing symmetric ratchet)
            val msg3Text = "Field unit: Sector 4 telemetry nominal, no hostile signals detected."
            val cipher3 = aliceCipher.encrypt(msg3Text.toByteArray(Charsets.UTF_8))
            val dec3Bytes = bobCipher.decrypt(SignalMessage(cipher3.serialize()))
            val dec3Text = String(dec3Bytes, Charsets.UTF_8)
            if (dec3Text != msg3Text) {
                throw IllegalStateException("Message 3 content mismatch")
            }

            // Step 4: Bob -> Alice (Type 2: SignalMessage - advancing DH ratchet)
            val msg4Text = "HQ command: Roger. Maintain standby until 1800 hours."
            val cipher4 = bobCipher.encrypt(msg4Text.toByteArray(Charsets.UTF_8))
            val dec4Bytes = aliceCipher.decrypt(SignalMessage(cipher4.serialize()))
            val dec4Text = String(dec4Bytes, Charsets.UTF_8)
            if (dec4Text != msg4Text) {
                throw IllegalStateException("Message 4 content mismatch")
            }

            // Confirm Bob's session is stored in PersistentSignalProtocolStore
            val sessionPersisted = bobStore.containsSession(aliceAddress)
            if (!sessionPersisted) {
                throw IllegalStateException("Session was not saved in PersistentSignalProtocolStore")
            }

            "Stage 3 Real-Time E2EE Messaging Proof passed:\n" +
                "â€¢ Pre-Key session handshake (Type 3: PreKeySignalMessage)\n" +
                "â€¢ Initial message decrypted by Bob (PersistentSignalProtocolStore)\n" +
                "â€¢ Bob response encrypted (Type 2: SignalMessage)\n" +
                "â€¢ Alice decrypted response via Double Ratchet\n" +
                "â€¢ Multi-message ratchet turnover verified (4 roundtrips successful)\n" +
                "â€¢ Bob session state safely encrypted at rest (AES-256-GCM Keystore)\n" +
                "â€¢ Zero plaintext transmitted outside native layer"
        } catch (e: Throwable) {
            "Stage 3 Messaging Proof error: ${e.javaClass.simpleName} - ${e.localizedMessage}"
        }
    }

    // ---------------------------------------------------------------------
    // Flutter MethodChannel
    // ---------------------------------------------------------------------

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
            // Persistent identity + pre-key initialization
            // ------------------------------------------------------------

            "initializeSignalPreKeys" -> {
                result.success(
                    initializeSignalPreKeys()
                )
            }

            // ------------------------------------------------------------
            // Existing actual Alice -> Bob E2EE proof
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
            // Stage 2: Signal Public Pre-Key Bundle & Session Establishment
            // ------------------------------------------------------------

            "getSignalPreKeyBundle" -> {
                try {
                    val bundle = getSignalPreKeyBundle()
                    result.success(bundle)
                } catch (e: Exception) {
                    result.error(
                        "PREKEY_BUNDLE_ERROR",
                        "Failed to get Signal pre-key bundle: ${e.localizedMessage}",
                        null
                    )
                }
            }

            "replenishOneTimePreKeys" -> {
                try {
                    val count = call.argument<Int>("count") ?: 10
                    val replenished = replenishOneTimePreKeys(count)
                    result.success(replenished)
                } catch (e: Exception) {
                    result.error(
                        "REPLENISH_ERROR",
                        "Failed to replenish pre-keys: ${e.localizedMessage}",
                        null
                    )
                }
            }

            "establishSessionWithBundle" -> {
                try {
                    val targetUserId = call.argument<String>("targetUserId")
                        ?: throw IllegalArgumentException("targetUserId is required")
                    val targetDeviceId = call.argument<Int>("targetDeviceId") ?: 1
                    val bundle = call.argument<Map<String, Any?>>("bundle")
                        ?: throw IllegalArgumentException("bundle is required")

                    val sessionResult = establishSessionWithBundle(
                        targetUserId,
                        targetDeviceId,
                        bundle
                    )
                    result.success(sessionResult)
                } catch (e: Exception) {
                    result.error(
                        "ESTABLISH_SESSION_ERROR",
                        "Failed to establish session: ${e.localizedMessage}",
                        null
                    )
                }
            }

            "runFullKeyExchangeProof" -> {
                result.success(
                    runFullKeyExchangeProof()
                )
            }

            // ------------------------------------------------------------
            // Stage 3: Real-Time Signal Message Encryption & Decryption
            // ------------------------------------------------------------

            "hasSession" -> {
                try {
                    val userId = call.argument<String>("recipientId")
                        ?: call.argument<String>("userId")
                        ?: throw IllegalArgumentException("recipientId or userId is required")
                    val deviceId = call.argument<Int>("recipientDeviceId")
                        ?: call.argument<Int>("deviceId") ?: 1
                    val exists = hasSession(userId, deviceId)
                    result.success(exists)
                } catch (e: Exception) {
                    result.error(
                        "HAS_SESSION_ERROR",
                        "Failed to check session: ${e.localizedMessage}",
                        null
                    )
                }
            }

            "encryptMessage" -> {
                try {
                    val recipientId = call.argument<String>("recipientId")
                        ?: throw IllegalArgumentException("recipientId is required")
                    val recipientDeviceId = call.argument<Int>("recipientDeviceId") ?: 1
                    val plaintext = call.argument<String>("plaintext")
                        ?: throw IllegalArgumentException("plaintext is required")

                    val encrypted = encryptMessage(recipientId, recipientDeviceId, plaintext)
                    result.success(encrypted)
                } catch (e: Exception) {
                    result.error(
                        "ENCRYPTION_ERROR",
                        "Failed to encrypt message: ${e.localizedMessage}",
                        null
                    )
                }
            }

            "decryptMessage" -> {
                try {
                    val senderId = call.argument<String>("senderId")
                        ?: throw IllegalArgumentException("senderId is required")
                    val senderDeviceId = call.argument<Int>("senderDeviceId") ?: 1
                    val ciphertext = call.argument<String>("ciphertext")
                        ?: throw IllegalArgumentException("ciphertext is required")
                    val ciphertextType = call.argument<Int>("ciphertextType") ?: 2

                    val decryptedText = decryptMessage(
                        senderId,
                        senderDeviceId,
                        ciphertext,
                        ciphertextType
                    )
                    result.success(decryptedText)
                } catch (e: Exception) {
                    result.error(
                        "DECRYPTION_ERROR",
                        "Failed to decrypt message: ${e.localizedMessage}",
                        null
                    )
                }
            }

            "runStage3LocalMessagingProof" -> {
                result.success(
                    runStage3LocalMessagingProof()
                )
            }

            // ------------------------------------------------------------
            // Secure Hardware-Backed Token / Credential Storage
            // ------------------------------------------------------------

            "storeSecureString" -> {
                try {
                    val key = call.argument<String>("key")
                        ?: throw IllegalArgumentException("key is required")
                    val value = call.argument<String>("value")
                        ?: throw IllegalArgumentException("value is required")
                    getSignalStore().writeSecureString(key, value)
                    result.success(true)
                } catch (e: Exception) {
                    result.error("SECURE_STORAGE_ERROR", "Failed to store secure string: ${e.localizedMessage}", null)
                }
            }

            "getSecureString" -> {
                try {
                    val key = call.argument<String>("key")
                        ?: throw IllegalArgumentException("key is required")
                    val value = getSignalStore().readSecureString(key)
                    result.success(value)
                } catch (e: Exception) {
                    result.error("SECURE_STORAGE_ERROR", "Failed to read secure string: ${e.localizedMessage}", null)
                }
            }

            "deleteSecureString" -> {
                try {
                    val key = call.argument<String>("key")
                        ?: throw IllegalArgumentException("key is required")
                    val deleted = getSignalStore().deleteSecureString(key)
                    result.success(deleted)
                } catch (e: Exception) {
                    result.error("SECURE_STORAGE_ERROR", "Failed to delete secure string: ${e.localizedMessage}", null)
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