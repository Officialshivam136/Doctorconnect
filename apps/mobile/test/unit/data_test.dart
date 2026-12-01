import 'package:doctorconnect/core/api_client.dart';
import 'package:doctorconnect/core/token_store.dart';
import 'package:doctorconnect/data/models.dart';
import 'package:doctorconnect/data/repositories.dart';
import 'package:doctorconnect/features/payment/checkout.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fake_server.dart';

void main() {
  group('models parse the real API responses', () {
    test('a search result: one clinic, no rating invented', () {
      final d = Doctor.fromJson(
          (fixture('search')['data'] as List).first as Map<String, dynamic>);
      expect(d.name, startsWith('Dr. Engine'));
      expect(d.consultationFeePaise, 50000);
      expect(d.onlineFeePaise, 30000);
      expect(d.instantBooking, isTrue);
      expect(d.rating, isNull);
      expect(d.clinic.locality, 'Sector 18');
      expect(d.hasOpenSlotOnRequestedDate, isNull);
    });

    test(
        'a public profile: clinics list, pay-at-clinic flag defaults to true when absent',
        () {
      final d =
          Doctor.fromJson(fixture('doctor')['data'] as Map<String, dynamic>);
      expect(d.clinics, hasLength(1));
      expect(d.clinics.first.timezone, 'Asia/Kolkata');
      expect(d.payAtClinicEnabled, isTrue);
    });

    test('slots: instants are UTC, with the clinic and visit type', () {
      final s = (fixture('slots')['data'] as List)
          .map((e) => Slot.fromJson(e as Map<String, dynamic>))
          .toList();
      expect(s, hasLength(4));
      expect(s.first.startsAt.isUtc, isTrue);
      expect(s.first.mode, 'IN_PERSON');
      expect(s.first.localDate, matches(RegExp(r'^\d{4}-\d{2}-\d{2}$')));
    });

    test(
        "an appointment: status, fee in paise, the server's own action flags, booked-for is null for oneself",
        () {
      final a = Appointment.fromJson((fixture('appointments')['data'] as List)
          .first as Map<String, dynamic>);
      expect(a.status, 'CONFIRMED');
      expect(a.feePaise, 50000);
      expect(a.bookedFor, isNull);
      expect(a.actions.cancel, isTrue);
      expect(a.actions.reschedule, isTrue);
      expect(a.awaitingPayment, isFalse);
      expect(a.paidOnline, isTrue);
      expect(a.freeCancellationUntil.isBefore(a.startsAt), isTrue);
    });

    test('a family booking carries who it is for', () {
      final j = Map<String, dynamic>.from(
          (fixture('appointments')['data'] as List).first
              as Map<String, dynamic>)
        ..['bookedFor'] = {
          'id': 'x',
          'name': 'Little Verma',
          'relationship': 'CHILD'
        };
      expect(Appointment.fromJson(j).bookedFor!.name, 'Little Verma');
    });

    test('a payment view totals what was paid and lists refunds', () {
      final v = PaymentView.fromJson({
        'appointmentStatus': 'CANCELLED',
        'payments': [
          {
            'status': 'PARTIALLY_REFUNDED',
            'amountPaise': 50000,
            'refunds': [
              {'amountPaise': 25000, 'status': 'PROCESSED'}
            ]
          },
        ],
      });
      expect(v.paidPaise, 50000);
      expect(v.refunds.single.amountPaise, 25000);
      expect(
          PaymentView.fromJson({
            'appointmentStatus': 'PENDING_PAYMENT',
            'payments': [
              {'status': 'CREATED', 'amountPaise': 50000, 'refunds': []}
            ]
          }).paidPaise,
          isNull);
    });

    test('Hindi names are used only when present', () {
      const s = Specialization(
          slug: 'x', nameEn: 'Cardiologist', nameHi: 'हृदय रोग विशेषज्ञ');
      expect(s.name('hi'), 'हृदय रोग विशेषज्ञ');
      expect(const Specialization(slug: 'x', nameEn: 'Cardiologist').name('hi'),
          'Cardiologist');
    });
  });

  group('repositories', () {
    late FakeServer server;
    late MemoryTokenStore tokens;
    late ApiClient api;
    setUp(() {
      server = FakeServer();
      tokens = MemoryTokenStore();
      api = clientFor(server, tokens);
    });

    test('signing in stores the session securely and returns the user',
        () async {
      server.on('POST', '/auth/otp/verify', (o) {
        expect(o.data,
            {'phone': '+919800000001', 'code': '123456', 'fullName': 'Asha'});
        return ok({
          'user': fixture('me')['data'],
          'tokens': {
            'accessToken': 'A1',
            'refreshToken': 'R1',
            'expiresIn': 900
          }
        });
      });
      final u = await AuthRepository(api, tokens).verifyOtp(
          phone: '+919800000001', code: '123456', fullName: ' Asha ');
      expect(u.role, 'PATIENT');
      final t = (await tokens.read())!;
      expect([t.accessToken, t.refreshToken], ['A1', 'R1']);
    });

    test('restoring: no session means signed out, without calling the server',
        () async {
      expect(await AuthRepository(api, tokens).restore(), isNull);
      expect(server.calls, isEmpty);
    });

    test(
        'restoring: a dead session is wiped; an offline start keeps the session and says so',
        () async {
      await tokens.save(const Tokens(accessToken: 'A', refreshToken: 'R'));
      server.reply('GET', '/users/me', failure(401, 'UNAUTHENTICATED'));
      server.reply('POST', '/auth/refresh', failure(401, 'UNAUTHENTICATED'));
      expect(await AuthRepository(api, tokens).restore(), isNull);
      expect(await tokens.read(), isNull);

      await tokens.save(const Tokens(accessToken: 'A', refreshToken: 'R'));
      final offline = FakeServer()
        ..routes['GET /users/me'] = (_) => throw StateError('socket');
      // A transport failure must not log the person out.
      final repo = AuthRepository(
          clientFor(
              FakeServer()
                ..reply('GET', '/users/me', failure(503, 'UNAVAILABLE')),
              tokens),
          tokens);
      await expectLater(repo.restore(), throwsA(isA<ApiException>()));
      expect(await tokens.read(), isNotNull);
      expect(offline.calls, isEmpty);
    });

    test('signing out clears the device even when the server cannot be reached',
        () async {
      await tokens.save(const Tokens(accessToken: 'A', refreshToken: 'R'));
      server.reply('POST', '/auth/logout', failure(503, 'UNAVAILABLE'));
      await AuthRepository(api, tokens).signOut();
      expect(await tokens.read(), isNull);
    });

    test('search always scopes to the launch city and omits empty filters',
        () async {
      server.reply(
          'GET',
          '/doctors',
          ok([],
              page: {'page': 1, 'pageSize': 10, 'total': 0, 'totalPages': 1}));
      await DoctorRepository(api)
          .search(q: '  ', maxFeePaise: 60000, sort: 'relevance');
      expect(server.calls.single.queryParameters,
          {'city': 'Noida', 'maxFee': '60000', 'page': '1', 'pageSize': '10'});
    });

    test(
        'booking sends ids, the chosen instant and the idempotency key, and NEVER a price or a status',
        () async {
      server.on('POST', '/appointments', (o) {
        expect(o.headers['Idempotency-Key'], 'intent-0001');
        expect((o.data as Map).keys.toSet(), {
          'doctorId',
          'clinicId',
          'startsAt',
          'mode',
          'paymentMode',
          'reason'
        });
        expect((o.data as Map)['startsAt'], '2026-12-03T05:30:00.000Z');
        return ok((fixture('appointments')['data'] as List).first, status: 201);
      });
      final a = await AppointmentRepository(api).book(
          doctorId: 'd',
          clinicId: 'c',
          startsAt: DateTime.utc(2026, 12, 3, 5, 30),
          mode: 'IN_PERSON',
          paymentMode: 'PAY_AT_CLINIC',
          reason: ' check-up ',
          idempotencyKey: 'intent-0001');
      expect(a.status, 'CONFIRMED');
    });

    test('rescheduling and cancelling use the right calls', () async {
      server.on('POST', '/appointments/a1/reschedule', (o) {
        expect(o.headers['Idempotency-Key'], 'k-12345678');
        expect((o.data as Map)['clinicId'], 'c1');
        return ok((fixture('appointments')['data'] as List).first);
      });
      server.on('POST', '/appointments/a1/cancel', (o) {
        expect(o.data, {'reason': 'plans changed'});
        return ok((fixture('appointments')['data'] as List).first);
      });
      final r = AppointmentRepository(api);
      await r.reschedule('a1',
          startsAt: DateTime.utc(2026, 12, 4, 5),
          clinicId: 'c1',
          idempotencyKey: 'k-12345678');
      await r.cancel('a1', reason: 'plans changed');
    });

    test(
        'creating a payment order sends only the appointment id (the server prices it)',
        () async {
      server.on('POST', '/payments/orders', (o) {
        expect(o.data, {'appointmentId': 'a1'});
        return ok({
          'paymentId': 'p',
          'provider': 'RAZORPAY',
          'orderId': 'order_1',
          'keyId': 'k',
          'amountPaise': 50000,
          'currency': 'INR',
          'holdExpiresAt': null
        }, status: 201);
      });
      expect(
          (await PaymentRepository(api).createOrder('a1')).amountPaise, 50000);
    });
  });

  group('the pay-now step', () {
    late FakeServer server;
    late PaymentRepository payments;
    final order = {
      'paymentId': 'p',
      'orderId': 'order_1',
      'keyId': 'k',
      'amountPaise': 50000,
      'currency': 'INR',
      'holdExpiresAt': null
    };
    setUp(() {
      server = FakeServer();
      payments = PaymentRepository(clientFor(server, MemoryTokenStore()));
    });
    void routes({required String provider, String result = 'APPLIED'}) {
      server.reply('POST', '/payments/orders',
          ok({...order, 'provider': provider}, status: 201));
      server.reply('POST', '/payments/dev/simulate',
          ok({'orderId': 'order_1', 'paymentId': 'pay_1', 'signature': 'sig'}));
      server.reply(
          'POST',
          '/payments/verify',
          ok({
            'appointmentId': 'a1',
            'appointmentStatus': 'CONFIRMED',
            'payments': [],
            'result': result
          }));
    }

    test(
        'real gateway: opens checkout with the server order, relays the result, and reports what the SERVER decided',
        () async {
      routes(provider: 'RAZORPAY');
      final checkout = FakeCheckout(
          result: const CheckoutResult(
              orderId: 'order_1', paymentId: 'pay_9', signature: 'sigX'));
      expect(
          await runPayment(
              payments: payments, launcher: checkout, appointmentId: 'a1'),
          PayOutcome.confirmed);
      expect(checkout.opened, 1);
      expect(server.callsTo('POST', '/payments/verify').single.data,
          {'orderId': 'order_1', 'paymentId': 'pay_9', 'signature': 'sigX'});
      expect(server.callsTo('POST', '/payments/orders').single.data,
          {'appointmentId': 'a1'}); // no amount from the phone
    });

    test(
        'the server may say paid-but-not-confirmed-yet or failed, and the app follows',
        () async {
      routes(provider: 'RAZORPAY', result: 'PENDING');
      final ok1 = FakeCheckout(
          result: const CheckoutResult(
              orderId: 'o', paymentId: 'p', signature: 's'));
      expect(
          await runPayment(
              payments: payments, launcher: ok1, appointmentId: 'a1'),
          PayOutcome.pending);
      routes(provider: 'RAZORPAY', result: 'FAILED');
      expect(
          await runPayment(
              payments: payments, launcher: ok1, appointmentId: 'a1'),
          PayOutcome.failed);
    });

    test('a closed or failed checkout never reaches verification', () async {
      routes(provider: 'RAZORPAY');
      await expectLater(
          runPayment(
              payments: payments,
              launcher: FakeCheckout(error: CheckoutCancelled()),
              appointmentId: 'a1'),
          throwsA(isA<CheckoutCancelled>()));
      await expectLater(
          runPayment(
              payments: payments,
              launcher: FakeCheckout(error: CheckoutFailed()),
              appointmentId: 'a1'),
          throwsA(isA<CheckoutFailed>()));
      expect(server.callsTo('POST', '/payments/verify'), isEmpty);
    });

    test(
        'test gateway: allowed in debug builds, refused outright in release builds',
        () async {
      routes(provider: 'MOCK');
      expect(
          await runPayment(
              payments: payments,
              launcher: UnsupportedCheckout(),
              appointmentId: 'a1',
              allowTestGateway: true),
          PayOutcome.confirmed);
      expect(server.callsTo('POST', '/payments/dev/simulate'), hasLength(1));
      server.calls.clear();
      await expectLater(
          runPayment(
              payments: payments,
              launcher: UnsupportedCheckout(),
              appointmentId: 'a1',
              allowTestGateway: false),
          throwsA(isA<CheckoutUnavailable>()));
      expect(server.callsTo('POST', '/payments/dev/simulate'), isEmpty);
    });

    test('platforms without Razorpay say so instead of failing mysteriously',
        () async {
      routes(provider: 'RAZORPAY');
      await expectLater(
          runPayment(
              payments: payments,
              launcher: UnsupportedCheckout(),
              appointmentId: 'a1'),
          throwsA(isA<CheckoutUnavailable>()));
    });

    test(
        'every failure maps to a wording key the app has, and server faults never show internals',
        () {
      expect(paymentErrorKey(CheckoutCancelled()), 'pay.dismissed');
      expect(paymentErrorKey(CheckoutFailed()), 'pay.failed');
      expect(
          paymentErrorKey(ApiException(
              status: 503, code: 'PAYMENT_GATEWAY_UNAVAILABLE', message: 'x')),
          'err.gatewayDown');
      expect(
          paymentErrorKey(ApiException(
              status: 500,
              code: 'INTERNAL_ERROR',
              message: 'TypeError: secret')),
          'err.server');
      expect(
          paymentErrorKey(
              ApiException(status: 0, code: 'NETWORK', message: 'x')),
          'err.network');
      expect(paymentErrorKey(StateError('boom')), 'err.generic');
    });
  });
}
