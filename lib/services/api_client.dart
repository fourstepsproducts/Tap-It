import 'dart:async';
import 'dart:convert';
import 'package:crypto/crypto.dart';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

class ApiException implements Exception {
  final int code;
  final String message;
  ApiException(this.code, this.message);
  @override
  String toString() => message;
}

class ApiClient {
  static int generation = 0;
  static String? userId;
  static String? _boundToken;
  static Future<void> Function()? onUnauthorized;
  final int session = generation;

  void checkSession() {
    if (session != generation) throw StateError('Account session changed');
  }

  static String boxName(String collection, String owner) {
    final digest = sha256.convert(utf8.encode(jsonEncode([baseUrl, owner])));
    return '${collection}_$digest';
  }

  static const _configuredUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://api-tapit.aitra.org/api',
  );
  static String get _tokenKey => 'tap_it_api_session:$baseUrl';

  static String get baseUrl {
    if (_configuredUrl.isNotEmpty) {
      return _configuredUrl.replaceFirst(RegExp(r'/$'), '');
    }
    final host = !kIsWeb && defaultTargetPlatform == TargetPlatform.android
        ? '10.0.2.2'
        : 'localhost';
    return 'http://$host:5010/api';
  }

  Future<void> setToken(String? token) async {
    final prefs = await SharedPreferences.getInstance();
    checkSession();
    if (token == null) {
      await prefs.remove(_tokenKey);
    } else {
      await prefs.setString(_tokenKey, token);
    }
  }

  Future<void> clearCredentials() async {
    final prefs = await SharedPreferences.getInstance();
    checkSession();
    final stored = prefs.getString(_tokenKey);
    final previousToken = _boundToken ?? stored;
    _boundToken = null;
    if (stored == previousToken) {
      await Future.wait([prefs.remove(_tokenKey), prefs.remove('$_tokenKey:verified')]);
    }
    if (previousToken != null) {
      // Local logout completes offline. This request always uses the departing token.
      unawaited(_revoke(previousToken));
    }
  }

  static Future<void> _revoke(String token) async {
    try {
      await http
          .post(
            Uri.parse('$baseUrl/auth/logout'),
            headers: {'Authorization': 'Bearer $token'},
          )
          .timeout(const Duration(seconds: 10));
    } on Exception {
      // The backend will still enforce the JWT expiry when offline.
    }
  }

  Future<void> rememberVerifiedOwner(String owner) async {
    final prefs = await SharedPreferences.getInstance();
    checkSession();
    final token = prefs.getString(_tokenKey);
    if (token == null || token != _boundToken) {
      throw StateError('Verified credential changed');
    }
    await prefs.setString(
      '$_tokenKey:verified',
      jsonEncode([owner, sha256.convert(utf8.encode(token)).toString()]),
    );
  }

  Future<DateTime?> tokenExpiry() async {
    final prefs = await SharedPreferences.getInstance();
    checkSession();
    try {
      final token = prefs.getString(_tokenKey)!;
      final payload = base64Url.decode(
        base64Url.normalize(token.split('.')[1]),
      );
      final seconds = jsonDecode(utf8.decode(payload))['exp'] as int;
      return DateTime.fromMillisecondsSinceEpoch(seconds * 1000);
    } catch (_) {
      return null;
    }
  }

  Future<String?> offlineOwner() async {
    final prefs = await SharedPreferences.getInstance();
    checkSession();
    final token = prefs.getString(_tokenKey);
    final record = prefs.getString('$_tokenKey:verified');
    if (token == null || record == null) return null;
    try {
      final saved = jsonDecode(record);
      final claims = jsonDecode(
        utf8.decode(base64Url.decode(base64Url.normalize(token.split('.')[1]))),
      );
      if (saved[1] == sha256.convert(utf8.encode(token)).toString() &&
          saved[0] == claims['id'] &&
          claims['exp'] * 1000 > DateTime.now().millisecondsSinceEpoch) {
        _boundToken = token;
        return saved[0] as String;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  Future<dynamic> request(
    String method,
    String path, {
    Map<String, dynamic>? body,
    Map<String, String>? query,
  }) async {
    final uri = Uri.parse('$baseUrl$path').replace(queryParameters: query);
    final request = http.Request(method, uri);
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }
    return _send(request);
  }

  Future<dynamic> upload(
    String path,
    String field,
    Uint8List bytes,
    String filename,
  ) {
    final extension = filename.split('.').last.toLowerCase();
    final type = extension == 'png' || extension == 'webp' ? extension : 'jpeg';
    final request = http.MultipartRequest('POST', Uri.parse('$baseUrl$path'))
      ..files.add(
        http.MultipartFile.fromBytes(
          field,
          bytes,
          filename: filename,
          contentType: http.MediaType('image', type),
        ),
      );
    return _send(request);
  }

  Future<dynamic> _send(http.BaseRequest request) async {
    final prefs = await SharedPreferences.getInstance();
    checkSession();
    final token = prefs.getString(_tokenKey);
    if (userId != null && token != _boundToken) {
      await onUnauthorized?.call();
      throw ApiException(401, 'Session credential changed.');
    }
    if (token != null) request.headers['Authorization'] = 'Bearer $token';
    final response = await request
        .send()
        .then(http.Response.fromStream)
        .timeout(const Duration(seconds: 30));
    checkSession();
    if (response.statusCode == 401 && token != null && userId != null) {
      await onUnauthorized?.call();
      throw ApiException(401, 'Session expired.');
    }
    dynamic data;
    try {
      if (response.bodyBytes.isNotEmpty) {
        data = jsonDecode(utf8.decode(response.bodyBytes));
      }
    } on FormatException {
      throw ApiException(
        response.statusCode,
        'Unexpected response from the Tap-It server.',
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw ApiException(
        response.statusCode,
        data is Map && data['message'] is String
            ? data['message']
            : 'Request failed.',
      );
    }
    if (request.method == 'GET' && request.url == Uri.parse('$baseUrl/auth/me')) {
      _boundToken = token;
    }
    return data;
  }
}
