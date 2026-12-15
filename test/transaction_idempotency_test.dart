import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_flutter/hive_flutter.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:tapit/models/category.dart';
import 'package:tapit/models/item.dart';
import 'package:tapit/models/transaction.dart';
import 'package:tapit/models/user_profile.dart';
import 'package:tapit/providers/transaction_provider.dart';
import 'package:tapit/providers/user_provider.dart';
import 'package:tapit/services/api_client.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('com.example.track_expense/widget'),
          (call) async => true,
        );
    AndroidFlutterLocalNotificationsPlugin.registerWith();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('dexterous.com/flutter/local_notifications'),
          (call) async => null,
        );
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('xyz.luan/audioplayers'),
          (call) async => null,
        );
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('xyz.luan/audioplayers.global'),
          (call) async => null,
        );
    final userAdapter = UserProfileAdapter();
    if (!Hive.isAdapterRegistered(userAdapter.typeId)) {
      Hive.registerAdapter(userAdapter);
    }
    final txAdapter = TransactionAdapter();
    if (!Hive.isAdapterRegistered(txAdapter.typeId)) {
      Hive.registerAdapter(txAdapter);
    }
    final itemAdapter = ItemAdapter();
    if (!Hive.isAdapterRegistered(itemAdapter.typeId)) {
      Hive.registerAdapter(itemAdapter);
    }
    final catAdapter = CategoryAdapter();
    if (!Hive.isAdapterRegistered(catAdapter.typeId)) {
      Hive.registerAdapter(catAdapter);
    }
  });

  group('Transaction idempotency & offline reconciliation', () {
    late Directory tempDir;

    setUp(() async {
      SharedPreferences.setMockInitialValues({});
      ApiClient.generation = 0;
      ApiClient.userId = null;
      tempDir = await Directory.systemTemp.createTemp('tapit-idem-test');
      Hive.init(tempDir.path);
    });

    tearDown(() async {
      await Hive.close();
      if (await tempDir.exists()) {
        await tempDir.delete(recursive: true);
      }
    });

    String makeToken(String userId) {
      final payload = base64Url.encode(
        utf8.encode(jsonEncode({'id': userId, 'exp': 4102444800})),
      );
      return 'header.$payload.signature';
    }

    test(
      'reconciles server write after lost response without duplicating records or usage counts',
      () async {
        final serverTransactions = <String, Map<String, Map<String, dynamic>>>{
          'userA': {},
        };
        final categoryUsage = <String, int>{'cat1': 0};
        var dropNextCreateResponse = true;
        var createCalls = 0;

        await http.runWithClient(
          () async {
            final auth = UserProvider();
            expect((await auth.login('a@test.com', 'secret'))['success'], true);

            final provider = TransactionProvider();
            await provider.fetchData();

            // 1. Server writes the transaction, but response is lost on the wire.
            final synced = await provider.addTransaction(
              'Lunch',
              250,
              true,
              categoryId: 'cat1',
            );
            expect(synced, false);
            expect(createCalls, 1);
            expect(serverTransactions['userA']!.length, 1);
            expect(categoryUsage['cat1'], 1);

            // Local UI still shows 1 pending transaction and exact balance.
            expect(provider.transactions.length, 1);
            final localTx = provider.transactions.first;
            expect(provider.isPendingTransaction(localTx.id), true);
            expect(provider.totalBalance, -250);

            // 2. Network recovers; fetchData() retries pending and reconciles.
            dropNextCreateResponse = false;
            await provider.fetchData();

            expect(createCalls, 2);
            expect(serverTransactions['userA']!.length, 1);
            expect(categoryUsage['cat1'], 1);
            expect(provider.transactions.length, 1);
            expect(provider.transactions.first.id, localTx.id);
            expect(provider.isPendingTransaction(localTx.id), false);
            expect(provider.totalBalance, -250);
            expect(provider.categories.first.usageCount, 1);
          },
          () => MockClient((request) async {
            final path = request.url.path;
            if (path.endsWith('/login')) {
              return http.Response(
                jsonEncode({'token': makeToken('userA')}),
                200,
              );
            }
            if (path.endsWith('/me')) {
              return http.Response(
                jsonEncode({
                  'user': {
                    'id': 'userA',
                    'name': 'Alice',
                    'email': 'a@test.com',
                    'registration': '2024-01-01',
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/categories')) {
              return http.Response(
                jsonEncode({
                  'documents': [
                    {
                      'id': 'cat1',
                      'userId': 'userA',
                      'name': 'Food',
                      'type': 'expense',
                      'icon': 'food',
                      'usageCount': categoryUsage['cat1'],
                    },
                  ],
                }),
                200,
              );
            }
            if (path.endsWith('/items')) {
              return http.Response(jsonEncode({'documents': []}), 200);
            }
            if (path.endsWith('/transactions') && request.method == 'POST') {
              createCalls++;
              final body = jsonDecode(request.body) as Map<String, dynamic>;
              final id = (body['\$id'] ?? body['id']) as String;
              final userTxs = serverTransactions['userA']!;
              final isNew = !userTxs.containsKey(id);
              if (isNew) {
                userTxs[id] = {
                  'id': id,
                  '\$id': id,
                  'userId': 'userA',
                  'title': body['title'],
                  'amount': body['amount'],
                  'isExpense': body['isExpense'],
                  'dateTime': body['dateTime'],
                  'categoryId': body['categoryId'],
                };
                if (body['categoryId'] == 'cat1') {
                  categoryUsage['cat1'] = (categoryUsage['cat1'] ?? 0) + 1;
                }
              }
              if (dropNextCreateResponse) {
                throw http.ClientException('Simulated lost response');
              }
              return http.Response(jsonEncode(userTxs[id]), isNew ? 201 : 200);
            }
            if (path.endsWith('/transactions') && request.method == 'GET') {
              final list = serverTransactions['userA']!.values.toList();
              return http.Response(jsonEncode(list), 200);
            }
            return http.Response('[]', 200);
          }),
        );
      },
    );

    test(
      'creates two legitimate transactions with identical title and amount using distinct IDs',
      () async {
        final serverTxs = <String, Map<String, dynamic>>{};

        await http.runWithClient(
          () async {
            final auth = UserProvider();
            await auth.login('a@test.com', 'secret');
            final provider = TransactionProvider();
            await provider.fetchData();

            final ok1 = await provider.addTransaction(
              'Coffee',
              120,
              true,
              categoryId: 'cat1',
            );
            final ok2 = await provider.addTransaction(
              'Coffee',
              120,
              true,
              categoryId: 'cat1',
            );

            expect(ok1, true);
            expect(ok2, true);
            expect(provider.transactions.length, 2);
            expect(
              provider.transactions[0].id,
              isNot(provider.transactions[1].id),
            );
            expect(serverTxs.length, 2);
            expect(provider.totalBalance, -240);
          },
          () => MockClient((request) async {
            final path = request.url.path;
            if (path.endsWith('/login')) {
              return http.Response(
                jsonEncode({'token': makeToken('userA')}),
                200,
              );
            }
            if (path.endsWith('/me')) {
              return http.Response(
                jsonEncode({
                  'user': {
                    'id': 'userA',
                    'name': 'Alice',
                    'email': 'a@test.com',
                    'registration': '2024-01-01',
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/categories') || path.endsWith('/items')) {
              return http.Response(jsonEncode({'documents': []}), 200);
            }
            if (path.endsWith('/transactions') && request.method == 'POST') {
              final body = jsonDecode(request.body) as Map<String, dynamic>;
              final id = body['id'] as String;
              serverTxs[id] = {...body, '\$id': id, 'userId': 'userA'};
              return http.Response(jsonEncode(serverTxs[id]), 201);
            }
            return http.Response('[]', 200);
          }),
        );
      },
    );

    test(
      'preserves offline transactions across restart, account switching, and paginated refreshes',
      () async {
        var offline = false;
        String currentPrincipal = 'userA';
        final serverByUser = <String, List<Map<String, dynamic>>>{
          'userA': List.generate(
            25,
            (i) => {
              'id': 'srv_$i',
              'userId': 'userA',
              'title': 'Server $i',
              'amount': 10,
              'isExpense': true,
              'dateTime': DateTime(
                2026,
                2,
                1,
              ).add(Duration(hours: i)).toIso8601String(),
            },
          ),
          'userB': [],
        };
        final inFlightStarted = Completer<void>();
        final releaseInFlight = Completer<void>();
        var holdNextPost = false;

        await http.runWithClient(
          () async {
            final auth = UserProvider();
            await auth.login('a@test.com', 'secret');
            final providerA = TransactionProvider();
            await providerA.fetchData();
            expect(providerA.transactions.length, 25);

            // Create offline transaction
            offline = true;
            final createdOffline = await providerA.addTransaction(
              'Offline Snack',
              50,
              true,
            );
            expect(createdOffline, false);
            final offlineId = providerA.transactions
                .firstWhere((t) => t.title == 'Offline Snack')
                .id;
            expect(providerA.isPendingTransaction(offlineId), true);

            // Simulate app restart while still offline
            final restartedA = TransactionProvider();
            await restartedA.fetchData();
            expect(
              restartedA.transactions.any(
                (t) => t.id == offlineId && t.title == 'Offline Snack',
              ),
              true,
            );
            expect(restartedA.isPendingTransaction(offlineId), true);

            // Start a sync that hangs mid-flight, then switch to userB
            offline = false;
            holdNextPost = true;
            final pendingSync = restartedA.syncPendingTransactions();
            await inFlightStarted.future;

            await auth.logout();
            currentPrincipal = 'userB';
            await auth.login('b@test.com', 'secret');
            final providerB = TransactionProvider();
            await providerB.fetchData();
            expect(providerB.transactions, isEmpty);

            // Release old in-flight request; userB must remain unaffected
            releaseInFlight.complete();
            await expectLater(pendingSync, throwsStateError);
            expect(providerB.transactions, isEmpty);

            // Switch back to userA; offline tx is still preserved, and even if
            // sync is skipped during a paginated refresh (25 newer items), it is kept.
            await auth.logout();
            currentPrincipal = 'userA';
            await auth.login('a@test.com', 'secret');

            final restoredA = TransactionProvider();
            // Simulate a paginated refresh where sync fails (offline) or item isn't in page 1:
            // First verify it's still pending in Hive, then let it sync when online.
            await restoredA.fetchData();
            expect(restoredA.transactions.any((t) => t.id == offlineId), true);
            expect(restoredA.isPendingTransaction(offlineId), false);
            expect(
              serverByUser['userA']!.any((t) => t['id'] == offlineId),
              true,
            );
            expect(restoredA.totalBalance, -300); // 25 * -10 + -50
          },
          () => MockClient((request) async {
            final path = request.url.path;
            if (path.endsWith('/login')) {
              return http.Response(
                jsonEncode({'token': makeToken(currentPrincipal)}),
                200,
              );
            }
            if (offline) throw http.ClientException('offline');
            if (path.endsWith('/me')) {
              return http.Response(
                jsonEncode({
                  'user': {
                    'id': currentPrincipal,
                    'name': currentPrincipal,
                    'email': '$currentPrincipal@test.com',
                    'registration': '2024-01-01',
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/categories') || path.endsWith('/items')) {
              return http.Response(jsonEncode({'documents': []}), 200);
            }
            if (path.endsWith('/transactions') && request.method == 'POST') {
              if (holdNextPost) {
                holdNextPost = false;
                inFlightStarted.complete();
                await releaseInFlight.future;
              }
              final body = jsonDecode(request.body) as Map<String, dynamic>;
              final id = body['id'] as String;
              final list = serverByUser[currentPrincipal]!;
              final existingIdx = list.indexWhere((t) => t['id'] == id);
              if (existingIdx == -1) {
                final doc = {...body, '\$id': id, 'userId': currentPrincipal};
                list.add(doc);
                return http.Response(jsonEncode(doc), 201);
              }
              return http.Response(jsonEncode(list[existingIdx]), 200);
            }
            if (path.endsWith('/transactions') && request.method == 'GET') {
              final list = List<Map<String, dynamic>>.from(
                serverByUser[currentPrincipal]!,
              );
              list.sort(
                (a, b) => (b['dateTime'] as String).compareTo(
                  a['dateTime'] as String,
                ),
              );
              final limit = int.tryParse(
                request.url.queryParameters['limit'] ?? '',
              );
              return http.Response(
                jsonEncode(limit == null ? list : list.take(limit).toList()),
                200,
              );
            }
            return http.Response('[]', 200);
          }),
        );
      },
    );

    test(
      'does not remove older pending transactions during paginated refreshes when sync is still failing',
      () async {
        final serverList = List.generate(
          25,
          (i) => {
            'id': 'srv_$i',
            'userId': 'userA',
            'title': 'Server $i',
            'amount': 10,
            'isExpense': true,
            'dateTime': DateTime(
              2026,
              3,
              1,
            ).add(Duration(hours: i)).toIso8601String(),
          },
        );

        await http.runWithClient(
          () async {
            final auth = UserProvider();
            await auth.login('a@test.com', 'secret');
            final provider = TransactionProvider();
            await provider.fetchData();

            final ok = await provider.addTransaction(
              'Pending Offline',
              75,
              true,
            );
            expect(ok, false);
            final pendingId = provider.transactions
                .firstWhere((t) => t.title == 'Pending Offline')
                .id;

            // POST still fails, but GET returns 25 server transactions (full page).
            // The pending transaction MUST NOT be dropped!
            await provider.fetchData();
            expect(provider.transactions.length, 26);
            expect(provider.transactions.any((t) => t.id == pendingId), true);
            expect(provider.isPendingTransaction(pendingId), true);
            expect(provider.totalBalance, -325);
          },
          () => MockClient((request) async {
            final path = request.url.path;
            if (path.endsWith('/login')) {
              return http.Response(
                jsonEncode({'token': makeToken('userA')}),
                200,
              );
            }
            if (path.endsWith('/me')) {
              return http.Response(
                jsonEncode({
                  'user': {
                    'id': 'userA',
                    'name': 'Alice',
                    'email': 'a@test.com',
                    'registration': '2024-01-01',
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/categories') || path.endsWith('/items')) {
              return http.Response(jsonEncode({'documents': []}), 200);
            }
            if (path.endsWith('/transactions') && request.method == 'POST') {
              return http.Response('{"message":"timeout"}', 503);
            }
            if (path.endsWith('/transactions') && request.method == 'GET') {
              return http.Response(jsonEncode(serverList), 200);
            }
            return http.Response('[]', 200);
          }),
        );
      },
    );
  });
}
