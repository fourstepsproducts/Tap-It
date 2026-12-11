import 'package:flutter/foundation.dart';
import '../services/api_client.dart';

abstract class AccountNotifier extends ChangeNotifier {
  final session = ApiClient();
  bool _disposed = false;

  @override
  void notifyListeners() {
    if (!_disposed && session.session == ApiClient.generation) {
      super.notifyListeners();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
