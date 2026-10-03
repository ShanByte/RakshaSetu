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
}