package com.example.mobile.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.signal.libsignal.protocol.IdentityKey
import org.signal.libsignal.protocol.IdentityKeyPair
import org.signal.libsignal.protocol.SignalProtocolAddress
import org.signal.libsignal.protocol.ecc.ECPublicKey
import org.signal.libsignal.protocol.groups.state.SenderKeyRecord
import org.signal.libsignal.protocol.groups.state.SenderKeyStore
import org.signal.libsignal.protocol.state.IdentityKeyStore
import org.signal.libsignal.protocol.state.KyberPreKeyRecord
import org.signal.libsignal.protocol.state.PreKeyRecord
import org.signal.libsignal.protocol.state.SessionRecord
import org.signal.libsignal.protocol.state.SignalProtocolStore
import org.signal.libsignal.protocol.state.SignedPreKeyRecord
import java.io.File
import java.security.InvalidAlgorithmParameterException
import java.security.KeyStore
import java.security.SecureRandom
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Hardened Persistent Signal Protocol state store for RakshaSetu.
 *
 * All Signal Protocol state is encrypted at rest using Android Keystore-backed
 * AES-256 in GCM mode (AES/GCM/NoPadding) with fresh random 12-byte IVs for
 * every write.
 *
 * Responsibilities:
 * - Persist and encrypt local libsignal identity.
 * - Persist and encrypt registration ID.
 * - Persist and encrypt remote identities.
 * - Persist and encrypt sessions.
 * - Persist and encrypt pre-keys.
 * - Persist and encrypt signed pre-keys.
 * - Persist and encrypt Kyber pre-keys.
 * - Persist and encrypt sender keys (SenderKeyStore).
 * - Automatic migration of existing plaintext files to encrypted storage.
 * - Encrypted file magic ("RKSH") and version header (0x01).
 * - Atomic write safety preserved.
 * - No sensitive key material or plaintext logged.
 */
class PersistentSignalProtocolStore(
    private val context: Context,
    identityKeyPair: IdentityKeyPair,
    registrationId: Int
) : SignalProtocolStore {

    companion object {
        private const val STORE_DIRECTORY = "signal_store"

        private const val IDENTITY_FILE = "identity.bin"
        private const val REGISTRATION_ID_FILE = "registration_id"

        private const val REMOTE_IDENTITIES_DIRECTORY = "identities"
        private const val SESSIONS_DIRECTORY = "sessions"
        private const val PRE_KEYS_DIRECTORY = "pre_keys"
        private const val SIGNED_PRE_KEYS_DIRECTORY = "signed_pre_keys"
        private const val KYBER_PRE_KEYS_DIRECTORY = "kyber_pre_keys"
        private const val SENDER_KEYS_DIRECTORY = "sender_keys"

        // Cryptographic Constants
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "rakshasetu_signal_store_aes_key"
        private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_IV_LENGTH_BYTES = 12
        private const val GCM_TAG_LENGTH_BITS = 128
        private const val GCM_TAG_LENGTH_BYTES = 16

        // Encrypted File Header (Magic: "RKSH", Version: 1)
        private val FILE_MAGIC = byteArrayOf(
            'R'.code.toByte(),
            'K'.code.toByte(),
            'S'.code.toByte(),
            'H'.code.toByte()
        )
        private const val FILE_VERSION: Byte = 0x01
        private const val HEADER_LENGTH = 5 // 4 bytes magic + 1 byte version
    }

    private val rootDirectory =
        File(context.filesDir, STORE_DIRECTORY).apply {
            mkdirs()
        }

    private val identitiesDirectory =
        File(rootDirectory, REMOTE_IDENTITIES_DIRECTORY).apply {
            mkdirs()
        }

    private val sessionsDirectory =
        File(rootDirectory, SESSIONS_DIRECTORY).apply {
            mkdirs()
        }

    private val preKeysDirectory =
        File(rootDirectory, PRE_KEYS_DIRECTORY).apply {
            mkdirs()
        }

    private val signedPreKeysDirectory =
        File(rootDirectory, SIGNED_PRE_KEYS_DIRECTORY).apply {
            mkdirs()
        }

    private val kyberPreKeysDirectory =
        File(rootDirectory, KYBER_PRE_KEYS_DIRECTORY).apply {
            mkdirs()
        }

    private val senderKeysDirectory =
        File(rootDirectory, SENDER_KEYS_DIRECTORY).apply {
            mkdirs()
        }

    private val credentialsDirectory =
        File(rootDirectory, "credentials").apply {
            mkdirs()
        }

    fun writeSecureString(key: String, value: String) {
        val file = File(credentialsDirectory, "${safeEncode(key)}.bin")
        writeEncrypted(file, value.toByteArray(Charsets.UTF_8))
    }

    fun readSecureString(key: String): String? {
        val file = File(credentialsDirectory, "${safeEncode(key)}.bin")
        if (!file.exists()) return null
        val bytes = readAndMigrateIfNeeded(file)
        return String(bytes, Charsets.UTF_8)
    }

    fun deleteSecureString(key: String): Boolean {
        val file = File(credentialsDirectory, "${safeEncode(key)}.bin")
        return if (file.exists()) file.delete() else true
    }

    private val keyStoreLock = Any()
    @Volatile
    private var cachedKey: SecretKey? = null
    private val secureRandom = SecureRandom()

    init {
        migrateExistingPlaintextFiles()
        saveIdentityIfNeeded(
            identityKeyPair = identityKeyPair,
            registrationId = registrationId
        )
    }

    // ---------------------------------------------------------------------
    // Android Keystore AES-256 Key Management
    // ---------------------------------------------------------------------

    private fun getOrCreateKey(): SecretKey {
        cachedKey?.let { return it }
        synchronized(keyStoreLock) {
            cachedKey?.let { return it }

            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply {
                load(null)
            }

            if (keyStore.containsAlias(KEY_ALIAS)) {
                val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
                if (existing != null) {
                    cachedKey = existing
                    return existing
                }
            }

            val keyGenerator = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES,
                ANDROID_KEYSTORE
            )

            val spec = KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(false)
                .build()

            keyGenerator.init(spec)
            val generated = keyGenerator.generateKey()
            cachedKey = generated
            return generated
        }
    }

    // ---------------------------------------------------------------------
    // Cryptographic Helpers (AES-256 GCM)
    // ---------------------------------------------------------------------

    private fun encrypt(plaintext: ByteArray): ByteArray {
        val secretKey = getOrCreateKey()
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)

        val freshIv = ByteArray(GCM_IV_LENGTH_BYTES).apply {
            secureRandom.nextBytes(this)
        }

        val actualIv = try {
            val spec = GCMParameterSpec(GCM_TAG_LENGTH_BITS, freshIv)
            cipher.init(Cipher.ENCRYPT_MODE, secretKey, spec)
            freshIv
        } catch (_: InvalidAlgorithmParameterException) {
            cipher.init(Cipher.ENCRYPT_MODE, secretKey)
            cipher.iv
        }

        val ciphertext = cipher.doFinal(plaintext)
        val output = ByteArray(HEADER_LENGTH + GCM_IV_LENGTH_BYTES + ciphertext.size)
        System.arraycopy(FILE_MAGIC, 0, output, 0, FILE_MAGIC.size)
        output[4] = FILE_VERSION
        System.arraycopy(actualIv, 0, output, HEADER_LENGTH, GCM_IV_LENGTH_BYTES)
        System.arraycopy(ciphertext, 0, output, HEADER_LENGTH + GCM_IV_LENGTH_BYTES, ciphertext.size)
        return output
    }

    private fun isEncrypted(data: ByteArray): Boolean {
        if (data.size < HEADER_LENGTH + GCM_IV_LENGTH_BYTES + GCM_TAG_LENGTH_BYTES) {
            return false
        }
        return data[0] == FILE_MAGIC[0] &&
               data[1] == FILE_MAGIC[1] &&
               data[2] == FILE_MAGIC[2] &&
               data[3] == FILE_MAGIC[3] &&
               data[4] == FILE_VERSION
    }

    private fun decrypt(data: ByteArray): ByteArray {
        if (!isEncrypted(data)) {
            throw IllegalArgumentException("Data is not encrypted with RakshaSetu header")
        }
        val secretKey = getOrCreateKey()
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        val iv = ByteArray(GCM_IV_LENGTH_BYTES)
        System.arraycopy(data, HEADER_LENGTH, iv, 0, GCM_IV_LENGTH_BYTES)
        val spec = GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv)
        cipher.init(Cipher.DECRYPT_MODE, secretKey, spec)
        val ciphertextOffset = HEADER_LENGTH + GCM_IV_LENGTH_BYTES
        val ciphertextLength = data.size - ciphertextOffset
        return cipher.doFinal(data, ciphertextOffset, ciphertextLength)
    }

    private fun writeEncrypted(target: File, plaintext: ByteArray) {
        val encrypted = encrypt(plaintext)
        atomicWrite(target, encrypted)
    }

    private fun readAndMigrateIfNeeded(target: File): ByteArray {
        val rawBytes = target.readBytes()
        return if (isEncrypted(rawBytes)) {
            decrypt(rawBytes)
        } else {
            // Plaintext detected: immediately migrate by rewriting encrypted
            writeEncrypted(target, rawBytes)
            rawBytes
        }
    }

    private fun migrateExistingPlaintextFiles() {
        val identityFile = File(rootDirectory, IDENTITY_FILE)
        migrateFileIfNeeded(identityFile)

        val registrationFile = File(rootDirectory, REGISTRATION_ID_FILE)
        migrateFileIfNeeded(registrationFile)

        listOf(
            identitiesDirectory,
            sessionsDirectory,
            preKeysDirectory,
            signedPreKeysDirectory,
            kyberPreKeysDirectory,
            senderKeysDirectory
        ).forEach { dir ->
            if (dir.exists()) {
                dir.listFiles()?.forEach { file ->
                    if (file.isFile && !file.name.endsWith(".tmp")) {
                        migrateFileIfNeeded(file)
                    }
                }
            }
        }
    }

    private fun migrateFileIfNeeded(file: File) {
        if (!file.exists() || !file.isFile || file.name.endsWith(".tmp")) return
        val rawBytes = file.readBytes()
        if (!isEncrypted(rawBytes)) {
            writeEncrypted(file, rawBytes)
        }
    }

    // ---------------------------------------------------------------------
    // Local Identity
    // ---------------------------------------------------------------------

    private fun saveIdentityIfNeeded(
        identityKeyPair: IdentityKeyPair,
        registrationId: Int
    ) {
        val identityFile = File(
            rootDirectory,
            IDENTITY_FILE
        )

        if (!identityFile.exists()) {
            writeEncrypted(
                identityFile,
                identityKeyPair.serialize()
            )
        }

        val registrationFile = File(
            rootDirectory,
            REGISTRATION_ID_FILE
        )

        if (!registrationFile.exists()) {
            writeEncrypted(
                registrationFile,
                registrationId
                    .toString()
                    .toByteArray(Charsets.UTF_8)
            )
        }
    }

    override fun getIdentityKeyPair(): IdentityKeyPair {
        val file = File(
            rootDirectory,
            IDENTITY_FILE
        )

        if (!file.exists()) {
            throw IllegalStateException(
                "Signal identity has not been initialized"
            )
        }

        return IdentityKeyPair(
            readAndMigrateIfNeeded(file)
        )
    }

    override fun getLocalRegistrationId(): Int {
        val file = File(
            rootDirectory,
            REGISTRATION_ID_FILE
        )

        if (!file.exists()) {
            throw IllegalStateException(
                "Signal registration ID has not been initialized"
            )
        }

        return String(readAndMigrateIfNeeded(file), Charsets.UTF_8)
            .trim()
            .toInt()
    }

    // ---------------------------------------------------------------------
    // Remote Identity Store
    // ---------------------------------------------------------------------

    override fun saveIdentity(
        address: SignalProtocolAddress,
        identityKey: IdentityKey
    ): IdentityKeyStore.IdentityChange {

        val file = identityFile(address)

        if (!file.exists()) {
            writeEncrypted(
                file,
                identityKey.serialize()
            )

            return IdentityKeyStore.IdentityChange.NEW_OR_UNCHANGED
        }

        val existing = IdentityKey(
            readAndMigrateIfNeeded(file)
        )

        if (existing == identityKey) {
            return IdentityKeyStore.IdentityChange.NEW_OR_UNCHANGED
        }

        writeEncrypted(
            file,
            identityKey.serialize()
        )

        return IdentityKeyStore.IdentityChange.REPLACED_EXISTING
    }

    override fun isTrustedIdentity(
        address: SignalProtocolAddress,
        identityKey: IdentityKey,
        direction: IdentityKeyStore.Direction
    ): Boolean {

        val file = identityFile(address)

        if (!file.exists()) {
            /*
             * First-seen identity.
             *
             * This currently follows a TOFU-style behavior:
             * the first identity is accepted and persisted.
             *
             * A stronger explicit identity-verification policy
             * can be added later.
             */
            return true
        }

        return try {
            IdentityKey(
                readAndMigrateIfNeeded(file)
            ) == identityKey
        } catch (_: Exception) {
            false
        }
    }

    override fun getIdentity(
        address: SignalProtocolAddress
    ): IdentityKey? {

        val file = identityFile(address)

        if (!file.exists()) {
            return null
        }

        return IdentityKey(
            readAndMigrateIfNeeded(file)
        )
    }

    // ---------------------------------------------------------------------
    // Session Store
    // ---------------------------------------------------------------------

    override fun loadSession(
        address: SignalProtocolAddress
    ): SessionRecord {

        val file = sessionFile(address)

        return if (file.exists()) {
            SessionRecord(
                readAndMigrateIfNeeded(file)
            )
        } else {
            SessionRecord()
        }
    }

    override fun loadExistingSessions(
        addresses: MutableList<SignalProtocolAddress>
    ): MutableList<SessionRecord> {

        return addresses
            .filter {
                sessionFile(it).exists()
            }
            .map {
                SessionRecord(
                    readAndMigrateIfNeeded(sessionFile(it))
                )
            }
            .toMutableList()
    }

    override fun getSubDeviceSessions(
        name: String
    ): MutableList<Int> {

        val prefix = "${safeEncode(name)}_"

        if (!sessionsDirectory.exists()) {
            return mutableListOf()
        }

        return sessionsDirectory
            .listFiles()
            ?.mapNotNull { file ->

                val filename = file.name

                if (
                    !filename.startsWith(prefix) ||
                    !filename.endsWith(".bin")
                ) {
                    return@mapNotNull null
                }

                filename
                    .removePrefix(prefix)
                    .removeSuffix(".bin")
                    .toIntOrNull()
            }
            ?.toMutableList()
            ?: mutableListOf()
    }

    override fun storeSession(
        address: SignalProtocolAddress,
        record: SessionRecord
    ) {
        writeEncrypted(
            sessionFile(address),
            record.serialize()
        )
    }

    override fun containsSession(
        address: SignalProtocolAddress
    ): Boolean {
        return sessionFile(address).exists()
    }

    override fun deleteSession(
        address: SignalProtocolAddress
    ) {
        sessionFile(address).delete()
    }

    override fun deleteAllSessions(
        name: String
    ) {

        val prefix = "${safeEncode(name)}_"

        sessionsDirectory
            .listFiles()
            ?.filter {
                it.name.startsWith(prefix)
            }
            ?.forEach {
                it.delete()
            }
    }

    // ---------------------------------------------------------------------
    // Pre-Key Store
    // ---------------------------------------------------------------------

    override fun loadPreKey(
        preKeyId: Int
    ): PreKeyRecord {

        val file = File(
            preKeysDirectory,
            "$preKeyId.bin"
        )

        if (!file.exists()) {
            throw IllegalArgumentException(
                "Pre-key not found: $preKeyId"
            )
        }

        return PreKeyRecord(
            readAndMigrateIfNeeded(file)
        )
    }

    override fun storePreKey(
        preKeyId: Int,
        record: PreKeyRecord
    ) {
        writeEncrypted(
            File(
                preKeysDirectory,
                "$preKeyId.bin"
            ),
            record.serialize()
        )
    }

    override fun containsPreKey(
        preKeyId: Int
    ): Boolean {

        return File(
            preKeysDirectory,
            "$preKeyId.bin"
        ).exists()
    }

    override fun removePreKey(
        preKeyId: Int
    ) {

        File(
            preKeysDirectory,
            "$preKeyId.bin"
        ).delete()
    }

    // ---------------------------------------------------------------------
    // Signed Pre-Key Store
    // ---------------------------------------------------------------------

    override fun loadSignedPreKey(
        signedPreKeyId: Int
    ): SignedPreKeyRecord {

        val file = File(
            signedPreKeysDirectory,
            "$signedPreKeyId.bin"
        )

        if (!file.exists()) {
            throw IllegalArgumentException(
                "Signed pre-key not found: $signedPreKeyId"
            )
        }

        return SignedPreKeyRecord(
            readAndMigrateIfNeeded(file)
        )
    }

    override fun loadSignedPreKeys():
        MutableList<SignedPreKeyRecord> {

        return signedPreKeysDirectory
            .listFiles()
            ?.filter {
                it.extension == "bin" && !it.name.endsWith(".tmp")
            }
            ?.mapNotNull { file ->
                try {
                    SignedPreKeyRecord(
                        readAndMigrateIfNeeded(file)
                    )
                } catch (_: Exception) {
                    null
                }
            }
            ?.toMutableList()
            ?: mutableListOf()
    }

    override fun storeSignedPreKey(
        signedPreKeyId: Int,
        record: SignedPreKeyRecord
    ) {
        writeEncrypted(
            File(
                signedPreKeysDirectory,
                "$signedPreKeyId.bin"
            ),
            record.serialize()
        )
    }

    override fun containsSignedPreKey(
        signedPreKeyId: Int
    ): Boolean {

        return File(
            signedPreKeysDirectory,
            "$signedPreKeyId.bin"
        ).exists()
    }

    override fun removeSignedPreKey(
        signedPreKeyId: Int
    ) {

        File(
            signedPreKeysDirectory,
            "$signedPreKeyId.bin"
        ).delete()
    }

    // ---------------------------------------------------------------------
    // Kyber Pre-Key Store
    // ---------------------------------------------------------------------

    override fun loadKyberPreKey(
        kyberPreKeyId: Int
    ): KyberPreKeyRecord {

        val file = File(
            kyberPreKeysDirectory,
            "$kyberPreKeyId.bin"
        )

        if (!file.exists()) {
            throw IllegalArgumentException(
                "Kyber pre-key not found: $kyberPreKeyId"
            )
        }

        return KyberPreKeyRecord(
            readAndMigrateIfNeeded(file)
        )
    }

    override fun loadKyberPreKeys():
        MutableList<KyberPreKeyRecord> {

        return kyberPreKeysDirectory
            .listFiles()
            ?.filter {
                it.extension == "bin" && !it.name.endsWith(".tmp")
            }
            ?.mapNotNull { file ->
                try {
                    KyberPreKeyRecord(
                        readAndMigrateIfNeeded(file)
                    )
                } catch (_: Exception) {
                    null
                }
            }
            ?.toMutableList()
            ?: mutableListOf()
    }

    override fun storeKyberPreKey(
        kyberPreKeyId: Int,
        record: KyberPreKeyRecord
    ) {
        writeEncrypted(
            File(
                kyberPreKeysDirectory,
                "$kyberPreKeyId.bin"
            ),
            record.serialize()
        )
    }

    override fun containsKyberPreKey(
        kyberPreKeyId: Int
    ): Boolean {

        return File(
            kyberPreKeysDirectory,
            "$kyberPreKeyId.bin"
        ).exists()
    }

    override fun markKyberPreKeyUsed(
        kyberPreKeyId: Int,
        signedPreKeyId: Int,
        baseKey: ECPublicKey
    ) {
        /*
         * Persistent Kyber reuse tracking will be added when the
         * persistent pre-key lifecycle is connected to SessionBuilder.
         *
         * The method is required by SignalProtocolStore.
         */
    }

    // ---------------------------------------------------------------------
    // Sender Key Store
    // ---------------------------------------------------------------------

    override fun storeSenderKey(
        address: SignalProtocolAddress,
        distributionId: UUID,
        record: SenderKeyRecord
    ) {
        writeEncrypted(
            senderKeyFile(
                address,
                distributionId
            ),
            record.serialize()
        )
    }

    override fun loadSenderKey(
        address: SignalProtocolAddress,
        distributionId: UUID
    ): SenderKeyRecord {

        val file = senderKeyFile(
            address,
            distributionId
        )

        if (!file.exists()) {
            throw IllegalStateException(
                "Sender key not found: $distributionId"
            )
        }

        return SenderKeyRecord(
            readAndMigrateIfNeeded(file)
        )
    }

    // ---------------------------------------------------------------------
    // File Helpers
    // ---------------------------------------------------------------------

    private fun identityFile(
        address: SignalProtocolAddress
    ): File {

        return File(
            identitiesDirectory,
            "${safeEncode(address.name)}_${address.deviceId}.bin"
        )
    }

    private fun sessionFile(
        address: SignalProtocolAddress
    ): File {

        return File(
            sessionsDirectory,
            "${safeEncode(address.name)}_${address.deviceId}.bin"
        )
    }

    private fun senderKeyFile(
        address: SignalProtocolAddress,
        distributionId: UUID
    ): File {

        return File(
            senderKeysDirectory,
            "${safeEncode(address.name)}_${address.deviceId}_${distributionId}.bin"
        )
    }

    private fun safeEncode(
        value: String
    ): String {

        return Base64.encodeToString(
            value.toByteArray(Charsets.UTF_8),
            Base64.URL_SAFE or
                Base64.NO_WRAP or
                Base64.NO_PADDING
        )
    }

    private fun atomicWrite(
        target: File,
        data: ByteArray
    ) {

        target.parentFile?.mkdirs()

        val temporary = File(
            target.parentFile,
            "${target.name}.tmp"
        )

        temporary.outputStream().use { output ->
            output.write(data)
            output.flush()
            output.fd.sync()
        }

        if (!temporary.renameTo(target)) {

            target.delete()

            if (!temporary.renameTo(target)) {
                throw IllegalStateException(
                    "Unable to persist Signal state: ${target.name}"
                )
            }
        }
    }
}