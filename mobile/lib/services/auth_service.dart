import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'native_security_service.dart';

/// Secure authentication service managing backend registration, OTP verification,
/// JWT login, token refresh, and Keystore-backed credential persistence.
///
/// SECURITY INVARIANTS:
/// - Plaintext tokens are NEVER logged or written to plain SharedPreferences.
/// - Tokens are persisted in Android Keystore AES-256-GCM encrypted storage.
/// - Token expiration is proactively detected and refreshed.
/// - If refresh fails, session is invalidated requiring fresh login.
class AuthService {
  static final AuthService _instance = AuthService._internal();
  factory AuthService() => _instance;

  final NativeSecurityService _nativeSecurity;
  final String _defaultBaseUrl;

  /// Real-time notifier for the authenticated session officer/user code for forensic DLP watermarking.
  final ValueNotifier<String?> sessionUserCodeNotifier = ValueNotifier<String?>(null);

  // In-memory cache for fast access and headless test fallback
  String? _cachedAccessToken;
  String? _cachedRefreshToken;
  Map<String, dynamic>? _cachedUser;

  static const String _keyAccessToken = 'auth_access_token';
  static const String _keyRefreshToken = 'auth_refresh_token';
  static const String _keyUserData = 'auth_user_data';

  AuthService._internal({
    NativeSecurityService? nativeSecurity,
    String? baseUrl,
  })  : _nativeSecurity = nativeSecurity ?? const NativeSecurityService(),
        _defaultBaseUrl = baseUrl ?? 'http://10.0.2.2:3000';

  String get baseUrl => _defaultBaseUrl;

  /// Registers an operator node on the backend.
  ///
  /// Sends `servicePpoId`, `name`, and `phone` to `POST /api/v1/register`.
  Future<Map<String, dynamic>> register({
    required String servicePpoId,
    required String name,
    required String phone,
    String? customBaseUrl,
  }) async {
    final client = HttpClient();
    final url = Uri.parse('${customBaseUrl ?? _defaultBaseUrl}/api/v1/register');

    try {
      final request = await client.postUrl(url);
      request.headers.set(HttpHeaders.contentTypeHeader, 'application/json');
      request.write(jsonEncode({
        'servicePpoId': servicePpoId.trim().toUpperCase(),
        'name': name.trim(),
        'phone': phone.replaceAll(RegExp(r'[\s-]'), ''),
      }));

      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      final parsed = jsonDecode(body) as Map<String, dynamic>;

      if (response.statusCode == 201) {
        return parsed['user'] as Map<String, dynamic>;
      } else {
        final errorMsg = parsed['error'] ?? parsed['message'] ?? 'Registration failed (HTTP ${response.statusCode})';
        throw Exception(errorMsg.toString());
      }
    } finally {
      client.close();
    }
  }

  /// Requests a 6-digit verification OTP for the given phone number.
  ///
  /// Calls `POST /api/v1/request-otp`.
  Future<Map<String, dynamic>> requestOtp({
    required String phone,
    String? customBaseUrl,
  }) async {
    final client = HttpClient();
    final url = Uri.parse('${customBaseUrl ?? _defaultBaseUrl}/api/v1/request-otp');

    try {
      final request = await client.postUrl(url);
      request.headers.set(HttpHeaders.contentTypeHeader, 'application/json');
      request.write(jsonEncode({
        'phone': phone.replaceAll(RegExp(r'[\s-]'), ''),
      }));

      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      final parsed = jsonDecode(body) as Map<String, dynamic>;

      if (response.statusCode >= 200 && response.statusCode < 300) {
        return parsed;
      } else {
        final errorMsg = parsed['error'] ?? parsed['message'] ?? 'OTP request failed (HTTP ${response.statusCode})';
        throw Exception(errorMsg.toString());
      }
    } finally {
      client.close();
    }
  }

  /// Authenticates using phone number and 6-digit OTP.
  ///
  /// Extracts the access token from JSON and refresh token from the Set-Cookie header.
  /// Securely stores credentials via Android Keystore AES-256-GCM.
  Future<Map<String, dynamic>> login({
    required String phone,
    required String otp,
    String? customBaseUrl,
  }) async {
    final client = HttpClient();
    final url = Uri.parse('${customBaseUrl ?? _defaultBaseUrl}/api/v1/login');

    try {
      final request = await client.postUrl(url);
      request.headers.set(HttpHeaders.contentTypeHeader, 'application/json');
      request.write(jsonEncode({
        'phone': phone.replaceAll(RegExp(r'[\s-]'), ''),
        'otp': otp.trim(),
      }));

      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      final parsed = jsonDecode(body) as Map<String, dynamic>;

      if (response.statusCode == 200) {
        final accessToken = parsed['accessToken'] as String?;
        if (accessToken == null || accessToken.isEmpty) {
          throw Exception('Backend returned empty access token');
        }

        // Extract refresh token from Set-Cookie header
        String? refreshToken;
        final setCookieHeaders = response.headers[HttpHeaders.setCookieHeader];
        if (setCookieHeaders != null) {
          for (final cookie in setCookieHeaders) {
            final match = RegExp(r'refreshToken=([^;]+)').firstMatch(cookie);
            if (match != null) {
              refreshToken = match.group(1);
              break;
            }
          }
        }

        final user = parsed['user'] as Map<String, dynamic>? ?? {};

        // Persist credentials securely
        await _saveSession(
          accessToken: accessToken,
          refreshToken: refreshToken,
          userData: user,
        );

        return {
          'accessToken': accessToken,
          'user': user,
        };
      } else {
        final errorMsg = parsed['error'] ?? parsed['message'] ?? 'Authentication failed (HTTP ${response.statusCode})';
        throw Exception(errorMsg.toString());
      }
    } finally {
      client.close();
    }
  }

  /// Returns a valid, non-expired access token. Proactively refreshes if expired.
  Future<String?> getValidAccessToken({String? customBaseUrl}) async {
    var token = _cachedAccessToken;
    if (token == null) {
      token = await _nativeSecurity.getSecureString(_keyAccessToken);
      _cachedAccessToken = token;
    }

    if (token == null || token.isEmpty) {
      return null;
    }

    if (isTokenExpired(token)) {
      final refreshed = await refreshToken(customBaseUrl: customBaseUrl);
      if (refreshed) {
        return _cachedAccessToken;
      } else {
        return null;
      }
    }

    return token;
  }

  /// Exchanges the stored refresh token for a fresh access token.
  Future<bool> refreshToken({String? customBaseUrl}) async {
    var refreshToken = _cachedRefreshToken;
    if (refreshToken == null) {
      refreshToken = await _nativeSecurity.getSecureString(_keyRefreshToken);
      _cachedRefreshToken = refreshToken;
    }

    if (refreshToken == null || refreshToken.isEmpty) {
      await clearSession();
      return false;
    }

    final client = HttpClient();
    final url = Uri.parse('${customBaseUrl ?? _defaultBaseUrl}/api/v1/refresh-token');

    try {
      final request = await client.postUrl(url);
      request.headers.set(HttpHeaders.contentTypeHeader, 'application/json');
      request.headers.set('Cookie', 'refreshToken=$refreshToken');
      request.write(jsonEncode({'refreshToken': refreshToken}));

      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      final parsed = jsonDecode(body) as Map<String, dynamic>;

      if (response.statusCode == 200) {
        final newAccessToken = parsed['accessToken'] as String?;
        if (newAccessToken != null && newAccessToken.isNotEmpty) {
          _cachedAccessToken = newAccessToken;
          await _nativeSecurity.storeSecureString(_keyAccessToken, newAccessToken);
          return true;
        }
      }

      // Refresh failed (revoked or expired): safely require login again
      await clearSession();
      return false;
    } catch (_) {
      await clearSession();
      return false;
    } finally {
      client.close();
    }
  }

  /// Restores session on app startup. Returns true if valid active session exists.
  Future<bool> restoreSession({String? customBaseUrl}) async {
    final token = await getValidAccessToken(customBaseUrl: customBaseUrl);
    if (token != null) {
      if (_cachedUser == null) {
        final rawUser = await _nativeSecurity.getSecureString(_keyUserData);
        if (rawUser != null && rawUser.isNotEmpty) {
          try {
            _cachedUser = jsonDecode(rawUser) as Map<String, dynamic>;
          } catch (_) {}
        }
      }
      sessionUserCodeNotifier.value = _cachedUser?['servicePpoId'] as String? ?? _cachedUser?['id'] as String?;
      return true;
    }
    sessionUserCodeNotifier.value = null;
    return false;
  }

  /// Retrieves the current authenticated user's profile info.
  Future<Map<String, dynamic>?> getCurrentUser() async {
    if (_cachedUser != null) return _cachedUser;
    final rawUser = await _nativeSecurity.getSecureString(_keyUserData);
    if (rawUser != null && rawUser.isNotEmpty) {
      try {
        _cachedUser = jsonDecode(rawUser) as Map<String, dynamic>;
        return _cachedUser;
      } catch (_) {}
    }
    return null;
  }

  /// Logs out the user, revoking the refresh token on the backend and clearing local storage.
  Future<void> logout({String? customBaseUrl}) async {
    final refreshToken = _cachedRefreshToken ?? await _nativeSecurity.getSecureString(_keyRefreshToken);
    if (refreshToken != null && refreshToken.isNotEmpty) {
      final client = HttpClient();
      try {
        final url = Uri.parse('${customBaseUrl ?? _defaultBaseUrl}/api/v1/logout');
        final request = await client.postUrl(url);
        request.headers.set('Cookie', 'refreshToken=$refreshToken');
        request.write(jsonEncode({'refreshToken': refreshToken}));
        await request.close();
      } catch (_) {
        // Best effort backend notification
      } finally {
        client.close();
      }
    }

    await clearSession();
  }

  /// Fetches approved groups for the authenticated user from `GET /groups`.
  /// Backend strictly filters: only groups where the user is an approved member are returned.
  Future<List<Map<String, dynamic>>> fetchApprovedGroups({String? customBaseUrl}) async {
    final token = await getValidAccessToken(customBaseUrl: customBaseUrl);
    if (token == null) {
      throw Exception('Unauthenticated: cannot fetch groups');
    }

    final client = HttpClient();
    final url = Uri.parse('${customBaseUrl ?? _defaultBaseUrl}/groups');

    try {
      final request = await client.getUrl(url);
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');

      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      final parsed = jsonDecode(body) as Map<String, dynamic>;

      if (response.statusCode == 200) {
        final groups = parsed['groups'] as List<dynamic>? ?? [];
        return groups.map((g) => Map<String, dynamic>.from(g as Map)).toList();
      } else {
        throw Exception('Failed to fetch groups: ${parsed['error'] ?? response.statusCode}');
      }
    } finally {
      client.close();
    }
  }

  /// Proactively verifies whether a JWT access token is expired using payload `exp`.
  static bool isTokenExpired(String token) {
    try {
      final parts = token.split('.');
      if (parts.length != 3) return true;
      final normalized = base64Url.normalize(parts[1]);
      final payloadString = utf8.decode(base64Url.decode(normalized));
      final payload = jsonDecode(payloadString) as Map<String, dynamic>;
      final exp = payload['exp'] as num?;
      if (exp == null) return false;
      final expDate = DateTime.fromMillisecondsSinceEpoch(exp.toInt() * 1000);
      // Buffer by 30 seconds for clock variance
      return DateTime.now().isAfter(expDate.subtract(const Duration(seconds: 30)));
    } catch (_) {
      return true;
    }
  }

  Future<void> _saveSession({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> userData,
  }) async {
    _cachedAccessToken = accessToken;
    _cachedRefreshToken = refreshToken;
    _cachedUser = userData;
    sessionUserCodeNotifier.value = userData['servicePpoId'] as String? ?? userData['id'] as String?;

    await _nativeSecurity.storeSecureString(_keyAccessToken, accessToken);
    if (refreshToken != null) {
      await _nativeSecurity.storeSecureString(_keyRefreshToken, refreshToken);
    }
    await _nativeSecurity.storeSecureString(_keyUserData, jsonEncode(userData));
  }

  /// Clears stored credentials and memory caches.
  Future<void> clearSession() async {
    _cachedAccessToken = null;
    _cachedRefreshToken = null;
    _cachedUser = null;
    sessionUserCodeNotifier.value = null;

    await _nativeSecurity.deleteSecureString(_keyAccessToken);
    await _nativeSecurity.deleteSecureString(_keyRefreshToken);
    await _nativeSecurity.deleteSecureString(_keyUserData);
  }
}
