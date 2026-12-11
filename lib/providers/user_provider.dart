import 'dart:async';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:http/http.dart' as http;
import 'package:flutter/foundation.dart';
import 'package:hive_flutter/hive_flutter.dart';
import '../services/widget_service.dart';
import '../services/notification_service.dart';
import '../models/user_profile.dart';
import '../services/auth_service.dart';
import '../services/appwrite_service.dart';
import '../services/api_client.dart';

class UserProvider extends ChangeNotifier {
  AuthService _authService = AuthService();
  AppwriteService _appwriteService = AppwriteService();

  UserProfile? _user;
  bool _isLoading =
      false; // Changed from true to false to show splash/login immediately
  bool _isAuthenticated = false;
  bool _isInitialCheckDone = false;

  UserProfile? get user => _user;
  bool get isLoading => _isLoading;
  bool get isAuthenticated => _isAuthenticated;
  bool get isInitialCheckDone => _isInitialCheckDone;

  List<String> _banks = [];
  List<String> get banks => _banks;

  Map<String, String> _primaryPaymentMethods = {};
  Map<String, String> get primaryPaymentMethods => _primaryPaymentMethods;

  List<String> _customPaymentMethods = [];
  List<String> get customPaymentMethods => _customPaymentMethods;

  String _paymentMethodLayout = 'grid'; // Default layout
  String get paymentMethodLayout => _paymentMethodLayout;

  late Box<UserProfile> _userBox;
  late Box _settingsBox; // New box for banks and primary methods
  bool _isHiveInitialized = false;

  UserProvider() {
    ApiClient.onUnauthorized = logout;
  }

  bool _authenticating = false;
  Future<void> _cleanup = Future.value();

  static const _deviceOwnerKey = 'tap_it_device_surface_owner';

  Future<void> _prepareDevice(ApiClient session, String owner) async {
    final prefs = await SharedPreferences.getInstance();
    session.checkSession();
    final key = ApiClient.boxName('device', owner);
    if (prefs.getString(_deviceOwnerKey) == key) return;
    await Future.wait([
      WidgetService.clear(),
      NotificationService().cancelAllNotifications(),
    ]);
    session.checkSession();
    await prefs.setString(_deviceOwnerKey, key);
  }

  Timer? _expiryTimer;
  Future<void> _scheduleExpiry(ApiClient session) async {
    final expiry = await session.tokenExpiry();
    session.checkSession();
    _expiryTimer?.cancel();
    if (expiry == null || !expiry.isAfter(DateTime.now())) {
      await logout();
      return;
    }
    _expiryTimer = Timer(expiry.difference(DateTime.now()), () {
      if (session.session == generation) logout();
    });
  }

  int get generation => ApiClient.generation;

  void _endSession() {
    _expiryTimer?.cancel();
    ApiClient.generation++;
    ApiClient.userId = null;
    _authService = AuthService();
    _appwriteService = AppwriteService();
    _isHiveInitialized = false;
    _isAuthenticated = false;
    _user = null;
    _banks = [];
    _primaryPaymentMethods = {};
    _customPaymentMethods = [];
    _paymentMethodLayout = 'grid';
    notifyListeners();
  }

  Future<void> init() async {
    await checkAuthStatus();
  }

  // Added loadUser as alias for checkAuthStatus to fix error in HomeScreen
  Future<void> loadUser() async {
    await checkAuthStatus();
  }

  Future<void> _initHive(String owner) async {
    if (_isHiveInitialized &&
        _userBox.name == ApiClient.boxName('profile', owner)) {
      return;
    }
    final session = ApiClient();
    final profileBox = await Hive.openBox<UserProfile>(
      ApiClient.boxName('profile', owner),
    );
    final settingsBox = await Hive.openBox(
      ApiClient.boxName('settings', owner),
    );
    session.checkSession();
    _userBox = profileBox;
    _settingsBox = settingsBox;
    _isHiveInitialized = true;

    // Load banks and primary methods
    _banks = List<String>.from(_settingsBox.get('banks', defaultValue: []));
    _primaryPaymentMethods = Map<String, String>.from(
      _settingsBox.get('primary_payment_methods', defaultValue: {}),
    );
    _customPaymentMethods = List<String>.from(
      _settingsBox.get('custom_payment_methods', defaultValue: []),
    );
    _paymentMethodLayout = _settingsBox.get(
      'payment_method_layout',
      defaultValue: 'grid',
    );
  }

  Future<void> checkAuthStatus({bool forceCheck = false}) async {
    final attempt = generation;
    _isLoading = true;
    Future.microtask(() => notifyListeners());

    try {
      final session = ApiClient();
      final userData = await _appwriteService.getCurrentUser(
        propagateFailure: true,
      );
      session.checkSession();
      if (userData == null) return;
      final owner = userData['userId'] as String;
      if (owner.isEmpty ||
          (ApiClient.userId != null && ApiClient.userId != owner)) {
        await logout();
        return;
      }
      await _prepareDevice(session, owner);
      session.checkSession();
      await _initHive(owner);
      session.checkSession();
      final profile = UserProfile(
        userId: owner,
        name: userData['name'],
        email: userData['email'],
        phone: userData['phone'],
        photoUrl: userData['photoUrl'] ?? '',
        joinDate: DateTime.parse(userData['joinDate']),
      );
      _banks = List<String>.from(userData['banks']);
      _primaryPaymentMethods = Map<String, String>.from(
        userData['primaryPaymentMethods'],
      );
      _customPaymentMethods = List<String>.from(
        userData['customPaymentMethods'],
      );
      await Future.wait([
        _settingsBox.putAll({
          'banks': _banks,
          'primary_payment_methods': _primaryPaymentMethods,
          'custom_payment_methods': _customPaymentMethods,
        }),
        _userBox.put('current_user', profile),
        session.rememberVerifiedOwner(owner),
      ]);
      session.checkSession();
      ApiClient.userId = owner;
      _user = profile;
      _isAuthenticated = true;
      await _scheduleExpiry(session);
    } catch (error) {
      if (attempt != generation) {
        await _cleanup;
        return;
      }
      if (error is http.ClientException || error is TimeoutException) {
        final owner = await ApiClient().offlineOwner();
        if (owner != null && attempt == generation) {
          await _prepareDevice(ApiClient(), owner);
          if (attempt != generation) return;
          await _initHive(owner);
          if (attempt != generation) return;
          final cached = _userBox.get('current_user');
          if (cached?.userId == owner) {
            ApiClient.userId = owner;
            _user = cached;
            _isAuthenticated = true;
            await _scheduleExpiry(ApiClient());
          }
        } else if (attempt == generation) {
          await logout();
        }
      } else if (error is ApiException &&
          (error.code == 401 || error.code == 404)) {
        await logout();
      }
    } finally {
      if (attempt == generation) {
        _isLoading = false;
        _isInitialCheckDone = true;
        Future.microtask(() => notifyListeners());
      }
    }
  }

  Future<Map<String, dynamic>> login(String email, String password) =>
      _authenticate(
        (service) => service.login(email: email, password: password),
      );

  Future<Map<String, dynamic>> signUp({
    required String name,
    required String email,
    required String password,
    required String phone,
  }) => _authenticate(
    (service) => service.signUp(
      name: name,
      email: email,
      password: password,
      phone: phone,
    ),
  );

  Future<Map<String, dynamic>> _authenticate(
    Future<Map<String, dynamic>> Function(AuthService) authenticate,
  ) async {
    if (_authenticating || isAuthenticated) {
      return {'success': false, 'message': 'Account change in progress.'};
    }
    _authenticating = true;
    try {
      final previous = generation;
      await _cleanup;
      if (generation != previous) throw StateError('Session changed');
      final attempt = ++ApiClient.generation;
      _authService = AuthService();
      _appwriteService = AppwriteService();
      final result = await authenticate(_authService);
      if (generation != attempt) throw StateError('Session changed');
      if (result['success'] == true) {
        await checkAuthStatus(forceCheck: true);
        if (!_isAuthenticated) {
          return {'success': false, 'message': 'Session validation failed.'};
        }
      }
      return result;
    } catch (e) {
      return {
        'success': false,
        'message': e is ApiException
            ? e.message
            : 'Authentication failed. Please try again.',
      };
    } finally {
      _authenticating = false;
    }
  }

  Future<void> updateProfile(UserProfile updatedProfile) async {
    if (updatedProfile.userId != ApiClient.userId || !isAuthenticated) return;
    final session = ApiClient();
    _isLoading = true;
    notifyListeners();
    try {
      // Update Auth and Database
      await _appwriteService.updateUserProfile(
        userId: updatedProfile.userId,
        name: updatedProfile.name,
        phone: updatedProfile.phone,
        photoUrl: updatedProfile.photoUrl,
      );

      session.checkSession();
      _user = updatedProfile;
      if (_isHiveInitialized) {
        await _userBox.put('current_user', updatedProfile);
      }
    } catch (e) {
      // ignore: empty_catches
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<String?> uploadProfilePhoto(String filePath) async {
    if (_user == null) return null;
    final session = ApiClient();
    _isLoading = true;
    notifyListeners();
    try {
      final url = await _appwriteService.uploadProfilePhoto(
        _user!.userId,
        filePath,
      );
      session.checkSession();
      if (url != null) {
        // Update profile with the new photourl
        final updatedProfile = UserProfile(
          userId: _user!.userId,
          name: _user!.name,
          email: _user!.email,
          phone: _user!.phone,
          photoUrl: url,
          joinDate: _user!.joinDate,
        );
        await updateProfile(updatedProfile);
        return url;
      }
      return null;
    } catch (e) {
      // ignore: empty_catches
      return null;
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<bool> signInWithGoogle() async {
    // _isLoading = true;
    // Future.microtask(() => notifyListeners());
    try {
      final success = await _authService.signInWithGoogle();
      if (success) {
        await checkAuthStatus();
      }
      return success;
    } finally {
      // _isLoading = false;
      // notifyListeners();
    }
  }

  Future<void> logout() async {
    _isInitialCheckDone = true;
    _isLoading = false;
    _endSession();
    _cleanup = Future.wait<void>([
      ApiClient().clearCredentials(),
      WidgetService.clear(),
      NotificationService().cancelAllNotifications(),
    ]).then((_) {});
    await _cleanup;
  }

  // --- Bank Management Methods ---

  Future<void> addBank(String bankName) async {
    final session = ApiClient();
    if (!isAuthenticated) return;
    if (!_banks.contains(bankName)) {
      _banks.add(bankName);
      await _settingsBox.put('banks', _banks);
      session.checkSession();
      notifyListeners();
      await _syncPreferences();
    }
  }

  Future<void> removeBank(String bankName) async {
    final session = ApiClient();
    if (!isAuthenticated) return;
    if (_banks.contains(bankName)) {
      _banks.remove(bankName);
      await _settingsBox.put('banks', _banks);
      session.checkSession();

      // Also remove from primary methods if selected
      final keysToRemove = _primaryPaymentMethods.entries
          .where((entry) => entry.value == bankName)
          .map((e) => e.key)
          .toList();

      for (var key in keysToRemove) {
        _primaryPaymentMethods.remove(key);
      }

      if (keysToRemove.isNotEmpty) {
        await _settingsBox.put(
          'primary_payment_methods',
          _primaryPaymentMethods,
        );
        session.checkSession();
      }
      notifyListeners();
      await _syncPreferences();
    }
  }

  Future<void> setPrimaryPaymentMethod(String method, String? bankName) async {
    final session = ApiClient();
    if (!isAuthenticated) return;
    if (bankName == null) {
      _primaryPaymentMethods.remove(method);
    } else {
      _primaryPaymentMethods[method] = bankName;
    }
    await _settingsBox.put('primary_payment_methods', _primaryPaymentMethods);
    session.checkSession();
    notifyListeners();
    await _syncPreferences();
  }

  Future<void> addCustomPaymentMethod(String methodName) async {
    final session = ApiClient();
    if (!isAuthenticated) return;
    if (!_customPaymentMethods.contains(methodName)) {
      _customPaymentMethods.add(methodName);
      await _settingsBox.put('custom_payment_methods', _customPaymentMethods);
      session.checkSession();
      notifyListeners();
      await _syncPreferences();
    }
  }

  Future<void> removeCustomPaymentMethod(String methodName) async {
    final session = ApiClient();
    if (!isAuthenticated) return;
    if (_customPaymentMethods.contains(methodName)) {
      _customPaymentMethods.remove(methodName);
      await _settingsBox.put('custom_payment_methods', _customPaymentMethods);
      session.checkSession();

      // Also remove from primary methods if selected
      final keysToRemove = _primaryPaymentMethods.entries
          .where(
            (entry) => entry.key == methodName,
          ) // Primary key IS the method name
          .map((e) => e.key)
          .toList();

      for (var key in keysToRemove) {
        _primaryPaymentMethods.remove(key);
      }

      // Also if any custom method was used as a value... (unlikely but safe check?)
      // Actually primaryPaymentMethods key is the METHOD name (UPI, Debit Card, etc OR CustomName)
      // and Value is the BANK name.
      // So if "MyCustomMethod" is removed, we should remove the key "MyCustomMethod" from primary methods.
      // logic above does exactly that: where entry.key == methodName.

      if (keysToRemove.isNotEmpty) {
        await _settingsBox.put(
          'primary_payment_methods',
          _primaryPaymentMethods,
        );
        session.checkSession();
      }

      notifyListeners();
      await _syncPreferences();
    }
  }

  bool isPaymentMethodEnabled(String method) {
    if (_primaryPaymentMethods.containsKey('${method}_enabled')) {
      return _primaryPaymentMethods['${method}_enabled'] == 'true';
    }
    return true; // Default to enabled
  }

  Future<void> togglePaymentMethod(String method, bool enabled) async {
    final session = ApiClient();
    if (!isAuthenticated) return;
    _primaryPaymentMethods['${method}_enabled'] = enabled.toString();
    await _settingsBox.put('primary_payment_methods', _primaryPaymentMethods);
    session.checkSession();
    notifyListeners();
    await _syncPreferences();
  }

  Future<void> renameCustomPaymentMethod(String oldName, String newName) async {
    final session = ApiClient();
    if (!isAuthenticated) return;
    if (oldName == newName) return;
    if (_customPaymentMethods.contains(newName)) {
      throw 'Method name already exists';
    }

    final index = _customPaymentMethods.indexOf(oldName);
    if (index != -1) {
      _customPaymentMethods[index] = newName;
      await _settingsBox.put('custom_payment_methods', _customPaymentMethods);
      session.checkSession();

      // Update primary methods key if it exists
      if (_primaryPaymentMethods.containsKey(oldName)) {
        final bank = _primaryPaymentMethods[oldName];
        _primaryPaymentMethods.remove(oldName);
        _primaryPaymentMethods[newName] = bank!;
        await _settingsBox.put(
          'primary_payment_methods',
          _primaryPaymentMethods,
        );
        session.checkSession();
      }

      notifyListeners();
      await _syncPreferences();
    }
  }

  Future<void> _syncPreferences() async {
    if (_user != null) {
      await _appwriteService.updateUserPreferences(
        userId: _user!.userId,
        banks: _banks,
        primaryPaymentMethods: _primaryPaymentMethods,
        customPaymentMethods: _customPaymentMethods,
      );
    }
  }

  Future<void> setPaymentMethodLayout(String layout) async {
    final session = ApiClient();
    if (!isAuthenticated) return;
    _paymentMethodLayout = layout;
    if (_isHiveInitialized) {
      await _settingsBox.put('payment_method_layout', layout);
      session.checkSession();
    }
    notifyListeners();
  }
}
