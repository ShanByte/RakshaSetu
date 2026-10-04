import 'package:flutter/services.dart';

/// Service interfacing with the native Android layer via MethodChannel.
/// Preserves the existing 'rakshasetu/security' channel and method names.
class NativeSecurityService {
  static const MethodChannel _channel = MethodChannel('rakshasetu/security');

  const NativeSecurityService();

  /// Tests Flutter to Kotlin native bridge communication.
  Future<String> testNative() async {
    try {
      final result = await _channel.invokeMethod<String>('testNative');
      return result ?? 'Native Android returned no result';
    } on PlatformException catch (e) {
      return 'Native error: ${e.message ?? e.code}';
    } catch (e) {
      return 'Error: $e';
    }
  }

  /// Checks whether a hardware-backed identity key exists in AndroidKeyStore.
  Future<String> getIdentityStatus() async {
    try {
      final result = await _channel.invokeMethod<String>('getIdentityStatus');
      return result ?? 'Native Android returned no result';
    } on PlatformException catch (e) {
      return 'Native error: ${e.message ?? e.code}';
    } catch (e) {
      return 'Error: $e';
    }
  }

  /// Generates a new hardware-backed EC key pair or returns the existing
  /// public key.
  Future<String> generateIdentity() async {
    try {
      final result = await _channel.invokeMethod<String>('generateIdentity');
      return result ?? 'Native Android returned no result';
    } on PlatformException catch (e) {
      return 'Native error: ${e.message ?? e.code}';
    } catch (e) {
      return 'Error: $e';
    }
  }

  /// Initializes and persists the Signal pre-key material.
  ///
  /// This invokes the native Kotlin SecurityBridge, which creates or reuses
  /// the persistent Signal identity and initializes one-time pre-keys,
  /// signed pre-key material, and Kyber pre-key material.
  Future<String> initializeSignalPreKeys() async {
    try {
      final result =
          await _channel.invokeMethod<String>('initializeSignalPreKeys');
      return result ?? 'Native Android returned no result';
    } on PlatformException catch (e) {
      return 'Native error: ${e.message ?? e.code}';
    } catch (e) {
      return 'Error: $e';
    }
  }

  /// Runs a local Alice-to-Bob libsignal encryption/decryption proof.
  ///
  /// This invokes the native Kotlin SecurityBridge, which creates
  /// in-memory Signal identities, establishes a session using a
  /// pre-key bundle, encrypts a plaintext message, decrypts it, and
  /// verifies that the original plaintext was recovered.
  Future<String> runLibsignalE2eeProof() async {
    try {
      final result =
          await _channel.invokeMethod<String>('runLibsignalE2eeProof');
      return result ?? 'Native Android returned no result';
    } on PlatformException catch (e) {
      return 'Native error: ${e.message ?? e.code}';
    } catch (e) {
      return 'Error: $e';
    }
  }

  /// Obtains the public Signal pre-key bundle from the native encrypted store.
  ///
  /// CRITICAL SECURITY INVARIANT:
  /// The native layer returns ONLY public key data (Curve25519 identity public key,
  /// Curve25519 signed pre-key + signature, Kyber-1024 public key + signature,
  /// and one-time pre-key public keys).
  /// Private keys, AES keys, and session records NEVER leave native memory.
  Future<Map<String, dynamic>> getSignalPreKeyBundle() async {
    try {
      final result = await _channel
          .invokeMapMethod<String, dynamic>('getSignalPreKeyBundle');
      if (result == null) {
        throw Exception('Native Android returned empty pre-key bundle');
      }
      return result;
    } on PlatformException catch (e) {
      throw Exception('Native error getting pre-key bundle: ${e.message ?? e.code}');
    }
  }

  /// Replenishes the local one-time pre-key pool by generating [count] new keys
  /// and saving them encrypted in PersistentSignalProtocolStore.
  /// Returns the public keys for upload.
  Future<List<Map<String, dynamic>>> replenishOneTimePreKeys(int count) async {
    try {
      final result = await _channel.invokeListMethod<dynamic>(
        'replenishOneTimePreKeys',
        {'count': count},
      );
      if (result == null) return [];
      return result
          .map((item) => Map<String, dynamic>.from(item as Map))
          .toList();
    } on PlatformException catch (e) {
      throw Exception('Native error replenishing pre-keys: ${e.message ?? e.code}');
    }
  }

  /// Establishes a real Signal session with a target user/device using their
  /// public pre-key bundle (retrieved from backend).
  ///
  /// Session state is saved encrypted in PersistentSignalProtocolStore.
  Future<Map<String, dynamic>> establishSessionWithBundle({
    required String targetUserId,
    int targetDeviceId = 1,
    required Map<String, dynamic> bundle,
  }) async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>(
        'establishSessionWithBundle',
        {
          'targetUserId': targetUserId,
          'targetDeviceId': targetDeviceId,
          'bundle': bundle,
        },
      );
      if (result == null) {
        throw Exception('Native Android returned no session establishment result');
      }
      return result;
    } on PlatformException catch (e) {
      throw Exception('Native error establishing session: ${e.message ?? e.code}');
    }
  }

  /// Executes a full end-to-end Signal Key Exchange proof with Kyber-1024
  /// and PersistentSignalProtocolStore.
  Future<String> runFullKeyExchangeProof() async {
    try {
      final result =
          await _channel.invokeMethod<String>('runFullKeyExchangeProof');
      return result ?? 'Native Android returned no result';
    } on PlatformException catch (e) {
      return 'Native error: ${e.message ?? e.code}';
    } catch (e) {
      return 'Error: $e';
    }
  }

  /// Checks whether an established Signal session exists in the native
  /// encrypted store for the given peer address.
  Future<bool> hasSession({
    required String recipientId,
    int recipientDeviceId = 1,
  }) async {
    try {
      final result = await _channel.invokeMethod<bool>(
        'hasSession',
        {
          'recipientId': recipientId,
          'recipientDeviceId': recipientDeviceId,
        },
      );
      return result ?? false;
    } on PlatformException catch (e) {
      throw Exception('Native error checking session: ${e.message ?? e.code}');
    }
  }

  /// Encrypts a plaintext message locally using libsignal SessionCipher.
  ///
  /// CRITICAL SECURITY INVARIANT:
  /// - Plaintext NEVER leaves native memory during encryption.
  /// - Returns ONLY ciphertext Base64, ciphertextType (2 or 3), and addressing metadata.
  Future<Map<String, dynamic>> encryptMessage({
    required String recipientId,
    int recipientDeviceId = 1,
    required String plaintext,
  }) async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>(
        'encryptMessage',
        {
          'recipientId': recipientId,
          'recipientDeviceId': recipientDeviceId,
          'plaintext': plaintext,
        },
      );
      if (result == null) {
        throw Exception('Native layer returned null ciphertext result');
      }
      return result;
    } on PlatformException catch (e) {
      throw Exception('Native error encrypting message: ${e.message ?? e.code}');
    }
  }

  /// Decrypts an incoming Signal message locally using libsignal SessionCipher.
  ///
  /// Handles PreKeySignalMessage (Type 3) and SignalMessage (Type 2).
  ///
  /// CRITICAL SECURITY INVARIANT:
  /// - Decrypted plaintext is returned strictly to local memory for UI display.
  /// - Plaintext is NEVER sent back to backend or logged.
  Future<String> decryptMessage({
    required String senderId,
    int senderDeviceId = 1,
    required String ciphertext,
    int ciphertextType = 2,
  }) async {
    try {
      final result = await _channel.invokeMethod<String>(
        'decryptMessage',
        {
          'senderId': senderId,
          'senderDeviceId': senderDeviceId,
          'ciphertext': ciphertext,
          'ciphertextType': ciphertextType,
        },
      );
      if (result == null) {
        throw Exception('Native layer returned null decrypted plaintext');
      }
      return result;
    } on PlatformException catch (e) {
      throw Exception('Native error decrypting message: ${e.message ?? e.code}');
    }
  }

  /// Executes the Stage 3 multi-step Double Ratchet messaging proof.
  ///
  /// Verifies:
  /// 1. Pre-key session establishment.
  /// 2. Initial PreKeySignalMessage (Type 3) encryption and local decryption.
  /// 3. Double Ratchet turnover (4 roundtrips).
  /// 4. Session state persistence under Keystore AES-256-GCM encryption.
  Future<String> runStage3LocalMessagingProof() async {
    try {
      final result =
          await _channel.invokeMethod<String>('runStage3LocalMessagingProof');
      return result ?? 'Native Android returned no result';
    } on PlatformException catch (e) {
      return 'Native error: ${e.message ?? e.code}';
    } catch (e) {
      return 'Error: $e';
    }
  }

  /// Securely stores a credential string (JWT access/refresh token) encrypted
  /// with Android Keystore AES-256-GCM.
  Future<bool> storeSecureString(String key, String value) async {
    try {
      final result = await _channel.invokeMethod<bool>(
        'storeSecureString',
        {'key': key, 'value': value},
      );
      return result ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Securely retrieves an encrypted credential string from Android Keystore.
  Future<String?> getSecureString(String key) async {
    try {
      return await _channel.invokeMethod<String>(
        'getSecureString',
        {'key': key},
      );
    } catch (_) {
      return null;
    }
  }

  /// Deletes a stored credential string.
  Future<bool> deleteSecureString(String key) async {
    try {
      final result = await _channel.invokeMethod<bool>(
        'deleteSecureString',
        {'key': key},
      );
      return result ?? false;
    } catch (_) {
      return false;
    }
  }
}