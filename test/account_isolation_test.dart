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
import 'package:tapit/services/api_client.dart';
import 'package:tapit/providers/user_provider.dart';
import 'package:tapit/providers/transaction_provider.dart';
import 'package:tapit/models/user_profile.dart';
import 'package:tapit/models/transaction.dart';
import 'package:tapit/models/item.dart';
import 'package:tapit/models/category.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test(
    'switch accounts, reconcile empty results, preserve offline work and reject late requests',
    () async {
      final widgetCalls = <MethodCall>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
            const MethodChannel('com.example.track_expense/widget'),
            (call) async {
              widgetCalls.add(call);
              return true;
            },
          );
      AndroidFlutterLocalNotificationsPlugin.registerWith();
      final notificationCalls = <String>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
            const MethodChannel('dexterous.com/flutter/local_notifications'),
            (call) async {
              notificationCalls.add(call.method);
              return null;
            },
          );
      SharedPreferences.setMockInitialValues({});
      final directory = await Directory.systemTemp.createTemp('tapit-test');
      Hive.init(directory.path);
      Hive.registerAdapter(UserProfileAdapter());
      Hive.registerAdapter(TransactionAdapter());
      Hive.registerAdapter(ItemAdapter());
      Hive.registerAdapter(CategoryAdapter());
      addTearDown(() async {
        await Hive.close();
        await directory.delete(recursive: true);
      });
      String principal = 'A';
      bool records = true;
      bool offline = false;
      bool expired = false;
      final started = Completer<void>();
      final release = Completer<void>();
      var chainedWrites = 0;
      final token = <String, String>{};
      await http.runWithClient(
        () async {
          final auth = UserProvider();
          final legacy = await Hive.openBox<Transaction>('mongo_transactions');
          await legacy.put(
            'unknown',
            Transaction(
              id: 'unknown',
              title: 'legacy',
              amount: 17,
              dateTime: DateTime(2024),
            ),
          );
          expect((await auth.login('a', 'secret'))['success'], true);
          final a = TransactionProvider();
          await a.fetchData();
          expect(
            () => a.addSyncedTransaction(
              Transaction(
                id: 'foreign_transaction',
                userId: 'B',
                title: 'Foreign transaction',
                amount: 500,
                dateTime: DateTime(2026),
              ),
            ),
            throwsStateError,
          );

          expect(a.transactions.length, 1);
          expect(a.totalBalance, 19900);
          final oldClient = ApiClient();
          final pending = () async {
            await oldClient.request('GET', '/slow');
            await oldClient.request('POST', '/chained');
          }();
          final rejected = expectLater(pending, throwsStateError);
          await started.future;
          await auth.logout();
          expect(widgetCalls.last.method, 'clearWidgets');
          expect(notificationCalls, contains('cancelAll'));
          final clearCount = widgetCalls.length;
          await a.syncWidget();
          expect(widgetCalls.length, clearCount);
          principal = 'B';
          expect(
            (await auth.signUp(
              name: 'B',
              email: 'b',
              password: 'secret',
              phone: '2',
            ))['success'],
            true,
          );
          final b = TransactionProvider();
          await b.fetchData();
          expect(b.transactions, isEmpty);
          offline = true;
          final offlineB = UserProvider();
          await offlineB.checkAuthStatus();
          expect(offlineB.user?.userId, 'B');
          await b.fetchData();
          expect(b.transactions, isEmpty);
          offline = false;
          release.complete();
          await rejected;
          expect(chainedWrites, 0);
          await auth.logout();
          principal = 'A';
          await auth.login('a', 'secret');
          final again = TransactionProvider();
          await again.fetchData();
          expect(again.totalBalance, 19900);
          offline = true;
          final restored = UserProvider();
          await restored.checkAuthStatus();
          expect(restored.user?.userId, 'A');
          await again.fetchData();
          expect(again.totalBalance, 19900);
          final box = Hive.box<Transaction>(
            ApiClient.boxName('transactions', 'A'),
          );
          await box.put(
            'temp_work',
            Transaction(
              id: 'temp_work',
              userId: 'A',
              title: 'pending',
              amount: 4,
              dateTime: DateTime(2024),
            ),
          );
          offline = false;
          records = false;
          await again.fetchData();
          expect(again.transactions.map((t) => t.id), ['temp_work']);
          await box.put(
            'temp_unverified',
            Transaction(
              id: 'temp_unverified',
              title: 'Unverified legacy transaction',
              amount: 50,
              dateTime: DateTime(2024),
            ),
          );

          await again.fetchData();

          expect(box.containsKey('temp_unverified'), true);
          expect(
            again.transactions.any((t) => t.id == 'temp_unverified'),
            false,
          );
          expired = true;
          await restored.checkAuthStatus();
          expect(restored.isAuthenticated, false);
          offline = true;
          final signedOut = UserProvider();
          await signedOut.checkAuthStatus();
          expect(signedOut.isAuthenticated, false);
          expect(legacy.containsKey('unknown'), true);
        },
        () => MockClient((request) async {
          final path = request.url.path;
          if (offline) throw http.ClientException('offline');
          if (path.endsWith('/login') || path.endsWith('/register')) {
            final payload = base64Url.encode(
              utf8.encode(jsonEncode({'id': principal, 'exp': 4102444800})),
            );
            token[principal] = 'header.$payload.signature';
            return http.Response(jsonEncode({'token': token[principal]}), 200);
          }
          if (path.endsWith('/slow')) {
            started.complete();
            await release.future;
          }
          if (path.endsWith('/chained')) chainedWrites++;
          if (expired ||
              request.headers['Authorization'] !=
                  'Bearer ${token[principal]}') {
            return http.Response('{}', 401);
          }
          if (path.endsWith('/me')) {
            return http.Response(
              jsonEncode({
                'user': {
                  'id': principal,
                  'name': principal,
                  'email': principal,
                  'registration': '2024-01-01',
                },
              }),
              200,
            );
          }
          if (path.endsWith('/transactions') && records && principal == 'A') {
            return http.Response(
              '[{"id":"confirmed","userId":"A","amount":19900,"isExpense":false}]',
              200,
            );
          }
          return http.Response('[]', 200);
        }),
      );
    },
  );
}
