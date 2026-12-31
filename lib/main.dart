import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:provider/provider.dart';

import 'package:hive_flutter/hive_flutter.dart';

import 'providers/theme_provider.dart';
import 'providers/currency_provider.dart';
import 'providers/user_provider.dart';
import 'providers/transaction_provider.dart';
import 'providers/ledger_provider.dart';

import 'models/investment.dart';
import 'models/investment_transaction.dart';
import 'models/transaction.dart';
import 'models/category.dart';
import 'models/item.dart';
import 'models/ledger_transaction.dart';
import 'models/user_profile.dart';
import 'screens/login_screen.dart';
import 'screens/signup_screen.dart';
import 'screens/home_screen.dart';
import 'screens/ledger_screen.dart';
import 'providers/investment_provider.dart';
import 'providers/dutch_provider.dart';
import 'providers/notification_provider.dart';
import 'providers/goal_provider.dart';

import 'services/notification_service.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

void main() async {
  await SentryFlutter.init(
    (options) {
      options.dsn =
          'https://696ec91c09bac14676bc4caafac3bf67@o4510837343911936.ingest.de.sentry.io/4510837354070096';
      // Set tracesSampleRate to 1.0 to capture 100% of transactions for tracing.
      // We recommend adjusting this value in production.
      options.tracesSampleRate = 1.0;

      // Enable debug logs only in debug mode
      options.debug = kDebugMode;
      options.enableLogs = kDebugMode;

      // The sampling rate for profiling is relative to tracesSampleRate
      // Setting to 1.0 will profile 100% of sampled transactions:
      options.profilesSampleRate = 1.0;
    },
    appRunner: () async {
      WidgetsFlutterBinding.ensureInitialized();

      await Hive.initFlutter();

      Hive.registerAdapter(TransactionAdapter());
      Hive.registerAdapter(CategoryAdapter());
      Hive.registerAdapter(ItemAdapter());
      Hive.registerAdapter(LedgerTransactionAdapter());
      Hive.registerAdapter(InvestmentAdapter());
      Hive.registerAdapter(InvestmentTransactionAdapter());
      Hive.registerAdapter(UserProfileAdapter());

      runApp(SentryWidget(child: const MyApp()));
    },
  );
}

class MyApp extends StatelessWidget {
  const MyApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MultiProvider(
      providers: [
        ChangeNotifierProvider(create: (_) => UserProvider()),
        ChangeNotifierProvider(create: (_) => ThemeProvider()),
        ChangeNotifierProvider(create: (_) => CurrencyProvider()),
      ],
      child: Consumer2<UserProvider, ThemeProvider>(
        builder: (context, userProvider, themeProvider, _) {
          return MultiProvider(
            key: ValueKey(
              userProvider.isAuthenticated ? userProvider.generation : -1,
            ),
            providers: [
              ChangeNotifierProvider(create: (_) => TransactionProvider()),
              ChangeNotifierProvider(create: (_) => LedgerProvider()),
              ChangeNotifierProvider(create: (_) => InvestmentProvider()),
              ChangeNotifierProvider(create: (_) => DutchProvider()),
              ChangeNotifierProvider(
                create: (_) =>
                    NotificationProvider()..init(userProvider.user!.userId),
              ),
              ChangeNotifierProvider(create: (_) => GoalProvider()..init()),
            ],
            child: MaterialApp(
              title: 'Tap It',
              debugShowCheckedModeBanner: false,
              themeMode: themeProvider.themeMode,
              theme: ThemeData(
                splashColor: Colors.transparent,
                highlightColor: Colors.transparent,
                hoverColor: Colors.transparent,
                splashFactory: NoSplash.splashFactory,
                textButtonTheme: const TextButtonThemeData(
                  style: ButtonStyle(
                    overlayColor: WidgetStatePropertyAll(Colors.transparent),
                  ),
                ),
                iconButtonTheme: const IconButtonThemeData(
                  style: ButtonStyle(
                    overlayColor: WidgetStatePropertyAll(Colors.transparent),
                  ),
                ),
                colorScheme: ColorScheme.light(
                  primary: themeProvider.seedColor,
                  onPrimary: Colors.white,
                  primaryContainer: themeProvider.seedColor.withOpacity(0.1),
                  onPrimaryContainer: themeProvider.seedColor,
                  secondary: themeProvider.seedColor,
                  onSecondary: Colors.white,
                  surface: Colors.white,
                  onSurface: const Color(0xFF1E1E1E),
                  background: const Color(0xFFF8F9FA),
                  onBackground: const Color(0xFF1E1E1E),
                  error: const Color(0xFFFF6B6B),
                ),
                useMaterial3: true,
                scaffoldBackgroundColor: Colors.white,
                snackBarTheme: SnackBarThemeData(
                  backgroundColor: themeProvider.seedColor,
                  contentTextStyle: const TextStyle(color: Colors.white),
                  behavior: SnackBarBehavior.floating,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
                appBarTheme: const AppBarTheme(
                  backgroundColor: Colors.white,
                  elevation: 0,
                  iconTheme: IconThemeData(color: Colors.black),
                  titleTextStyle: TextStyle(
                    color: Colors.black,
                    fontSize: 20,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
              darkTheme: ThemeData(
                splashColor: Colors.transparent,
                highlightColor: Colors.transparent,
                hoverColor: Colors.transparent,
                splashFactory: NoSplash.splashFactory,
                textButtonTheme: const TextButtonThemeData(
                  style: ButtonStyle(
                    overlayColor: WidgetStatePropertyAll(Colors.transparent),
                  ),
                ),
                iconButtonTheme: const IconButtonThemeData(
                  style: ButtonStyle(
                    overlayColor: WidgetStatePropertyAll(Colors.transparent),
                  ),
                ),
                colorScheme: ColorScheme.dark(
                  primary: themeProvider.seedColor,
                  onPrimary: Colors.white,
                  primaryContainer: themeProvider.seedColor.withOpacity(0.2),
                  onPrimaryContainer: themeProvider.seedColor.withOpacity(0.8),
                  secondary: themeProvider.seedColor,
                  onSecondary: Colors.white,
                  surface: const Color(0xFF1E1E1E),
                  onSurface: Colors.white,
                  background: const Color(0xFF121212),
                  onBackground: Colors.white,
                  error: const Color(0xFFFF6B6B),
                  errorContainer: const Color(0xFF422222),
                  onErrorContainer: const Color(0xFFFFD9D9),
                ),
                useMaterial3: true,
                scaffoldBackgroundColor: const Color(0xFF121212),
                cardColor: const Color(0xFF1E1E1E),
                snackBarTheme: SnackBarThemeData(
                  backgroundColor: themeProvider.seedColor,
                  contentTextStyle: const TextStyle(color: Colors.white),
                  behavior: SnackBarBehavior.floating,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
                appBarTheme: const AppBarTheme(
                  backgroundColor: Color(0xFF121212),
                  elevation: 0,
                  iconTheme: IconThemeData(color: Colors.white),
                  titleTextStyle: TextStyle(
                    color: Colors.white,
                    fontSize: 20,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
              home: userProvider.isAuthenticated
                  ? const HomeScreen()
                  : const AuthWrapper(),
              routes: {
                '/login': (context) => const LoginScreen(),
                '/signup': (context) => const SignUpScreen(),
                '/home': (context) => userProvider.isAuthenticated
                    ? const HomeScreen()
                    : const LoginScreen(),
                '/ledger': (context) => userProvider.isAuthenticated
                    ? const LedgerScreen()
                    : const LoginScreen(),
              },
            ),
          );
        },
      ),
    );
  }
}

class AuthWrapper extends StatefulWidget {
  const AuthWrapper({super.key});

  @override
  State<AuthWrapper> createState() => _AuthWrapperState();
}

class _AuthWrapperState extends State<AuthWrapper> {
  @override
  void initState() {
    super.initState();
    if (!context.read<UserProvider>().isInitialCheckDone) _initApp();
  }

  Future<void> _initApp() async {
    // Check Auth
    final auth = context.read<UserProvider>();
    await auth.checkAuthStatus();

    // Init Notifications (Don't block UI)
    try {
      await NotificationService().init();
      await NotificationService().requestPermissions();
    } catch (e) {
      // ignore: empty_catches
    }
  }

  @override
  Widget build(BuildContext context) {
    return Consumer<UserProvider>(
      builder: (context, auth, _) {
        if (!auth.isInitialCheckDone && auth.isLoading) {
          return const Scaffold(
            body: Center(child: CircularProgressIndicator()),
          );
        }
        return auth.isAuthenticated ? const HomeScreen() : const LoginScreen();
      },
    );
  }
}
