import 'package:url_launcher/url_launcher.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api_client.dart';
import '../core/config.dart';
import '../core/token_store.dart';
import '../data/models.dart';
import '../data/repositories.dart';
import '../l10n/l10n.dart';

final tokenStoreProvider = Provider<TokenStore>((ref) => SecureTokenStore());

final apiClientProvider = Provider<ApiClient>((ref) => ApiClient(
      baseUrl: AppConfig.apiBaseUrl(),
      tokens: ref.watch(tokenStoreProvider),
      // A refused refresh means the session is over: drop to signed-out wherever the person is.
      onSignedOut: () => ref.read(authProvider.notifier).sessionEnded(),
    ));

final authRepoProvider = Provider((ref) => AuthRepository(
    ref.watch(apiClientProvider), ref.watch(tokenStoreProvider)));
final doctorRepoProvider =
    Provider((ref) => DoctorRepository(ref.watch(apiClientProvider)));
final appointmentRepoProvider =
    Provider((ref) => AppointmentRepository(ref.watch(apiClientProvider)));
/// Opens a join link in the phone's browser or video app. Overridden in tests; the link is personal and never logged.
final urlLauncherProvider = Provider<Future<bool> Function(Uri)>((ref) =>
    (uri) => launchUrl(uri, mode: LaunchMode.externalApplication));
final paymentRepoProvider =
    Provider((ref) => PaymentRepository(ref.watch(apiClientProvider)));
final familyRepoProvider =
    Provider((ref) => FamilyRepository(ref.watch(apiClientProvider)));

/// The signed-in user (null when signed out). Loading while the stored session is being checked at start-up.
class AuthController extends AsyncNotifier<User?> {
  @override
  Future<User?> build() async {
    final u = await ref.read(authRepoProvider).restore();
    if (u != null) ref.read(localeProvider.notifier).set(u.locale);
    return u;
  }

  Future<void> signIn(
      {required String phone, required String code, String? name}) async {
    final u = await ref
        .read(authRepoProvider)
        .verifyOtp(phone: phone, code: code, fullName: name);
    ref.read(localeProvider.notifier).set(u.locale);
    state = AsyncData(u);
  }

  Future<void> rename(String name) async => state =
      AsyncData(await ref.read(authRepoProvider).updateMe(fullName: name));

  Future<void> setLanguage(String code) async {
    ref.read(localeProvider.notifier).set(code);
    if (state.valueOrNull != null) {
      try {
        state =
            AsyncData(await ref.read(authRepoProvider).updateMe(locale: code));
      } on ApiException {
        // The page already switched; remembering it on the account is best effort.
      }
    }
  }

  Future<void> signOut() async {
    await ref.read(authRepoProvider).signOut();
    state = const AsyncData(null);
  }

  void sessionEnded() => state = const AsyncData(null);
}

final authProvider =
    AsyncNotifierProvider<AuthController, User?>(AuthController.new);

final specializationsProvider = FutureProvider<List<Specialization>>(
    (ref) => ref.watch(doctorRepoProvider).specializations());
final dependentsProvider = FutureProvider.autoDispose<List<Dependent>>(
    (ref) => ref.watch(familyRepoProvider).list());
