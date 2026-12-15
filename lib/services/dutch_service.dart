import 'package:nanoid/nanoid.dart';

import 'api_client.dart';

class DutchService {
  final ApiClient _api = ApiClient();

  DutchService();

  Map<String, String> _page(int limit, String? lastId) => {
    'limit': limit.toString(),
    if (lastId != null && lastId.isNotEmpty) 'lastId': lastId,
  };

  Future<List<Map<String, dynamic>>> _list(
    String path, {
    Map<String, String>? query,
  }) async {
    final result = await _api.request('GET', path, query: query);
    final rawList = result == null
        ? const []
        : result is List
        ? result
        : (result['documents'] as List);
    return rawList.map((d) => Map<String, dynamic>.from(d)).toList();
  }

  List<Map<String, dynamic>> _sortByDateDesc(
    List<Map<String, dynamic>> docs, {
    bool preferDateTime = true,
  }) {
    docs.sort((a, b) {
      final dateA =
          (preferDateTime ? DateTime.tryParse(a['dateTime'] ?? '') : null) ??
          DateTime.tryParse(a['\$createdAt'] ?? a['createdAt'] ?? '') ??
          DateTime(1970);
      final dateB =
          (preferDateTime ? DateTime.tryParse(b['dateTime'] ?? '') : null) ??
          DateTime.tryParse(b['\$createdAt'] ?? b['createdAt'] ?? '') ??
          DateTime(1970);
      return dateB.compareTo(dateA);
    });
    return docs;
  }

  // --- GROUPS ---

  Future<Map<String, dynamic>?> createGroup({
    required String name,
    required String type,
    required List<String> members,
    required String createdBy,
    required String currency,
    required String icon,
  }) async {
    final result = await _api.request(
      'POST',
      '/dutch/groups',
      body: {
        'name': name,
        'type': type,
        'members': members,
        'createdBy': createdBy,
        'currency': currency == '₹' ? 'INR' : currency,
        'icon': icon,
        'inviteCode': customAlphabet('1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ', 6),
      },
    );
    return result is Map ? Map<String, dynamic>.from(result) : null;
  }

  Future<Map<String, dynamic>?> getGroupById(String groupId) async {
    try {
      final result = await _api.request('GET', '/dutch/groups/$groupId');
      return result is Map ? Map<String, dynamic>.from(result) : null;
    } catch (e) {
      return null;
    }
  }

  Future<List<Map<String, dynamic>>> getMyGroups({
    int limit = 100,
    String? lastId,
  }) async {
    final docs = await _list('/dutch/groups', query: _page(limit, lastId));
    return _sortByDateDesc(docs, preferDateTime: false);
  }

  // --- EXPENSES ---

  Future<Map<String, dynamic>?> addExpense({
    required String groupId,
    required String description,
    required double amount,
    required String category,
    required String paidBy,
    required String splitType,
    required String splitData,
    required List<String> groupMembers,
  }) async {
    try {
      final result = await _api.request(
        'POST',
        '/dutch/groups/$groupId/expenses',
        body: {
          'payerId': paidBy,
          'description': description,
          'amount': amount,
          'category': category,
          'splitType': splitType,
          'splitData': splitData,
          'status': 'pending',
        },
      );
      return result is Map ? Map<String, dynamic>.from(result) : null;
    } catch (e) {
      return null;
    }
  }

  Future<List<Map<String, dynamic>>> getGroupExpenses(
    String groupId, {
    int limit = 100,
    String? lastId,
  }) async {
    final docs = await _list(
      '/dutch/groups/$groupId/expenses',
      query: _page(limit, lastId),
    );
    return _sortByDateDesc(docs);
  }

  Future<List<Map<String, dynamic>>> getAllExpenses({
    int limit = 25,
    String? lastId,
  }) async {
    final docs = await _list('/dutch/expenses', query: _page(limit, lastId));
    return _sortByDateDesc(docs);
  }

  Future<List<Map<String, dynamic>>> getAllSettlements({
    int limit = 25,
    String? lastId,
  }) async {
    final docs = await _list('/dutch/settlements', query: _page(limit, lastId));
    return _sortByDateDesc(docs);
  }

  // --- SETTLEMENTS ---

  Future<bool> settleDebt({
    required String groupId,
    required String payerId,
    required String receiverId,
    required double amount,
    required List<String> groupMembers,
    String? expenseId,
  }) async {
    try {
      await _api.request(
        'POST',
        '/dutch/groups/$groupId/settlements',
        body: {
          'payerId': payerId,
          'receiverId': receiverId,
          'amount': amount,
          'status': 'pending',
          'expenseId': ?expenseId,
        },
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<List<Map<String, dynamic>>> getGroupSettlements(
    String groupId, {
    int limit = 100,
    String? lastId,
  }) async {
    final docs = await _list(
      '/dutch/groups/$groupId/settlements',
      query: _page(limit, lastId),
    );
    return _sortByDateDesc(docs);
  }

  // --- STATUS UPDATES ---

  Future<bool> updateExpenseStatus(String expenseId, String status) async {
    try {
      await _api.request(
        'PATCH',
        '/dutch/expenses/$expenseId/status',
        body: {'status': status},
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<bool> updateSettlementStatus(
    String settlementId,
    String status,
  ) async {
    try {
      await _api.request(
        'PATCH',
        '/dutch/settlements/$settlementId/status',
        body: {'status': status},
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<void> deleteAllDutchData({
    DateTime? startDate,
    DateTime? endDate,
  }) async {
    final query = <String, String>{
      if (startDate != null) 'startDate': startDate.toUtc().toIso8601String(),
      if (endDate != null) 'endDate': endDate.toUtc().toIso8601String(),
    };
    await _api.request('DELETE', '/dutch', query: query.isEmpty ? null : query);
  }
}
