import 'account_notifier.dart';
import '../services/api_client.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/transaction.dart';
import '../models/category.dart';
import '../models/item.dart';
import '../services/appwrite_service.dart';
import '../services/sound_service.dart';
import '../services/widget_service.dart';
import '../utils/id_generator.dart';

class TransactionProvider extends AccountNotifier {
  final String _owner = ApiClient.userId!;

  bool _ownsTransaction(Transaction tx) {
    return tx.userId == _owner;
  }

  Transaction _requireOwnedTransaction(Transaction tx) {
    if (!_ownsTransaction(tx)) {
      throw StateError('Transaction ownership mismatch');
    }
    return tx;
  }

  final AppwriteService _appwriteService = AppwriteService();

  List<Transaction> _transactions = [];
  List<Category> _categories = [];
  List<Item> _items = []; // Items for selected category
  List<Item> _quickItems = []; // Frequent items

  bool _isLoading = false;
  bool _hasMore = true;
  String? _lastId;

  List<Transaction> get transactions => _transactions;
  bool get hasMore => _hasMore;
  String? get lastId => _lastId;
  List<Category> get categories => _categories;
  List<Item> get items =>
      _quickItems; // Return quickItems which has all items with frequency
  List<Item> get quickItems => _quickItems;
  List<Item> get categoryItems => _items; // Exposed for Category Detail View
  bool get isLoading => _isLoading;

  late Box<Transaction> _transactionBox;
  late Box<String> _pendingBox;
  late Box<Category> _categoryBox;
  late Box<Item> _itemBox; // For quick items specifically or all items?
  // Storing 'quick items' in a separate box might be cleaner, e.g., 'items_box'.

  bool _isHiveInitialized = false;
  Future<void>? _syncInFlight;

  bool _isPendingId(String id) =>
      _pendingBox.containsKey(id) || id.startsWith('temp_');

  bool isPendingTransaction(String id) =>
      _isHiveInitialized && _isPendingId(id);

  Set<String> get pendingTransactionIds => _isHiveInitialized
      ? {
          ..._pendingBox.keys.cast<String>(),
          ..._transactionBox.values
              .where((t) => t.id.startsWith('temp_'))
              .map((t) => t.id),
        }
      : const {};

  String? pendingSubTab;

  double get totalBalance {
    double total = 0;
    for (var transaction in _transactions) {
      if (transaction.isExpense) {
        total -= transaction.amount;
      } else {
        total += transaction.amount;
      }
    }
    return total;
  }

  // --- Widget Sync ---
  Future<void> syncWidget({String? currency}) async {
    try {
      String symbol = currency ?? 'â‚¹';
      if (currency == null) {
        final prefs = await SharedPreferences.getInstance();
        symbol = prefs.getString('currency_symbol') ?? 'â‚¹';
      }
      session.checkSession();
      await WidgetService.updateWidgetData(
        balance: totalBalance,
        income: totalIncome,
        expenses: totalExpenses,
        currency: symbol,
        quickItems: _quickItems,
      );
    } catch (e) {
      // Widget sync is non-critical, never block app functionality
    }
  }

  double get totalIncome {
    return _transactions
        .where((t) => !t.isExpense)
        .fold(0.0, (sum, t) => sum + t.amount);
  }

  double get totalExpenses {
    return _transactions
        .where((t) => t.isExpense)
        .fold(0.0, (sum, t) => sum + t.amount);
  }

  Future<void> _initHive() async {
    if (_isHiveInitialized) return;
    _transactionBox = await Hive.openBox<Transaction>(
      ApiClient.boxName('transactions', _owner),
    );
    _pendingBox = await Hive.openBox<String>(
      ApiClient.boxName('pending_transactions', _owner),
    );
    _categoryBox = await Hive.openBox<Category>(
      ApiClient.boxName('categories', _owner),
    );
    _itemBox = await Hive.openBox<Item>(ApiClient.boxName('items', _owner));
    _isHiveInitialized = true;
  }

  void _reconcileTransactionInMemory(String localId, Transaction realTx) {
    final localIndex = _transactions.indexWhere((t) => t.id == localId);
    final realIndex = _transactions.indexWhere((t) => t.id == realTx.id);

    if (localIndex != -1) {
      if (realIndex != -1 && realIndex != localIndex) {
        _transactions[realIndex] = realTx;
        _transactions.removeAt(localIndex);
      } else {
        _transactions[localIndex] = realTx;
      }
    } else if (realIndex != -1) {
      _transactions[realIndex] = realTx;
    } else {
      _transactions.add(realTx);
    }
    _transactions.sort((a, b) => b.dateTime.compareTo(a.dateTime));
  }

  /// Attempts to synchronize all locally pending transactions to the server.
  Future<void> syncPendingTransactions() {
    if (_syncInFlight != null) return _syncInFlight!;
    late final Future<void> future;
    future = _performSyncPendingTransactions().whenComplete(() {
      if (identical(_syncInFlight, future)) {
        _syncInFlight = null;
      }
    });
    _syncInFlight = future;
    return future;
  }

  Future<void> _performSyncPendingTransactions() async {
    await _initHive();
    session.checkSession();

    // Clean up orphaned pending markers whose transactions no longer exist locally
    final orphanKeys = _pendingBox.keys
        .where((key) => !_transactionBox.containsKey(key))
        .toList();
    if (orphanKeys.isNotEmpty) {
      await _pendingBox.deleteAll(orphanKeys);
    }

    final pending =
        _transactionBox.values
            .where((tx) => _ownsTransaction(tx) && _isPendingId(tx.id))
            .toList()
          ..sort((a, b) => a.dateTime.compareTo(b.dateTime));

    if (pending.isEmpty) return;

    var anySynced = false;
    for (final pendingTx in pending) {
      session.checkSession();
      final result = await _appwriteService.createTransaction(
        pendingTx.toJson(),
      );
      session.checkSession();
      if (result != null) {
        final realTx = _requireOwnedTransaction(Transaction.fromJson(result));
        _reconcileTransactionInMemory(pendingTx.id, realTx);
        await _transactionBox.put(realTx.id, realTx);
        if (realTx.id != pendingTx.id) {
          await _transactionBox.delete(pendingTx.id);
        }
        await _pendingBox.delete(pendingTx.id);
        if (realTx.id != pendingTx.id) {
          await _pendingBox.delete(realTx.id);
        }
        anySynced = true;
      }
    }

    if (anySynced) {
      _loadQuickItems();
      await _loadCategories();
      syncWidget();
      notifyListeners();
    }
  }

  Future<void> fetchData() async {
    _isLoading = true;
    notifyListeners();

    try {
      await _initHive();

      // 1. Load from Cache immediately
      session.checkSession();

      _transactions = _transactionBox.values.where(_ownsTransaction).toList();
      _transactions.sort((a, b) => b.dateTime.compareTo(a.dateTime));

      _categories = _categoryBox.values.toList();
      _quickItems = _itemBox.values.where((i) => i.frequency != null).toList();
      _quickItems.sort((a, b) => a.order.compareTo(b.order));

      notifyListeners(); // Show cached data (potentially empty on fresh install)

      await syncPendingTransactions();
      session.checkSession();

      final transactionData = await _appwriteService.getAllTransactions();
      session.checkSession();

      final networkTransactions = transactionData
          .map((data) => Transaction.fromJson(data))
          .map(_requireOwnedTransaction)
          .toList();

      {
        final serverIds = networkTransactions.map((tx) => tx.id).toSet();
        for (final id in serverIds) {
          if (_pendingBox.containsKey(id)) {
            await _pendingBox.delete(id);
          }
        }

        // Merge: Keep network transactions, BUT also keep any local pending ones that aren't confirmed yet
        final pendingTransactions = _transactionBox.values
            .where(
              (tx) =>
                  _ownsTransaction(tx) &&
                  _isPendingId(tx.id) &&
                  !serverIds.contains(tx.id),
            )
            .toList();

        _transactions = [...networkTransactions, ...pendingTransactions];
        _transactions.sort((a, b) => b.dateTime.compareTo(a.dateTime));

        // Update Cache without removing pending transactions
        final removed = _transactionBox.keys
            .where(
              (key) =>
                  !serverIds.contains(key) && !_isPendingId(key.toString()),
            )
            .toList();
        session.checkSession();
        await _transactionBox.putAll({
          for (var t in networkTransactions) t.id: t,
        });
        session.checkSession();
        await _transactionBox.deleteAll(removed);
      }
      _hasMore = false;
      _lastId = networkTransactions.lastOrNull?.id;

      // Categories
      await _loadCategories();

      // Quick Items
      await _loadQuickItems();
      syncWidget();
    } catch (e) {
      // ignore: empty_catches
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<void> _loadCategories() async {
    try {
      final categoryData = await _appwriteService.getCategories();

      final networkCategories = categoryData
          .map((data) => Category.fromJson(data))
          .toList();

      _categories = networkCategories;
      // Update Cache
      session.checkSession();
      await _categoryBox.clear();
      if (_categories.isNotEmpty) {
        session.checkSession();
        await _categoryBox.putAll({for (var c in _categories) c.id: c});
      }
    } catch (e) {
      /* ignored */
    }
  }

  Future<void> _loadQuickItems() async {
    try {
      final quickItemData = await _appwriteService.getQuickItems();

      final networkItems = quickItemData.map((data) {
        final item = Item.fromJson(data);
        // Preserve local order preference if exists
        final cachedItem = _itemBox.get(item.id);
        int localOrder = (cachedItem != null && cachedItem.order != 9999)
            ? cachedItem.order
            : 9999;

        // Create new item with preserved local order
        return Item(
          id: item.id,
          userId: item.userId,
          title: item.title,
          amount: item.amount,
          isExpense: item.isExpense,
          categoryId: item.categoryId,
          usageCount: item.usageCount,
          frequency: item.frequency,
          icon: item.icon,
          dueDay: item.dueDay,
          isVariable: item.isVariable,
          entryMode: item.entryMode,
          order: localOrder,
        );
      }).toList();

      _quickItems = networkItems;
      _quickItems.sort((a, b) => a.order.compareTo(b.order));

      // Update Cache
      session.checkSession();
      await _itemBox.clear();
      if (_quickItems.isNotEmpty) {
        session.checkSession();
        await _itemBox.putAll({for (var i in _quickItems) i.id: i});
      }
      syncWidget();
    } catch (e) {
      // ignore: empty_catches
    }
  }

  Future<void> updateItemsOrder(List<Item> reorderedSubset) async {
    // 1. Get current 'order' values of these items (sorted) to know which 'slots' are available
    final currentOrders = reorderedSubset.map((item) {
      final existing = _quickItems.firstWhere(
        (q) => q.id == item.id,
        orElse: () => item,
      );
      return existing.order;
    }).toList()..sort();

    // If all orders are default 9999, we need to generate new distinct orders.
    // Use current index in global list as fallback?
    if (currentOrders.every((o) => o == 9999)) {
      // Fallback: Assign 0..N based on new sequence, but this might overlap hidden items.
      // Ideally we should fix data integrity first.
      // For now, let's just accept the loop index + generic offset?
      // Or use timestamp? No.
      // Let's just use 0, 1, 2... for these.
      for (int i = 0; i < currentOrders.length; i++) {
        currentOrders[i] = i;
      }
    }

    // 2. Assign new orders
    for (int i = 0; i < reorderedSubset.length; i++) {
      int newOrder = currentOrders[i];

      final item = reorderedSubset[i];
      final updatedItem = Item(
        id: item.id,
        userId: item.userId,
        title: item.title,
        amount: item.amount,
        isExpense: item.isExpense,
        categoryId: item.categoryId,
        usageCount: item.usageCount,
        frequency: item.frequency,
        icon: item.icon,
        dueDay: item.dueDay,
        isVariable: item.isVariable,
        entryMode: item.entryMode,
        order: newOrder,
      );

      // Update global list
      final index = _quickItems.indexWhere((q) => q.id == item.id);
      if (index != -1) {
        _quickItems[index] = updatedItem;
      }

      // Update local cache
      if (_isHiveInitialized) {
        session.checkSession();
        await _itemBox.put(updatedItem.id, updatedItem);
      }
    }

    // 3. Sort global list again
    _quickItems.sort((a, b) => a.order.compareTo(b.order));
    notifyListeners();
  }

  Future<void> fetchItemsEx(String categoryId) async {
    try {
      final itemData = await _appwriteService.getItems(categoryId);
      _items = itemData.map((data) => Item.fromJson(data)).toList();
      notifyListeners();
    } catch (e) {
      // ignore: empty_catches
    }
  }

  Future<bool> addTransaction(
    String title,
    double amount,
    bool isExpense, {
    String? categoryId,
    String? itemId,
    String? paymentMethod,
  }) async {
    SoundService().play(isExpense ? 'expense.mp3' : 'income.mp3');

    // Optimistic Update
    await _initHive();
    session.checkSession();
    final clientId = generateClientId();
    final newTransaction = Transaction(
      id: clientId,
      userId: _owner,
      title: title,
      amount: amount,
      isExpense: isExpense,
      dateTime: DateTime.now(),
      categoryId: categoryId,
      itemId: itemId,
      paymentMethod: paymentMethod,
    );

    _transactions.insert(0, newTransaction);
    notifyListeners();

    // Cache immediately and mark as pending so it survives restarts,
    // account switches, and lost responses until confirmed by the server.
    if (_isHiveInitialized) {
      session.checkSession();
      await _transactionBox.put(clientId, newTransaction);
      await _pendingBox.put(clientId, clientId);
    }

    try {
      // API Call
      final txJson = newTransaction.toJson();
      final result = await _appwriteService.createTransaction(txJson);
      session.checkSession();

      if (result != null) {
        final realTx = _requireOwnedTransaction(Transaction.fromJson(result));

        _reconcileTransactionInMemory(clientId, realTx);

        // Update Cache & clear pending marker
        if (_isHiveInitialized) {
          session.checkSession();
          await _transactionBox.put(realTx.id, realTx);
          if (realTx.id != clientId) await _transactionBox.delete(clientId);
          await _pendingBox.delete(clientId);
          if (realTx.id != clientId) await _pendingBox.delete(realTx.id);
        }

        // Refresh meta data
        _loadQuickItems();
        await _loadCategories();
        syncWidget();
        notifyListeners();
        return true;
      } else {
        return false;
      }
    } catch (e) {
      return false;
    }
  }

  Future<bool> deleteTransaction(String id) async {
    SoundService().play('delete.mp3');

    final index = _transactions.indexWhere((t) => t.id == id);
    if (index == -1) return false;

    // final removedItem = _transactions[index]; // Unused
    _transactions.removeAt(index);
    notifyListeners();

    if (_isHiveInitialized) {
      session.checkSession();
      await _transactionBox.delete(id);
      await _pendingBox.delete(id);
    }

    final success = await _appwriteService.deleteTransaction(id);

    if (!success) {
      // Failed to delete on server

      // We do NOT revert locally to avoid "zombie" items.
      // User can resync if needed.
      return false;
    } else {
      _loadQuickItems();
      await _loadCategories();
      syncWidget();
      notifyListeners();
      return true;
    }
  }

  Future<Item?> addItem(Map<String, dynamic> itemData) async {
    try {
      final result = await _appwriteService.createItem(itemData);
      if (result != null) {
        final newItem = Item.fromJson(result);
        _quickItems.insert(0, newItem);
        if (_isHiveInitialized) {
          _itemBox.put(newItem.id, newItem);
        }

        // If current category matches, add to items list too
        if (_categories.isNotEmpty &&
            itemData['categoryId'] == _items.firstOrNull?.categoryId) {
          _items.insert(0, newItem);
        }
        notifyListeners();
        return newItem;
      }
      return null;
    } catch (e) {
      return null; // Return null instead of rethrowing
    }
  }

  Future<String?> updateItem(String id, Map<String, dynamic> data) async {
    try {
      // 1. Find existing item to backup for revert
      final index = _quickItems.indexWhere((i) => i.id == id);
      if (index == -1) return 'Item not found';
      final oldItem = _quickItems[index];

      // 2. Create optimistic new item
      // We need to merge 'data' with 'oldItem' fields
      final newItem = Item(
        id: oldItem.id,
        userId: oldItem.userId,
        title: data['title'] ?? oldItem.title,
        amount: (data['amount'] ?? oldItem.amount).toDouble(),
        isExpense: data['isExpense'] ?? oldItem.isExpense,
        categoryId: data['categoryId'] ?? oldItem.categoryId,
        usageCount: oldItem.usageCount,
        frequency: data['frequency'] ?? oldItem.frequency,
        icon: data['icon'] ?? oldItem.icon,
        dueDay: data['dueDay'] ?? oldItem.dueDay,
        isVariable:
            data['isVariable'] ??
            oldItem.isVariable, // Ensure isVariable copied
        entryMode: data['entryMode'] ?? oldItem.entryMode,
        order: data['order'] ?? oldItem.order,
      );

      // 3. Update local state immediately
      _quickItems[index] = newItem;
      if (_isHiveInitialized) {
        _itemBox.put(id, newItem);
      }

      // Also update category-specific list if present
      final catIndex = _items.indexWhere((i) => i.id == id);
      if (catIndex != -1) {
        _items[catIndex] = newItem;
      }

      notifyListeners();

      // 4. Perform API call
      final error = await _appwriteService.updateItem(id, data);

      if (error != null) {
        // Revert is fine for UPDATE, but for DELETE we want it gone.
        // Keeping revert for update as it helps avoid state desync for editable fields.
        _quickItems[index] = oldItem;
        if (_isHiveInitialized) {
          _itemBox.put(id, oldItem);
        }
        if (catIndex != -1) {
          _items[catIndex] = oldItem;
        }
        notifyListeners();
        return error;
      }
      // No need to call fetchData() if successful, unless we suspect side effects not covered here.
      // Optimistic update is sufficient for this use case.
      return null;
    } catch (e) {
      return e.toString();
    }
  }

  Future<void> deleteItem(String id) async {
    // Optimistic Delete
    _quickItems.removeWhere((i) => i.id == id);
    _items.removeWhere((i) => i.id == id);

    if (_isHiveInitialized) {
      _itemBox.delete(id);
    }
    notifyListeners();

    final success = await _appwriteService.deleteItem(id);
    if (!success) {}
  }

  Future<Category?> addCategory(String name, String type, String icon) async {
    try {
      final result = await _appwriteService.createCategory({
        'name': name,
        'type': type,
        'icon': icon,
      });
      if (result != null) {
        final newCat = Category.fromJson(result);
        _categories.add(newCat);
        if (_isHiveInitialized) {
          _categoryBox.put(newCat.id, newCat);
        }
        notifyListeners();
        return newCat;
      }
      return null;
    } catch (e) {
      // ignore: empty_catches
      return null;
    }
  }

  Future<void> updateCategory(
    String id,
    String name, {
    String? type,
    String? icon,
  }) async {
    final data = {'name': name};
    if (type != null) data['type'] = type;
    if (icon != null) data['icon'] = icon;

    final success = await _appwriteService.updateCategory(id, data);
    if (success) {
      final index = _categories.indexWhere((c) => c.id == id);
      if (index != -1) {
        final old = _categories[index];
        final newCat = Category(
          id: id,
          userId: old.userId,
          name: name,
          type: type ?? old.type,
          icon: icon ?? old.icon,
          usageCount: old.usageCount,
        );
        _categories[index] = newCat;
        if (_isHiveInitialized) {
          _categoryBox.put(id, newCat);
        }
        notifyListeners();
      }
    }
  }

  Future<void> deleteCategory(String id) async {
    // Optimistic Delete
    _categories.removeWhere((c) => c.id == id);
    _items = []; // Clear items as category is gone

    if (_isHiveInitialized) {
      _categoryBox.delete(id);
    }
    notifyListeners();

    final success = await _appwriteService.deleteCategory(id);
    if (!success) {}
  }

  // Helper method for syncing ledger to wallet
  void addSyncedTransaction(Transaction tx) {
    session.checkSession();
    _requireOwnedTransaction(tx);

    if (!_transactions.any((t) => t.id == tx.id)) {
      _transactions.insert(0, tx);
      _transactions.sort((a, b) => b.dateTime.compareTo(a.dateTime));
      if (_isHiveInitialized) {
        _transactionBox.put(tx.id, tx);
      }
      notifyListeners();
    }
  }

  // --- Category Helpers ---

  int getCategoryUsageCount(String categoryId) {
    return _transactions.where((t) => t.categoryId == categoryId).length;
  }

  bool hasTransactionsForCategory(String categoryId) {
    return _transactions.any((t) => t.categoryId == categoryId);
  }

  bool isCategoryNameDuplicate(String name, String type) {
    final lowerName = name.trim().toLowerCase();
    return _categories.any(
      (c) => c.type == type && c.name.trim().toLowerCase() == lowerName,
    );
  }

  Future<void> loadMoreTransactions() async {
    if (!_hasMore || _isLoading) return;

    _isLoading = true;
    notifyListeners();

    try {
      final newData = await _appwriteService.getTransactions(
        lastId: _lastId,
        limit: 25,
      );

      session.checkSession();

      if (newData.isNotEmpty) {
        final newTransactions = newData
            .map((data) => Transaction.fromJson(data))
            .map(_requireOwnedTransaction)
            .toList();

        // Append new ones and reconcile any matching pending local transactions
        for (var tx in newTransactions) {
          final existingIndex = _transactions.indexWhere((t) => t.id == tx.id);
          if (existingIndex == -1) {
            _transactions.add(tx);
          } else if (_isHiveInitialized && _isPendingId(tx.id)) {
            _transactions[existingIndex] = tx;
          }
          if (_isHiveInitialized && _pendingBox.containsKey(tx.id)) {
            session.checkSession();
            await _pendingBox.delete(tx.id);
            await _transactionBox.put(tx.id, tx);
          }
        }
        _transactions.sort((a, b) => b.dateTime.compareTo(a.dateTime));
        _lastId = newTransactions.isNotEmpty
            ? newTransactions.last.id
            : _lastId;
        _hasMore = newData.length >= 25;

        // Note: We don't necessarily clear the box here, but let's cache what we have
        // However, persistent data should probably just be the 'top' items or we use a separate strategy.
        // For now, let's keep the cache updated with the expanded list up to a reasonable point.
        if (_transactions.length <= 100 && _isHiveInitialized) {
          session.checkSession();
          await _transactionBox.putAll({
            for (var t in newTransactions) t.id: t,
          });
        }
      } else {
        _hasMore = false;
      }
    } catch (e) {
      // ignore: empty_catches
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<void> resetSpend({DateTime? startDate, DateTime? endDate}) async {
    _isLoading = true;
    notifyListeners();

    try {
      await _initHive();

      // 1. Server-side deletion
      await _appwriteService.deleteAllTransactions(
        startDate: startDate,
        endDate: endDate,
      );

      // 2. Clear local data
      if (startDate == null && endDate == null) {
        if (_isHiveInitialized) {
          session.checkSession();
          await _transactionBox.clear();
          session.checkSession();
          await _pendingBox.clear();
          session.checkSession();
          await _categoryBox.clear();
          session.checkSession();
          await _itemBox.clear();
        }
        _transactions = [];
        _categories = [];
        _quickItems = [];
        _items = [];
      } else {
        // Partial reset: Remove matching items from local list and Hive PROACTIVELY
        final toRemove = _transactions.where((t) {
          if (startDate != null && t.dateTime.isBefore(startDate)) return false;
          if (endDate != null && t.dateTime.isAfter(endDate)) return false;
          return true;
        }).toList();

        for (var t in toRemove) {
          _transactions.remove(t);
          if (_isHiveInitialized) {
            session.checkSession();
            await _transactionBox.delete(t.id);
            await _pendingBox.delete(t.id);
          }
        }

        // Refetch to sync any other changes
        await fetchData();
      }
      notifyListeners();

      _isLoading = false;
      notifyListeners();
    } catch (e) {
      _isLoading = false;

      notifyListeners();
      rethrow;
    }
  }
}
