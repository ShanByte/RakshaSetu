import 'dart:convert';
import 'dart:io';
import 'native_security_service.dart';

/// Result object for pre-key bundle publishing.
class PublishBundleResult {
  final bool success;
  final int publishedKeysCount;
  final String? error;
  final Map<String, dynamic>? rawResponse;

  const PublishBundleResult({
    required this.success,
    this.publishedKeysCount = 0,
    this.error,
    this.rawResponse,
  });
}

/// Service managing public Signal pre-key bundle publishing, peer discovery,
/// OTPK replenishment, and session establishment via backend REST endpoints.
///
/// CRITICAL SECURITY INVARIANTS:
/// - Private keys, AES keys, and local session stores are NEVER transmitted.
/// - Only public pre-key bundle components are uploaded or downloaded.
/// - All communication is authenticated with Bearer tokens.
class SignalKeyExchangeService {
  final NativeSecurityService _nativeSecurity;
  final String _defaultBaseUrl;

  SignalKeyExchangeService({
    NativeSecurityService? nativeSecurity,
    String? baseUrl,
  })  : _nativeSecurity = nativeSecurity ?? const NativeSecurityService(),
        // 10.0.2.2 is Android emulator alias for host loopback 127.0.0.1
        _defaultBaseUrl = baseUrl ?? 'http://10.0.2.2:3000';

  String get baseUrl => _defaultBaseUrl;

  /// Retrieves the public pre-key bundle from the native encrypted store
  /// and publishes it to the backend.
  Future<PublishBundleResult> publishPreKeyBundle({
    required String accessToken,
    String? baseUrl,
  }) async {
    try {
      // 1. Obtain public bundle from native layer (public keys only)
      final bundle = await _nativeSecurity.getSignalPreKeyBundle();

      // 2. Transmit to backend
      final targetUrl = Uri.parse('${baseUrl ?? _defaultBaseUrl}/api/v1/prekeys');
      final client = HttpClient();
      client.connectionTimeout = const Duration(seconds: 10);

      try {
        final request = await client.postUrl(targetUrl);
        request.headers.contentType = ContentType.json;
        request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $accessToken');
        request.write(jsonEncode(bundle));

        final response = await request.close();
        final responseBody = await response.transform(utf8.decoder).join();

        if (response.statusCode == 201 || response.statusCode == 200) {
          final data = jsonDecode(responseBody) as Map<String, dynamic>;
          return PublishBundleResult(
            success: true,
            publishedKeysCount: (data['publishedKeysCount'] as num?)?.toInt() ?? 0,
            rawResponse: data,
          );
        } else {
          return PublishBundleResult(
            success: false,
            error: 'Backend HTTP ${response.statusCode}: $responseBody',
          );
        }
      } finally {
        client.close();
      }
    } catch (e) {
      return PublishBundleResult(
        success: false,
        error: 'Publishing failed: $e',
      );
    }
  }

  /// Retrieves a peer's public pre-key bundle from backend.
  /// Backend atomically pops 1 OTPK from peer's pool.
  Future<Map<String, dynamic>> fetchPeerPreKeyBundle({
    required String accessToken,
    required String peerUserId,
    String? baseUrl,
  }) async {
    final targetUrl = Uri.parse('${baseUrl ?? _defaultBaseUrl}/api/v1/prekeys/$peerUserId');
    final client = HttpClient();
    client.connectionTimeout = const Duration(seconds: 10);

    try {
      final request = await client.getUrl(targetUrl);
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $accessToken');

      final response = await request.close();
      final responseBody = await response.transform(utf8.decoder).join();

      if (response.statusCode == 200) {
        final data = jsonDecode(responseBody) as Map<String, dynamic>;
        return data;
      } else {
        throw Exception('Failed to fetch pre-key bundle (${response.statusCode}): $responseBody');
      }
    } finally {
      client.close();
    }
  }

  /// Establishes a Signal session with a peer by fetching their pre-key bundle
  /// from the backend and handing it to SessionBuilder in the native layer.
  Future<Map<String, dynamic>> establishPeerSession({
    required String accessToken,
    required String peerUserId,
    int peerDeviceId = 1,
    String? baseUrl,
  }) async {
    // 1. Fetch public bundle from backend
    final bundle = await fetchPeerPreKeyBundle(
      accessToken: accessToken,
      peerUserId: peerUserId,
      baseUrl: baseUrl,
    );

    // 2. Feed bundle into native SessionBuilder
    final result = await _nativeSecurity.establishSessionWithBundle(
      targetUserId: peerUserId,
      targetDeviceId: peerDeviceId,
      bundle: bundle,
    );

    return result;
  }

  /// Queries remaining available OTPK count for the authenticated user.
  Future<int> getAvailablePreKeyCount({
    required String accessToken,
    String? baseUrl,
  }) async {
    final targetUrl = Uri.parse('${baseUrl ?? _defaultBaseUrl}/api/v1/prekeys/count/me');
    final client = HttpClient();
    client.connectionTimeout = const Duration(seconds: 10);

    try {
      final request = await client.getUrl(targetUrl);
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $accessToken');

      final response = await request.close();
      final responseBody = await response.transform(utf8.decoder).join();

      if (response.statusCode == 200) {
        final data = jsonDecode(responseBody) as Map<String, dynamic>;
        return (data['availablePreKeysCount'] as num?)?.toInt() ?? 0;
      } else {
        throw Exception('Failed to get prekey count (${response.statusCode}): $responseBody');
      }
    } finally {
      client.close();
    }
  }

  /// Replenishes the user's OTPK pool if count falls below [threshold].
  Future<int> replenishPreKeysIfNeeded({
    required String accessToken,
    int threshold = 5,
    int count = 10,
    String? baseUrl,
  }) async {
    final currentCount = await getAvailablePreKeyCount(
      accessToken: accessToken,
      baseUrl: baseUrl,
    );

    if (currentCount >= threshold) {
      return currentCount;
    }

    // Generate new keys locally in native encrypted store
    final newKeys = await _nativeSecurity.replenishOneTimePreKeys(count);

    // Upload public keys to backend
    final targetUrl = Uri.parse('${baseUrl ?? _defaultBaseUrl}/api/v1/prekeys/replenish');
    final client = HttpClient();
    client.connectionTimeout = const Duration(seconds: 10);

    try {
      final request = await client.postUrl(targetUrl);
      request.headers.contentType = ContentType.json;
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $accessToken');
      request.write(jsonEncode({'oneTimePreKeys': newKeys}));

      final response = await request.close();
      final responseBody = await response.transform(utf8.decoder).join();

      if (response.statusCode == 200) {
        final data = jsonDecode(responseBody) as Map<String, dynamic>;
        return (data['totalAvailablePreKeys'] as num?)?.toInt() ?? currentCount + count;
      } else {
        throw Exception('Replenishment failed (${response.statusCode}): $responseBody');
      }
    } finally {
      client.close();
    }
  }
}
