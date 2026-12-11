import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:nanoid/nanoid.dart';

/// Generates a stable, unique 20-character hexadecimal client ID
/// matching the backend Appwrite-compatible ID format.
String generateClientId() => customAlphabet('0123456789abcdef', 20);

/// Generates a deterministic 20-character hexadecimal ID scoped to [parts].
String deterministicScopedId(List<String> parts) {
  final digest = sha256.convert(utf8.encode(jsonEncode(parts))).toString();
  return digest.substring(0, 20);
}
