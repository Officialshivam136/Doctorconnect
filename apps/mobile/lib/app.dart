import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'features/account/account_screen.dart';
import 'features/appointments/appointment_detail_screen.dart';
import 'features/appointments/appointments_screen.dart';
import 'features/auth/login_screen.dart';
import 'features/family/family_screen.dart';
import 'features/search/doctor_screen.dart';
import 'features/search/search_screen.dart';
import 'l10n/l10n.dart';
import 'state/providers.dart';
import 'ui/common.dart';

/// Only same-app paths are followed after sign-in, never an address a link supplied.
String? safeNext(String? next) =>
    (next != null && RegExp(r'^/(?![/\\])').hasMatch(next)) ? next : null;

const _signedInOnly = ['/appointments', '/family', '/account'];

final routerProvider = Provider<GoRouter>((ref) {
  final refresh = ValueNotifier<int>(0);
  ref.listen(authProvider, (_, __) => refresh.value++);
  ref.onDispose(refresh.dispose);
  return GoRouter(
    initialLocation: '/',
    refreshListenable: refresh,
    redirect: (context, state) {
      final auth = ref.read(authProvider);
      if (auth.isLoading)
        return null; // still checking the stored session; the pages show a spinner meanwhile
      final signedIn = auth.valueOrNull != null;
      final path = state.uri.path;
      if (!signedIn && _signedInOnly.any(path.startsWith))
        return '/login?next=${Uri.encodeComponent(state.uri.toString())}';
      if (signedIn && path == '/login')
        return safeNext(state.uri.queryParameters['next']) ?? '/appointments';
      return null;
    },
    routes: [
      ShellRoute(
        builder: (context, state, child) =>
            HomeShell(location: state.uri.path, child: child),
        routes: [
          GoRoute(path: '/', builder: (_, __) => const SearchScreen()),
          GoRoute(
              path: '/appointments',
              builder: (_, __) => const AppointmentsScreen()),
          GoRoute(path: '/family', builder: (_, __) => const FamilyScreen()),
          GoRoute(path: '/account', builder: (_, __) => const AccountScreen()),
        ],
      ),
      GoRoute(
          path: '/doctors/:id',
          builder: (_, s) => DoctorScreen(doctorId: s.pathParameters['id']!)),
      GoRoute(
          path: '/appointments/:id',
          builder: (_, s) => AppointmentDetailScreen(
              appointmentId: s.pathParameters['id']!,
              justBooked: s.uri.queryParameters['pay'] == '1')),
      GoRoute(
          path: '/login',
          builder: (_, s) => LoginScreen(next: s.uri.queryParameters['next'])),
    ],
  );
});

class DoctorConnectApp extends ConsumerWidget {
  const DoctorConnectApp({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final locale = ref.watch(localeProvider);
    final s = ref.watch(stringsProvider);
    return MaterialApp.router(
      title: 'DoctorConnect',
      theme: buildTheme(),
      locale: locale,
      supportedLocales: const [Locale('en'), Locale('hi')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate
      ],
      routerConfig: ref.watch(routerProvider),
      builder: (context, child) =>
          Semantics(label: s.t('nav.main'), child: child),
    );
  }
}

/// Bottom navigation for the four everyday areas.
class HomeShell extends ConsumerWidget {
  const HomeShell({super.key, required this.location, required this.child});
  final String location;
  final Widget child;

  static const _tabs = ['/', '/appointments', '/family', '/account'];

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(stringsProvider);
    final index = _tabs
        .indexWhere((t) => t == '/' ? location == '/' : location.startsWith(t));
    return Scaffold(
      body: SafeArea(child: child),
      bottomNavigationBar: NavigationBar(
        selectedIndex: index < 0 ? 0 : index,
        onDestinationSelected: (i) => context.go(_tabs[i]),
        destinations: [
          NavigationDestination(
              icon: const Icon(Icons.search), label: s.t('mobile.navFind')),
          NavigationDestination(
              icon: const Icon(Icons.event_note),
              label: s.t('mobile.navAppointments')),
          NavigationDestination(
              icon: const Icon(Icons.group), label: s.t('nav.family')),
          NavigationDestination(
              icon: const Icon(Icons.person), label: s.t('mobile.navAccount')),
        ],
      ),
    );
  }
}
