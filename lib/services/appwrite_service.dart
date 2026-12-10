import 'dart:convert';

import 'package:image_picker/image_picker.dart';

import 'api_client.dart';

class AppwriteService {
  static final AppwriteService _instance = AppwriteService._internal();
  factory AppwriteService() => _instance;
  AppwriteService._internal();

  final _api = ApiClient();

  Future<List<Map<String, dynamic>>> _list(
    String path, {
    Map<String, String>? query,
    Map<String, dynamic>? body,
  }) async {
    final result = await _api.request(
      body == null ? 'GET' : 'POST',
      path,
      query: query,
      body: body,
    );
    return List<Map<String, dynamic>>.from(
      result is List ? result : result['documents'],
    );
  }

  Map<String, String> _page(int limit, String? lastId) => {
    'limit': limit.toString(),
    if (lastId != null && lastId.isNotEmpty) 'lastId': lastId,
  };

  Future<Map<String, dynamic>> _authenticate(
    String path,
    Map<String, dynamic> body,
  ) async {
    final result = await _api.request('POST', path, body: body);
    await _api.setToken(result['token'] as String);
    return {'success': true, 'message': result['message']};
  }

  dynamic _preference(dynamic value, dynamic fallback) {
    if (value is! String) return value ?? fallback;
    try {
      return jsonDecode(value);
    } on FormatException {
      return fallback;
    }
  }

  Future<bool> isLoggedIn({bool forceCheck = false}) async {
    try {
      await _api.request('GET', '/auth/me');
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<Map<String, dynamic>> signUp({
    required String name,
    required String email,
    required String password,
    required String phone,
  }) async {
    try {
      try {
        return await _authenticate('/auth/register', {
          'name': name,
          'email': email,
          'password': password,
          'phone': phone,
        });
      } on ApiException catch (e) {
        if (e.code == 409) return login(email: email, password: password);
        rethrow;
      }
    } catch (e) {
      return {'success': false, 'message': e.toString()};
    }
  }

  Future<bool> checkEmailExists(String email) async {
    try {
      final result = await _api.request(
        'POST',
        '/auth/check-email',
        body: {'email': email},
      );
      return result['exists'] == true;
    } catch (e) {
      return false;
    }
  }

  Future<Map<String, dynamic>> login({
    required String email,
    required String password,
  }) async {
    try {
      return await _authenticate('/auth/login', {
        'email': email,
        'password': password,
      });
    } catch (e) {
      return {'success': false, 'message': e.toString()};
    }
  }

  Future<void> logout() async {
    try {
      try {
        await _api.request('POST', '/auth/logout');
      } finally {
        await _api.setToken(null);
      }
    } catch (e) {
      return;
    }
  }

  Future<Map<String, dynamic>?> getCurrentUser() async {
    try {
      final result = await _api.request('GET', '/auth/me');
      final user = result['user'];
      final profile = result['profile'] ?? {};
      return {
        'userId': user['id'],
        'name': profile['name'] ?? user['name'],
        'email': user['email'],
        'phone': profile['phone'] ?? user['phone'] ?? '',
        'photoUrl': profile['photoUrl'] ?? user['photoUrl'] ?? '',
        'joinDate': user['registration'] ?? user['createdAt'],
        'banks': profile['banks'] ?? [],
        'primaryPaymentMethods': _preference(
          profile['primaryPaymentMethods'],
          {},
        ),
        'customPaymentMethods': _preference(
          profile['customPaymentMethods'],
          [],
        ),
      };
    } catch (e) {
      return null;
    }
  }

  Future<bool> updateUserProfile({
    required String userId,
    required String name,
    required String phone,
    String? photoUrl,
  }) async {
    try {
      await _api.request(
        'PUT',
        '/profiles/me',
        body: {
          'name': name,
          'phone': phone,
          if (photoUrl != null) 'photoUrl': photoUrl,
        },
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<String?> uploadProfilePhoto(String userId, String filePath) async {
    try {
      final file = XFile(filePath);
      final result = await _api.upload(
        '/upload/profile',
        'image',
        await file.readAsBytes(),
        file.name,
      );
      return result['data']['photoUrl'] as String?;
    } catch (e) {
      return null;
    }
  }

  Future<bool> updateUserPreferences({
    required String userId,
    required List<String> banks,
    required Map<String, String> primaryPaymentMethods,
    List<String>? customPaymentMethods,
  }) async {
    try {
      await _api.request(
        'PUT',
        '/profiles/me',
        body: {
          'banks': banks,
          'primaryPaymentMethods': primaryPaymentMethods,
          if (customPaymentMethods != null)
            'customPaymentMethods': customPaymentMethods,
        },
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<List<Map<String, dynamic>>> getTransactions({
    int limit = 25,
    String? lastId,
  }) async {
    try {
      return await _list('/transactions', query: _page(limit, lastId));
    } catch (e) {
      return [];
    }
  }

  Future<Map<String, dynamic>?> createTransaction(
    Map<String, dynamic> data,
  ) async {
    try {
      return await _api.request(
        'POST',
        '/transactions',
        body: {...data, 'title': data['title'] ?? data['description']},
      );
    } catch (e) {
      return null;
    }
  }

  Future<Map<String, dynamic>?> createLedgerTransaction(
    Map<String, dynamic> transactionData,
  ) async {
    final data = Map<String, dynamic>.from(transactionData);
    for (final party in ['sender', 'receiver']) {
      final phone = data['${party}Phone'] as String? ?? '';
      if ((data['${party}Id'] ?? '') == '' &&
          phone.isNotEmpty &&
          !phone.startsWith('local:')) {
        data['${party}Id'] = (await getUserByPhone(phone))?['userId'] ?? '';
      }
    }
    final sender = data['senderId'] ?? '';
    final receiver = data['receiverId'] ?? '';
    if (sender != '' && receiver != '' && sender != receiver) {
      data['status'] = 'pending';
    } else if (data['status'] == 'pending' &&
        (sender == '' || receiver == '')) {
      throw StateError('Cannot request money: participant not registered');
    }
    data['status'] ??= 'confirmed';
    return await _api.request('POST', '/ledger', body: data);
  }

  Future<bool> updateLedgerTransactionStatus(String id, String status) async {
    try {
      await _api.request(
        'PATCH',
        '/ledger/$id/status',
        body: {'status': status},
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<List<Map<String, dynamic>>> getProfilesByIds(
    List<String> userIds,
  ) async {
    try {
      return await _list('/profiles/batch', body: {'userIds': userIds});
    } catch (e) {
      return [];
    }
  }

  Future<Map<String, dynamic>?> getUserByPhone(String phone) async {
    try {
      return await _api.request(
        'GET',
        '/profiles/phone',
        query: {'phone': phone},
      );
    } catch (e) {
      return null;
    }
  }

  Future<bool> deleteTransaction(String transactionId) async {
    try {
      await _api.request('DELETE', '/transactions/$transactionId');
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<bool> joinGroup(String inviteCode, String userId) async {
    try {
      await _api.request(
        'POST',
        '/dutch/groups/join',
        body: {'inviteCode': inviteCode},
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<bool> updateGroup({
    required String groupId,
    required String name,
    required String type,
  }) async {
    try {
      await _api.request(
        'PUT',
        '/dutch/groups/$groupId',
        body: {'name': name, 'type': type},
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<bool> deleteGroup(String groupId) async {
    try {
      await _api.request('DELETE', '/dutch/groups/$groupId');
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<List<Map<String, dynamic>>> getCategories() async {
    try {
      return await _list('/categories');
    } catch (e) {
      return [];
    }
  }

  Future<Map<String, dynamic>?> createCategory(
    Map<String, dynamic> data,
  ) async {
    try {
      return await _api.request('POST', '/categories', body: data);
    } catch (e) {
      return null;
    }
  }

  Future<bool> updateCategory(
    String categoryId,
    Map<String, dynamic> data,
  ) async {
    try {
      await _api.request('PUT', '/categories/$categoryId', body: data);
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<bool> deleteCategory(String categoryId) async {
    try {
      await _api.request('DELETE', '/categories/$categoryId');
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<List<Map<String, dynamic>>> getQuickItems() async {
    try {
      return await _list('/items', query: {'quick': 'true'});
    } catch (e) {
      return [];
    }
  }

  Future<List<Map<String, dynamic>>> getItems(String categoryId) async {
    try {
      return await _list('/items', query: {'categoryId': categoryId});
    } catch (e) {
      return [];
    }
  }

  Future<Map<String, dynamic>?> createItem(Map<String, dynamic> data) async {
    return await _api.request('POST', '/items', body: data);
  }

  Future<String?> updateItem(String itemId, Map<String, dynamic> data) async {
    try {
      await _api.request('PUT', '/items/$itemId', body: data);
      return null;
    } catch (e) {
      return e.toString();
    }
  }

  Future<bool> deleteItem(String itemId) async {
    try {
      await _api.request('DELETE', '/items/$itemId');
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<List<Map<String, dynamic>>> searchContacts(String query) async {
    try {
      return await _list('/profiles/search', query: {'q': query});
    } catch (e) {
      return [];
    }
  }

  Future<List<Map<String, dynamic>>?> getLedgerTransactions({
    String? lastId,
    int limit = 25,
  }) async {
    try {
      return await _list('/ledger', query: _page(limit, lastId));
    } catch (e) {
      return null;
    }
  }

  Future<bool> deleteLedgerTransaction(String id) async {
    try {
      await _api.request('DELETE', '/ledger/$id');
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<bool> updateLedgerPerson({
    required String oldName,
    required String oldPhone,
    required String newName,
    required String newPhone,
  }) async {
    try {
      await _api.request(
        'PUT',
        '/ledger/person',
        body: {
          'oldName': oldName,
          'oldPhone': oldPhone,
          'newName': newName,
          'newPhone': newPhone,
        },
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<bool> deleteLedgerPerson({
    required String name,
    required String phone,
  }) async {
    try {
      await _api.request(
        'DELETE',
        '/ledger/person/${Uri.encodeComponent(name)}',
        query: {'phone': phone},
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<void> sendNotification({
    required String userId,
    required String title,
    required String message,
    required String type, // 'nudge', 'reminder', etc.
    String? scheduledDate,
  }) async {
    // Forward to unified createNotification method
    await createNotification(
      receiverId: userId,
      title: title,
      message: message,
      type: type,
      scheduledDate: scheduledDate,
    );
  }

  Future<List<Map<String, dynamic>>> getInvestments({
    int limit = 100,
    String? lastId,
  }) async {
    try {
      return await _list('/investments', query: _page(limit, lastId));
    } catch (e) {
      return [];
    }
  }

  Future<Map<String, dynamic>?> createInvestment(
    Map<String, dynamic> data,
  ) async {
    try {
      return await _api.request('POST', '/investments', body: {...data,'investedAmount':data['investedAmount'] ?? 0,'currentAmount':data['currentAmount'] ?? 0});
    } catch (e) {
      return null;
    }
  }

  Future<bool> updateInvestment(String id, Map<String, dynamic> data) async {
    try {
      await _api.request(
        'PUT',
        '/investments/$id',
        body: {
          ...data,
          'lastUpdated':
              data['lastUpdated'] ?? DateTime.now().toIso8601String(),
        },
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<bool> deleteInvestment(String id) async {
    try {
      await _api.request('DELETE', '/investments/$id');
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<List<Map<String, dynamic>>> getInvestmentTransactions({
    int limit = 25,
    String? lastId,
  }) async {
    try {
      return await _list(
        '/investments/transactions',
        query: _page(limit, lastId),
      );
    } catch (e) {
      return [];
    }
  }

  Future<Map<String, dynamic>?> createInvestmentTransaction(
    Map<String, dynamic> data,
  ) async {
    try {
      return await _api.request(
        'POST',
        '/investments/transactions',
        body: data,
      );
    } catch (e) {
      return null;
    }
  }

  Future<List<Map<String, dynamic>>> getNotifications(
    String userId, {
    int limit = 20,
  }) async {
    try {
      final rows = await _list(
        '/notifications',
        query: {'limit': limit.toString()},
      );
      return rows
          .where(
            (row) =>
                DateTime.tryParse(
                  row['scheduledDate']?.toString() ?? '',
                )?.isAfter(DateTime.now()) !=
                true,
          )
          .map((row) => {...row, 'receiverId': row['userId']})
          .toList();
    } catch (e) {
      return [];
    }
  }

  Future<bool> createNotification({
    required String receiverId,
    required String title,
    required String message,
    required String type,
    String? settlementId,
    String? scheduledDate,
  }) async {
    try {
      await _api.request(
        'POST',
        '/notifications',
        body: {
          'userId': receiverId,
          'title': title,
          'message': message,
          'type': type,
          'settlementId': settlementId,
          'scheduledDate': scheduledDate,
        },
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<void> deleteAllTransactions({
    DateTime? startDate,
    DateTime? endDate,
  }) async {
    await _api.request(
      'DELETE',
      '/transactions',
      query: {
        if (startDate != null) 'startDate': startDate.toUtc().toIso8601String(),
        if (endDate != null) 'endDate': endDate.toUtc().toIso8601String(),
      },
    );
  }

  Future<void> deleteAllLedgerTransactions({
    DateTime? startDate,
    DateTime? endDate,
  }) async {
    await _api.request(
      'DELETE',
      '/ledger',
      query: {
        if (startDate != null) 'startDate': startDate.toUtc().toIso8601String(),
        if (endDate != null) 'endDate': endDate.toUtc().toIso8601String(),
      },
    );
  }

  Future<void> deleteAllInvestments({
    DateTime? startDate,
    DateTime? endDate,
  }) async {
    await _api.request(
      'DELETE',
      '/investments',
      query: {
        if (startDate != null) 'startDate': startDate.toUtc().toIso8601String(),
        if (endDate != null) 'endDate': endDate.toUtc().toIso8601String(),
      },
    );
  }
}
