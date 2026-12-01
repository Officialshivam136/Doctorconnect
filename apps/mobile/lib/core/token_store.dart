import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// The session on the device. Tokens live only in the platform's secure storage (Keystore / Keychain),
/// never in shared preferences, logs or files.
class Tokens {
  const Tokens({required this.accessToken, required this.refreshToken});
  final String accessToken;
  final String refreshToken;
}

abstract class TokenStore {
  Future<Tokens?> read();
  Future<void> save(Tokens tokens);
  Future<void> clear();
}

class SecureTokenStore implements TokenStore {
  SecureTokenStore([FlutterSecureStorage? storage])
      : _s = storage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(encryptedSharedPreferences: true),
              iOptions: IOSOptions(
                  accessibility:
                      KeychainAccessibility.first_unlock_this_device),
            );
  final FlutterSecureStorage _s;
  static const _a = 'dc_access';
  static const _r = 'dc_refresh';

  @override
  Future<Tokens?> read() async {
    final a = await _s.read(key: _a);
    final r = await _s.read(key: _r);
    return (a == null || r == null)
        ? null
        : Tokens(accessToken: a, refreshToken: r);
  }

  @override
  Future<void> save(Tokens t) async {
    await _s.write(key: _a, value: t.accessToken);
    await _s.write(key: _r, value: t.refreshToken);
  }

  @override
  Future<void> clear() async {
    await _s.delete(key: _a);
    await _s.delete(key: _r);
  }
}

/// For tests only.
class MemoryTokenStore implements TokenStore {
  Tokens? _t;
  @override
  Future<Tokens?> read() async => _t;
  @override
  Future<void> save(Tokens t) async => _t = t;
  @override
  Future<void> clear() async => _t = null;
}
