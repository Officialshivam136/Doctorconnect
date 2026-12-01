import 'package:flutter/foundation.dart';

/// Where the app talks to. Set with `--dart-define=API_BASE_URL=https://api.example.com/api/v1`.
///
/// A release build refuses to start without an https address: patient data must never travel over plain HTTP.
/// Debug builds fall back to the local development server (the Android emulator reaches the host as 10.0.2.2).
class AppConfig {
  AppConfig._();

  static const String _fromEnv = String.fromEnvironment('API_BASE_URL');

  static String apiBaseUrl() => resolve(_fromEnv,
      release: kReleaseMode, platform: defaultTargetPlatform, web: kIsWeb);

  /// Pure so it can be tested: the rules do not depend on the build mode of the test runner.
  static String resolve(String configured,
      {required bool release,
      required TargetPlatform platform,
      bool web = false}) {
    if (configured.isNotEmpty) {
      final uri = Uri.tryParse(configured);
      if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
        throw StateError('API_BASE_URL is not a valid address: $configured');
      }
      if (release && uri.scheme != 'https') {
        throw StateError(
            'Release builds require an https API_BASE_URL (got ${uri.scheme}).');
      }
      return configured.endsWith('/')
          ? configured.substring(0, configured.length - 1)
          : configured;
    }
    if (release) {
      throw StateError('API_BASE_URL must be set for release builds.');
    }
    final host =
        (!web && platform == TargetPlatform.android) ? '10.0.2.2' : 'localhost';
    return 'http://$host:4000/api/v1';
  }
}
