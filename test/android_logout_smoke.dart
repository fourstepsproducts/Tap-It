// Android-only smoke fixture. Run on a disposable emulator, then tap Logout.
import 'package:flutter/material.dart';
import 'package:tapit/providers/user_provider.dart';
import 'package:tapit/services/notification_service.dart';
import 'package:tapit/services/widget_service.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final notifications = NotificationService();
  await notifications.init();
  await WidgetService.updateWidgetData(
    balance: 19900,
    income: 19900,
    expenses: 0,
    currency: 'INR',
    quickItems: [],
  );
  await WidgetService.updateLedgerWidgetData(
    netBalance: 19900,
    youGet: 19900,
    youOwe: 0,
    currency: 'INR',
    recentItems: [
      {'title': 'Fixture ledger', 'id': 'fixture'},
    ],
  );
  await WidgetService.updateInvestWidgetData(
    currentValue: 19900,
    investedAmount: 19000,
    pnl: 900,
    currency: 'INR',
    portfolioItems: [
      {'title': 'Fixture investment', 'id': 'fixture'},
    ],
  );
  await WidgetService.updateSplitWidgetData(
    yourShare: 19900,
    groupCount: 1,
    pendingCount: 1,
    currency: 'INR',
    topGroups: [
      {'title': 'Fixture group', 'id': 'fixture'},
    ],
  );
  await notifications.showNotification(
    id: 710,
    title: 'Fixture balance',
    body: 'INR 19900',
  );
  await notifications.scheduleMonthlyNotification(
    id: 711,
    title: 'Fixture bill',
    body: 'Fixture reminder',
    dayOfMonth: 7,
  );
  final plugin = notifications.flutterLocalNotificationsPlugin;
  if (!(await plugin.pendingNotificationRequests()).any((n) => n.id == 711)) {
    throw StateError('Failed to schedule fixture');
  }
  if (!(await plugin.getActiveNotifications()).any((n) => n.id == 710)) {
    throw StateError(
      'Grant notification permission on the disposable emulator',
    );
  }
  runApp(
    MaterialApp(
      home: Scaffold(
        body: Center(
          child: TextButton(
            onPressed: () async {
              await UserProvider().logout();
              if ((await plugin.getActiveNotifications()).isNotEmpty ||
                  (await plugin.pendingNotificationRequests()).isNotEmpty) {
                throw StateError('Previous account notifications remain');
              }
              debugPrint('Tap-It Android logout smoke passed');
            },
            child: const Text('Logout'),
          ),
        ),
      ),
    ),
  );
}
