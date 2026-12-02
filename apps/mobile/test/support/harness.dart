import 'dart:io';
import 'package:flutter/services.dart';
import 'package:doctorconnect/app.dart';
import 'package:doctorconnect/core/token_store.dart';
import 'package:doctorconnect/features/payment/checkout.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/date_symbol_data_local.dart';

import 'fake_server.dart';

/// Ids that appear in the recorded fixtures.
String get doctorId => ((fixture('doctor')['data'] as Map)['id']) as String;
String get apptId =>
    (((fixture('appointments')['data'] as List).first as Map)['id']) as String;
Map<String, dynamic> get apptJson => Map<String, dynamic>.from(
    (fixture('appointments')['data'] as List).first as Map);
String get firstSlotKey =>
    'slot-${((fixture('slots')['data'] as List).first as Map)['startsAt']}';

/// A server that answers the calls the everyday screens make, with recorded real responses. Tests override what they care about.
FakeServer standardServer() {
  final s = FakeServer();
  s.reply('GET', '/users/me', ok(fixture('me')['data']));
  s.reply('GET', '/specializations', ok(fixture('specializations')['data']));
  s.reply(
      'GET',
      '/locations/localities',
      ok([
        {'locality': 'Sector 18', 'doctors': 1},
        {'locality': 'Sector 62', 'doctors': 1}
      ]));
  s.reply(
      'GET',
      '/doctors',
      ok(fixture('search')['data'],
          page: (fixture('search')['meta'] as Map)['page']
              as Map<String, dynamic>));
  s.reply('GET', '/doctors/$doctorId', ok(fixture('doctor')['data']));
  s.reply('GET', '/availability/doctors/$doctorId/slots',
      ok(fixture('slots')['data']));
  s.reply(
      'GET',
      '/appointments',
      ok(fixture('appointments')['data'],
          page: (fixture('appointments')['meta'] as Map)['page']
              as Map<String, dynamic>));
  s.reply('GET', '/appointments/$apptId', ok(apptJson));
  s.reply(
      'GET',
      '/payments/appointments/$apptId',
      ok({
        'appointmentId': apptId,
        'appointmentStatus': 'CONFIRMED',
        'payments': []
      }));
  // The recorded appointment belongs to a different doctor than the recorded profile; serve the same profile for both.
  final apptDoctor = (apptJson['doctor'] as Map)['id'] as String;
  s.reply(
      'GET',
      '/doctors/$apptDoctor',
      ok({
        ...(fixture('doctor')['data'] as Map<String, dynamic>),
        'id': apptDoctor
      }));
  s.reply('GET', '/availability/doctors/$apptDoctor/slots',
      ok(fixture('slots')['data']));
  s.reply('GET', '/users/me/dependents', ok([]));
  return s;
}

Future<void> settle(WidgetTester t, [int frames = 30]) async {
  for (var i = 0; i < frames; i++) {
    await t.pump(const Duration(milliseconds: 50));
  }
}

/// Starts the whole app against [server] and optionally opens [path].
Future<ProviderContainer> pumpApp(WidgetTester t, FakeServer server,
    {bool signedIn = true,
    String? path,
    CheckoutLauncher? checkout,
    MemoryTokenStore? tokens,
    Future<bool> Function(Uri)? launcher,
    Size size = const Size(400, 800),
    double textScale = 1}) async {
  await initializeDateFormatting();
  t.view.physicalSize = size * 2;
  t.view.devicePixelRatio = 2;
  t.platformDispatcher.textScaleFactorTestValue = textScale;
  addTearDown(() {
    t.view.resetPhysicalSize();
    t.view.resetDevicePixelRatio();
    t.platformDispatcher.clearTextScaleFactorTestValue();
  });
  await t.pumpWidget(ProviderScope(
      overrides: testOverrides(server,
          signedIn: signedIn, checkout: checkout, tokens: tokens, launcher: launcher),
      child: const DoctorConnectApp()));
  await settle(t);
  final container =
      ProviderScope.containerOf(t.element(find.byType(DoctorConnectApp)));
  if (path != null) {
    container.read(routerProvider).go(path);
    await settle(t);
  }
  return container;
}

/// The address of the screen the person is looking at, including screens opened with push.
String locationOf(ProviderContainer c) {
  final cfg = c.read(routerProvider).routerDelegate.currentConfiguration;
  final last = cfg.matches.isEmpty ? null : cfg.matches.last;
  return (last is ImperativeRouteMatch ? last.matches.uri : cfg.uri).toString();
}

/// Scrolls the widget into view first, as a person would, then taps it.
Future<void> tapVisible(WidgetTester t, Finder f) async {
  await t.ensureVisible(f);
  await t.pump();
  await t.tap(f);
}

const hindiFontFamily = 'NotoSansDevanagari';

/// Flutter tests draw every letter as a full-width square unless real fonts are loaded, which makes layout, large-text and
/// contrast checks meaningless. Roboto ships with the Flutter SDK; Noto Sans Devanagari ships with the app. Returns false
/// (and tests that need real widths skip) if Roboto cannot be found.
Future<bool> loadTestFonts() async {
  Future<void> add(String family, List<File> files) async {
    final loader = FontLoader(family);
    for (final f in files) {
      loader.addFont(Future.value(
          ByteData.sublistView(Uint8List.fromList(f.readAsBytesSync()))));
    }
    await loader.load();
  }

  await add(hindiFontFamily, [
    File('assets/fonts/NotoSansDevanagari-Regular.ttf'),
    File('assets/fonts/NotoSansDevanagari-Bold.ttf')
  ]);
  final root = Platform.environment['FLUTTER_ROOT'];
  if (root == null) return false;
  final dir = Directory('$root/bin/cache/artifacts/material_fonts');
  if (!dir.existsSync()) return false;
  // The SDK may spell these Roboto-Regular.ttf or roboto-regular.ttf, and Linux file names are case sensitive.
  final byName = {
    for (final f in dir.listSync().whereType<File>())
      f.uri.pathSegments.last.toLowerCase(): f
  };
  final files = [
    for (final n in ['regular', 'medium', 'bold'])
      if (byName['roboto-$n.ttf'] case final File f) f
  ];
  if (files.length != 3) return false;
  await add('Roboto', files);
  return true;
}
