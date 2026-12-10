import 'dart:convert';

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
    if (token == null) {
      await prefs.remove(_tokenKey);
    } else {
      await prefs.setString(_tokenKey, token);
    }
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
    final token = prefs.getString(_tokenKey);
    if (token != null) request.headers['Authorization'] = 'Bearer $token';
    final response = await request
        .send()
        .then(http.Response.fromStream)
        .timeout(const Duration(seconds: 30));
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
    return data;
  }
}
