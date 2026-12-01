import 'dart:io';

import 'package:doctorconnect/core/api_client.dart';
import 'package:doctorconnect/core/config.dart';
import 'package:doctorconnect/core/format.dart';
import 'package:doctorconnect/core/token_store.dart';
import 'package:doctorconnect/l10n/l10n.dart';
import 'package:doctorconnect/l10n/strings.g.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';

import '../support/fake_server.dart';

void main() {
  setUpAll(() async => initializeDateFormatting());

  group('money', () {
    test('formats paise with Indian digit grouping and no needless decimals',
        () {
      expect(rupees(50000), '₹500');
      expect(rupees(123456), '₹1,234.56');
      expect(rupees(10000000), '₹1,00,000');
      expect(rupees(0), '₹0');
      expect(rupees(5), '₹0.05');
      expect(rupees(99999999), '₹9,99,999.99');
    });

    test('parses typed rupees to paise exactly, never through floating point',
        () {
      expect(toPaise('500'), 50000);
      expect(toPaise('499.5'), 49950);
      expect(toPaise('19.99'), 1999);
      expect(toPaise(' 12 '), 1200);
      for (final bad in [
        '',
        'abc',
        '-5',
        '1,000',
        '1e3',
        '12345678',
        '5.',
        '1.005'
      ]) {
        expect(toPaise(bad), isNull, reason: bad);
      }
    });
  });

  group('dates', () {
    test('shows Indian clinic times exactly, whatever the phone is set to', () {
      final t = DateTime.utc(2026, 12, 3, 5, 30);
      expect(formatDateTime(t, 'Asia/Kolkata', 'en'),
          contains(RegExp(r'11:00\s?am', caseSensitive: false)));
      expect(formatTime(t, 'Asia/Kolkata', 'en'),
          matches(RegExp(r'11:00\s?am', caseSensitive: false)));
    });

    test('says so when a clinic is in a zone the app cannot show exactly', () {
      expect(
          formatDateTime(
              DateTime.utc(2026, 12, 3, 5, 30), 'America/New_York', 'en'),
          contains('(America/New_York)'));
      expect(isShownExactly('Asia/Kolkata'), isTrue);
      expect(isShownExactly('America/New_York'), isFalse);
    });

    test(
        "works out today's date in India across midnight, and adds days across month ends",
        () {
      expect(todayIst(DateTime.utc(2026, 12, 3, 18, 29)), '2026-12-03');
      expect(todayIst(DateTime.utc(2026, 12, 3, 18, 31)), '2026-12-04');
      expect(addDays('2026-12-31', 1), '2027-01-01');
      expect(addDays('2028-02-28', 1), '2028-02-29');
      expect(addDays('2026-03-01', -1), '2026-02-28');
    });

    test('counts down and never goes negative', () {
      final now = DateTime.utc(2026, 1, 1);
      expect(secondsUntil(now.add(const Duration(minutes: 10)), now), 600);
      expect(secondsUntil(now.subtract(const Duration(minutes: 1)), now), 0);
      expect(mmss(75), '1:15');
    });

    test('labels days in Hindi differently from English', () {
      expect(formatDay('2026-12-03', 'en'), contains('Thu'));
      expect(formatDay('2026-12-03', 'hi'), isNot(contains('Thu')));
    });
  });

  group('configuration', () {
    test('a release build refuses to run without an https address', () {
      expect(
          () => AppConfig.resolve('',
              release: true, platform: TargetPlatform.android),
          throwsStateError);
      expect(
          () => AppConfig.resolve('http://api.example.com/api/v1',
              release: true, platform: TargetPlatform.android),
          throwsStateError);
      expect(
          AppConfig.resolve('https://api.example.com/api/v1/',
              release: true, platform: TargetPlatform.android),
          'https://api.example.com/api/v1');
    });

    test('rejects nonsense addresses', () {
      expect(
          () => AppConfig.resolve('not a url',
              release: false, platform: TargetPlatform.android),
          throwsStateError);
      expect(
          () => AppConfig.resolve('//x',
              release: false, platform: TargetPlatform.android),
          throwsStateError);
    });

    test(
        'debug builds default to the local server, reaching the host from the Android emulator as 10.0.2.2',
        () {
      expect(
          AppConfig.resolve('',
              release: false, platform: TargetPlatform.android),
          'http://10.0.2.2:4000/api/v1');
      expect(
          AppConfig.resolve('', release: false, platform: TargetPlatform.iOS),
          'http://localhost:4000/api/v1');
      expect(
          AppConfig.resolve('',
              release: false, platform: TargetPlatform.android, web: true),
          'http://localhost:4000/api/v1');
    });
  });

  group('translations', () {
    test('Hindi has exactly the same keys as English', () {
      expect(stringsHi.keys.toSet(), stringsEn.keys.toSet());
    });

    test('every Hindi string keeps the same {placeholders}', () {
      final re = RegExp(r'\{(\w+)\}');
      for (final k in stringsEn.keys) {
        expect(re.allMatches(stringsHi[k]!).map((m) => m[1]).toSet(),
            re.allMatches(stringsEn[k]!).map((m) => m[1]).toSet(),
            reason: k);
      }
    });

    test(
        'every wording key the code uses exists (so a typo cannot ship as a visible key)',
        () {
      final used = <String>{};
      final literal = RegExp(r"""\.t\(\s*['"]([a-zA-Z]+\.[a-zA-Z_]+)['"]""");
      final dynamicPrefix = RegExp(r"""\.t\(\s*['"]([a-zA-Z]+)\.\$""");
      final prefixes = <String>{};
      for (final f in Directory('lib')
          .listSync(recursive: true)
          .whereType<File>()
          .where((f) =>
              f.path.endsWith('.dart') && !f.path.endsWith('strings.g.dart'))) {
        final text = f.readAsStringSync();
        used.addAll(literal.allMatches(text).map((m) => m[1]!));
        prefixes.addAll(dynamicPrefix.allMatches(text).map((m) => m[1]!));
        used.addAll(RegExp(
                r"""['"]((?:err|pay|appt|mobile|book|search|slots|doctor|family|login|nav|common|home|account|footer|mode|status|rel|refund)\.[a-zA-Z_]+)['"]""")
            .allMatches(text)
            .map((m) => m[1]!));
      }
      expect(used, isNotEmpty);
      expect(used.where((k) => !stringsEn.containsKey(k)), isEmpty);
      // Dynamic keys (status.X, rel.X, refund.X) must exist for every value the API can send.
      for (final s in [
        'PENDING_PAYMENT',
        'PENDING_APPROVAL',
        'CONFIRMED',
        'CHECKED_IN',
        'IN_PROGRESS',
        'COMPLETED',
        'REJECTED',
        'CANCELLED',
        'EXPIRED',
        'NO_SHOW'
      ]) {
        expect(stringsEn['status.$s'], isNotNull, reason: s);
      }
      for (final s in ['PENDING', 'PROCESSED', 'FAILED']) {
        expect(stringsEn['refund.$s'], isNotNull, reason: s);
      }
      for (final s in ['SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER']) {
        expect(stringsEn['rel.$s'], isNotNull, reason: s);
      }
      expect(prefixes, isNotEmpty);
    });

    test(
        'substitutes variables and leaves unknown ones visible; unknown keys show the key',
        () {
      const en = AppStrings(Locale('en'));
      const hi = AppStrings(Locale('hi'));
      expect(en.t('appt.for', {'name': 'Asha'}), 'For Asha');
      expect(hi.t('appt.for', {'name': 'आशा'}), 'आशा के लिए');
      expect(en.t('appt.for'), 'For {name}');
      expect(en.t('no.such.key'), 'no.such.key');
    });

    test('makes no claim the product does not make', () {
      final all = stringsEn.values.join(' ').toLowerCase();
      for (final claim in [
        'abdm',
        'nabh',
        'guaranteed',
        'best doctor',
        '100% safe',
        'government approved'
      ]) {
        expect(all, isNot(contains(claim)), reason: claim);
      }
    });
  });

  group('API client', () {
    test(
        'unwraps the envelope, sends the bearer token, and reads page metadata',
        () async {
      final server = FakeServer()
        ..reply(
            'GET',
            '/appointments',
            ok([1, 2],
                page: {'page': 1, 'pageSize': 2, 'total': 5, 'totalPages': 3}));
      final tokens = MemoryTokenStore()
        ..save(const Tokens(accessToken: 'AAA', refreshToken: 'RRR'));
      final r = await clientFor(server, tokens)
          .getPage('/appointments', query: {'page': 1});
      expect(r.data, [1, 2]);
      expect(r.page!.totalPages, 3);
      expect(server.calls.single.headers['Authorization'], 'Bearer AAA');
    });

    test(
        'sends no Authorization header when signed out, and no cookies or CSRF concepts at all',
        () async {
      final server = FakeServer()..reply('GET', '/doctors', ok([]));
      await clientFor(server, MemoryTokenStore()).get('/doctors');
      expect(server.calls.single.headers.containsKey('Authorization'), isFalse);
      expect(server.calls.single.headers.keys.map((k) => k.toLowerCase()),
          isNot(contains('cookie')));
    });

    test('refreshes once on 401 and retries with the new token', () async {
      final server = FakeServer();
      var n = 0;
      server.on(
          'GET',
          '/appointments',
          (o) => o.headers['Authorization'] == 'Bearer NEW'
              ? ok({'ok': 1})
              : failure(401, 'UNAUTHENTICATED'));
      server.on('POST', '/auth/refresh', (o) {
        n++;
        expect((o.data as Map)['refreshToken'], 'RRR');
        return ok({
          'user': {},
          'tokens': {
            'accessToken': 'NEW',
            'refreshToken': 'RRR2',
            'expiresIn': 900
          }
        });
      });
      final tokens = MemoryTokenStore()
        ..save(const Tokens(accessToken: 'OLD', refreshToken: 'RRR'));
      expect(await clientFor(server, tokens).get('/appointments'), {'ok': 1});
      expect(n, 1);
      expect((await tokens.read())!.refreshToken,
          'RRR2'); // the rotated token is stored
    });

    test(
        'several requests failing at once share ONE refresh (a second use of a rotated token would end the session)',
        () async {
      final server = FakeServer()..latency = const Duration(milliseconds: 20);
      var refreshes = 0;
      server.on(
          'GET',
          '/a',
          (o) => o.headers['Authorization'] == 'Bearer NEW'
              ? ok(1)
              : failure(401, 'UNAUTHENTICATED'));
      server.on(
          'GET',
          '/b',
          (o) => o.headers['Authorization'] == 'Bearer NEW'
              ? ok(2)
              : failure(401, 'UNAUTHENTICATED'));
      server.on(
          'GET',
          '/c',
          (o) => o.headers['Authorization'] == 'Bearer NEW'
              ? ok(3)
              : failure(401, 'UNAUTHENTICATED'));
      server.on('POST', '/auth/refresh', (o) {
        refreshes++;
        return ok({
          'tokens': {'accessToken': 'NEW', 'refreshToken': 'R2'}
        });
      });
      final c = clientFor(
          server,
          MemoryTokenStore()
            ..save(const Tokens(accessToken: 'OLD', refreshToken: 'R1')));
      expect(await Future.wait([c.get('/a'), c.get('/b'), c.get('/c')]),
          [1, 2, 3]);
      expect(refreshes, 1);
    });

    test(
        'a refused refresh ends the session: tokens are wiped and the app is told',
        () async {
      final server = FakeServer()
        ..reply('GET', '/appointments', failure(401, 'UNAUTHENTICATED'))
        ..reply('POST', '/auth/refresh', failure(401, 'UNAUTHENTICATED'));
      final tokens = MemoryTokenStore()
        ..save(const Tokens(accessToken: 'OLD', refreshToken: 'R1'));
      var signedOut = 0;
      await expectLater(
          clientFor(server, tokens, onSignedOut: () => signedOut++)
              .get('/appointments'),
          throwsA(isA<ApiException>().having((e) => e.status, 'status', 401)));
      expect(signedOut, 1);
      expect(await tokens.read(), isNull);
    });

    test('a server error during refresh does NOT sign the person out',
        () async {
      final server = FakeServer()
        ..reply('GET', '/appointments', failure(401, 'UNAUTHENTICATED'))
        ..reply('POST', '/auth/refresh', failure(503, 'UNAVAILABLE'));
      final tokens = MemoryTokenStore()
        ..save(const Tokens(accessToken: 'OLD', refreshToken: 'R1'));
      var signedOut = 0;
      await expectLater(
          clientFor(server, tokens, onSignedOut: () => signedOut++)
              .get('/appointments'),
          throwsA(isA<ApiException>()));
      expect(signedOut, 0);
      expect(await tokens.read(), isNotNull);
    });

    test('never tries to refresh when the sign-in call itself is refused',
        () async {
      final server = FakeServer()
        ..reply('POST', '/auth/otp/verify',
            failure(401, 'INVALID_CODE', 'Wrong code'));
      await expectLater(
          clientFor(server, MemoryTokenStore()).post('/auth/otp/verify', {}),
          throwsA(isA<ApiException>()
              .having((e) => e.code, 'code', 'INVALID_CODE')));
      expect(server.callsTo('POST', '/auth/refresh'), isEmpty);
    });

    test(
        'turns a network failure into a typed error, and keeps the request id for support',
        () async {
      final down = FakeServer()
        ..routes['GET /doctors'] =
            (_) => throw const SocketException('offline');
      await expectLater(
          clientFor(down, MemoryTokenStore()).get('/doctors'),
          throwsA(isA<ApiException>()
              .having((e) => e.isNetwork, 'isNetwork', true)));
      final err = FakeServer()
        ..reply(
            'GET',
            '/doctors',
            FakeReply({
              'error': {'code': 'INTERNAL_ERROR', 'message': 'x'},
              'meta': {'requestId': 'req-9'}
            }, status: 500));
      await expectLater(
          clientFor(err, MemoryTokenStore()).get('/doctors'),
          throwsA(isA<ApiException>()
              .having((e) => e.requestId, 'requestId', 'req-9')));
    });

    test(
        'drops empty query values and sends an idempotency header only when asked',
        () async {
      final server = FakeServer()
        ..reply('GET', '/doctors', ok([]))
        ..reply('POST', '/appointments', ok({}));
      final c = clientFor(server, MemoryTokenStore());
      await c.get('/doctors', query: {'a': 'x', 'b': '', 'c': null, 'd': 0});
      expect(server.calls.last.queryParameters, {'a': 'x', 'd': '0'});
      await c.post('/appointments', {}, {'Idempotency-Key': 'k-12345678'});
      expect(server.calls.last.headers['Idempotency-Key'], 'k-12345678');
    });

    test('idempotency keys are unique, well-formed UUIDs the API accepts', () {
      final a = newIdempotencyKey(), b = newIdempotencyKey();
      expect(a, isNot(b));
      expect(
          a,
          matches(RegExp(
              r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')));
      expect(a, matches(RegExp(r'^[A-Za-z0-9_\-:.]{8,100}$')));
    });
  });
}
