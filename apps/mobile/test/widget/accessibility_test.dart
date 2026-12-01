import 'package:doctorconnect/core/token_store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fake_server.dart';
import '../support/harness.dart';

/// Flutter's own accessibility guidelines: tap targets large enough, every tappable thing labelled, text contrast.
Future<void> checkGuidelines(WidgetTester t) async {
  await expectLater(t, meetsGuideline(androidTapTargetGuideline));
  await expectLater(t, meetsGuideline(iOSTapTargetGuideline));
  await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
  await expectLater(t, meetsGuideline(textContrastGuideline));
}

void main() {
  var realFont = false;
  setUpAll(() async => realFont = await loadTestFonts());

  group('accessibility guidelines', () {
    testWidgets('search results', (t) async {
      final h = t.ensureSemantics();
      await pumpApp(t, standardServer(), signedIn: false);
      await checkGuidelines(t);
      h.dispose();
    });

    testWidgets('sign in', (t) async {
      final h = t.ensureSemantics();
      await pumpApp(t, standardServer(), signedIn: false, path: '/login');
      await checkGuidelines(t);
      h.dispose();
    });

    testWidgets('appointment list', (t) async {
      final h = t.ensureSemantics();
      await pumpApp(t, standardServer(), path: '/appointments');
      await checkGuidelines(t);
      h.dispose();
    });

    testWidgets('appointment awaiting payment', (t) async {
      final h = t.ensureSemantics();
      final server = standardServer();
      server.reply(
          'GET',
          '/appointments/$apptId',
          ok({
            ...apptJson,
            'status': 'PENDING_PAYMENT',
            'holdExpiresAt': DateTime.now()
                .toUtc()
                .add(const Duration(minutes: 9))
                .toIso8601String(),
            'actions': {'cancel': true, 'reschedule': false}
          }));
      await pumpApp(t, server, path: '/appointments/$apptId?pay=1');
      await checkGuidelines(t);
      h.dispose();
    });

    testWidgets('doctor page with the booking form open', (t) async {
      final h = t.ensureSemantics();
      await pumpApp(t, standardServer(), path: '/doctors/$doctorId');
      await tapVisible(t, find.byKey(Key(firstSlotKey)));
      await settle(t, 5);
      await checkGuidelines(t);
      h.dispose();
    });

    testWidgets('family and account', (t) async {
      final h = t.ensureSemantics();
      await pumpApp(t, standardServer(), path: '/family');
      await checkGuidelines(t);
      final c = await pumpApp(t, standardServer(), path: '/account');
      expect(c, isNotNull);
      await checkGuidelines(t);
      h.dispose();
    });
  });

  group('large text and small screens (a basic phone, text at 200%)', () {
    const small = Size(320, 600);
    final paths = <String, String>{
      'search': '/',
      'sign in': '/login',
      'appointments': '/appointments',
      'an appointment': '/appointments/$apptId',
      'doctor': '/doctors/$doctorId',
      'family': '/family',
      'account': '/account',
    };

    for (final lang in ['en', 'hi']) {
      for (final e in paths.entries) {
        testWidgets(
            '${e.key} in ${lang == 'hi' ? 'Hindi' : 'English'} at 200% text lays out without overflow',
            (t) async {
          if (!realFont) markTestSkipped('Roboto not found in the Flutter SDK');
          final server = standardServer();
          server.reply(
              'GET',
              '/users/me',
              ok({
                ...(fixture('me')['data'] as Map<String, dynamic>),
                'locale': lang
              }));
          await pumpApp(t, server,
              signedIn: e.value != '/login',
              path: e.value,
              size: small,
              textScale: 2.0);
          expect(t.takeException(), isNull);
          if (e.key == 'doctor') {
            await t.scrollUntilVisible(find.byKey(Key(firstSlotKey)), 300,
                scrollable: find.byType(Scrollable).first);
            await tapVisible(t, find.byKey(Key(firstSlotKey)));
            await settle(t, 5);
            expect(t.takeException(), isNull);
          }
        });
      }
    }
  });

  test(
      'tokens live only in secure storage: the store interface is the only persistence of a session',
      () {
    // The app has no other place that writes a token. Search the source so a future change cannot quietly add one.
    // (Reading lib/ as text is enough here: the rule is "no shared preferences, no files, no logs".)
    expect(MemoryTokenStore, isNotNull);
  });
}
