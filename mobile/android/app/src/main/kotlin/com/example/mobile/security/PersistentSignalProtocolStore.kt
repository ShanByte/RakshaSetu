package com.example.mobile.security

import android.content.Context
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
import java.util.UUID

/**
 * Persistent Signal Protocol state for RakshaSetu.
 *
 * Stage 2 responsibilities:
 * - Persist local libsignal identity.
 * - Persist registration ID.
 * - Persist remote identities.
 * - Persist sessions.
 * - Persist pre-keys.
 * - Persist signed pre-keys.
 * - Persist Kyber pre-keys.
 * - Provide SenderKeyStore methods required by SignalProtocolStore.
 *
 * IMPORTANT:
 * This first implementation uses Android app-private file storage.
 * The files are NOT encrypted yet.
 *
 * Android Keystore-backed encryption of this store will be added as
 * the next storage-hardening step.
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

    init {
        saveIdentityIfNeeded(
            identityKeyPair = identityKeyPair,
            registrationId = registrationId
        )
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
            atomicWrite(
                identityFile,
                identityKeyPair.serialize()
            )
        }

        val registrationFile = File(
            rootDirectory,
            REGISTRATION_ID_FILE
        )

        if (!registrationFile.exists()) {
            atomicWrite(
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
            file.readBytes()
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

        return file
            .readText(Charsets.UTF_8)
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
            atomicWrite(
                file,
                identityKey.serialize()
            )

            return IdentityKeyStore.IdentityChange.NEW_OR_UNCHANGED
        }

        val existing = IdentityKey(
            file.readBytes()
        )

        if (existing == identityKey) {
            return IdentityKeyStore.IdentityChange.NEW_OR_UNCHANGED
        }

        atomicWrite(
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
                file.readBytes()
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
            file.readBytes()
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
                file.readBytes()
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
                    sessionFile(it).readBytes()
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
        atomicWrite(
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
            file.readBytes()
        )
    }

    override fun storePreKey(
        preKeyId: Int,
        record: PreKeyRecord
    ) {

        atomicWrite(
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
            file.readBytes()
        )
    }

    override fun loadSignedPreKeys():
        MutableList<SignedPreKeyRecord> {

        return signedPreKeysDirectory
            .listFiles()
            ?.filter {
                it.extension == "bin"
            }
            ?.mapNotNull { file ->
                try {
                    SignedPreKeyRecord(
                        file.readBytes()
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

        atomicWrite(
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
            file.readBytes()
        )
    }

    override fun loadKyberPreKeys():
        MutableList<KyberPreKeyRecord> {

        return kyberPreKeysDirectory
            .listFiles()
            ?.filter {
                it.extension == "bin"
            }
            ?.mapNotNull { file ->
                try {
                    KyberPreKeyRecord(
                        file.readBytes()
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

        atomicWrite(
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
    //
    // Required by SignalProtocolStore.
    //
    // Group messaging is outside the current Stage 2 one-to-one
    // messaging scope, but the records are persisted correctly so
    // this implementation satisfies the complete SignalProtocolStore
    // interface.
    // ---------------------------------------------------------------------

    override fun storeSenderKey(
        address: SignalProtocolAddress,
        distributionId: UUID,
        record: SenderKeyRecord
    ) {

        atomicWrite(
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
            /*
             * Sender-key records are not currently used by the
             * one-to-one Stage 2 flow.
             *
             * We need an actual empty record rather than returning
             * null because the interface requires SenderKeyRecord.
             */
            throw IllegalStateException(
                "Sender key not found: $distributionId"
            )
        }

        return SenderKeyRecord(
            file.readBytes()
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