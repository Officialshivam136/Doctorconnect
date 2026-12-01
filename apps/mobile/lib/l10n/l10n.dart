import 'dart:ui' show Locale;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'strings.g.dart';

/// Looks up wording. English is the fallback, and a missing key shows the key itself (a test fails the build first).
class AppStrings {
  const AppStrings(this.locale);
  final Locale locale;
  bool get isHindi => locale.languageCode == 'hi';

  String t(String key, [Map<String, Object?> vars = const {}]) {
    final raw = (isHindi ? stringsHi[key] : null) ?? stringsEn[key] ?? key;
    if (vars.isEmpty) return raw;
    return raw.replaceAllMapped(RegExp(r'\{(\w+)\}'),
        (m) => vars.containsKey(m[1]) ? '${vars[m[1]]}' : m[0]!);
  }
}

abstract class LocaleStore {
  Future<String?> read();
  Future<void> write(String code);
}

class SecureLocaleStore implements LocaleStore {
  SecureLocaleStore([FlutterSecureStorage? s])
      : _s = s ?? const FlutterSecureStorage();
  final FlutterSecureStorage _s;
  @override
  Future<String?> read() => _s.read(key: 'dc_locale');
  @override
  Future<void> write(String code) => _s.write(key: 'dc_locale', value: code);
}

class MemoryLocaleStore implements LocaleStore {
  String? v;
  @override
  Future<String?> read() async => v;
  @override
  Future<void> write(String code) async => v = code;
}

final localeStoreProvider = Provider<LocaleStore>((ref) => SecureLocaleStore());

class LocaleController extends Notifier<Locale> {
  @override
  Locale build() {
    ref.read(localeStoreProvider).read().then((c) {
      if (c == 'hi' || c == 'en') state = Locale(c!);
    }).catchError((_) {});
    return const Locale('en');
  }

  void set(String code) {
    state = Locale(code == 'hi' ? 'hi' : 'en');
    ref.read(localeStoreProvider).write(state.languageCode).catchError((_) {});
  }
}

final localeProvider =
    NotifierProvider<LocaleController, Locale>(LocaleController.new);
final stringsProvider =
    Provider<AppStrings>((ref) => AppStrings(ref.watch(localeProvider)));
