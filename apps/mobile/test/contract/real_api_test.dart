@Timeout(Duration(minutes: 3))
library;

import 'dart:math';

import 'package:dio/dio.dart';
import 'package:doctorconnect/core/api_client.dart';
import 'package:doctorconnect/core/token_store.dart';
import 'package:doctorconnect/data/models.dart';
import 'package:doctorconnect/data/repositories.dart';
import 'package:doctorconnect/features/payment/checkout.dart';
import 'package:flutter_test/flutter_test.dart';

/// These tests run the REAL app code (API client, repositories, models, payment flow) against the REAL API and a real
/// database, so a mismatch between the app and the server shows up here rather than on a phone.
///
/// They need the end-to-end API harness running: `node tool/contract.mjs` starts it, runs these tests, and stops it.
/// Without it they are skipped (the unit and widget suites still run).
const base = String.fromEnvironment('CONTRACT_API');
final skip =
    base.isEmpty ? 'set CONTRACT_API (use `node tool/contract.mjs`)' : null;

final control = Dio(BaseOptions(
    baseUrl: base.isEmpty ? 'http://unused' : base,
    validateStatus: (_) => true));
final rnd = Random.secure();
String tag() => List.generate(
    6, (_) => 'abcdefghijklmnopqrstuvwxyz0123456789'[rnd.nextInt(36)]).join();

class Session {
  Session(this.api, this.tokens, this.auth);
  final ApiClient api;
  final MemoryTokenStore tokens;
  final AuthRepository auth;
  late final doctors = DoctorRepository(api);
  late final appointments = AppointmentRepository(api);
  late final payments = PaymentRepository(api);
  late final family = FamilyRepository(api);
}

Session newSession({void Function()? onSignedOut}) {
  final tokens = MemoryTokenStore();
  final api = ApiClient(
      baseUrl: '$base/api/v1', tokens: tokens, onSignedOut: onSignedOut);
  return Session(api, tokens, AuthRepository(api, tokens));
}

/// Signs a brand-new patient in the way the app does: a mobile number and the code the SMS provider captured.
Future<(Session, User)> signedInPatient(
    {String name = 'Contract Patient'}) async {
  final s = newSession();
  final phone = '9${List.generate(9, (_) => rnd.nextInt(10)).join()}';
  await s.auth.requestOtp('+91$phone');
  final code = (await control.get<Map<String, dynamic>>('/__e2e/otp',
          queryParameters: {'target': '+91$phone'}))
      .data!['code'] as String;
  final user =
      await s.auth.verifyOtp(phone: '+91$phone', code: code, fullName: name);
  return (s, user);
}

Future<Map<String, dynamic>> seedDoctor(
        {String? name, int feeRupees = 500, String mode = 'INSTANT'}) async =>
    (await control.post<Map<String, dynamic>>('/__e2e/seed/doctor', data: {
      'name': name ?? 'Dr. Contract ${tag()}',
      'feeRupees': feeRupees,
      'bookingMode': mode
    }))
        .data!;

Future<Slot> firstSlot(Session s, String doctorId,
    {String mode = 'IN_PERSON', int skip = 0}) async {
  final slots = (await s.doctors.slots(doctorId,
          date: DateTime.now()
              .toUtc()
              .add(const Duration(minutes: 330))
              .toIso8601String()
              .substring(0, 10),
          days: 7))
      .where((x) => x.mode == mode)
      .toList();
  expect(slots, isNotEmpty);
  return slots[skip];
}

Future<Appointment> bookFirst(Session s, Map<String, dynamic> doc,
    {String pay = 'PAY_AT_CLINIC',
    String? key,
    int skip = 0,
    String? dependentId}) async {
  final d = await s.doctors.doctor(doc['doctorId'] as String);
  final slot = await firstSlot(s, d.id, skip: skip);
  return s.appointments.book(
      doctorId: d.id,
      clinicId: slot.clinicId,
      startsAt: slot.startsAt,
      mode: 'IN_PERSON',
      paymentMode: pay,
      idempotencyKey: key ?? newIdempotencyKey(),
      dependentId: dependentId);
}

void main() {
  group('signing in and the session', () {
    test(
        'a code by SMS signs a new patient in, the session is restored, and the user comes from the real API',
        () async {
      final (s, user) = await signedInPatient(name: 'Asha Contract');
      expect(user.role, 'PATIENT');
      expect(user.fullName, 'Asha Contract');
      final restored = await s.auth.restore();
      expect(restored!.id, user.id);
    }, skip: skip);

    test(
        'a wrong code is refused with a readable reason, and nothing is stored',
        () async {
      final s = newSession();
      final phone = '9${List.generate(9, (_) => rnd.nextInt(10)).join()}';
      await s.auth.requestOtp('+91$phone');
      await expectLater(
          s.auth.verifyOtp(phone: '+91$phone', code: '000000'),
          throwsA(isA<ApiException>()
              .having((e) => e.status, 'status', anyOf(400, 401))));
      expect(await s.tokens.read(), isNull);
    }, skip: skip);

    test(
        'an expired access token is refreshed transparently, and the rotated refresh token replaces the old one',
        () async {
      final (s, _) = await signedInPatient();
      final before = (await s.tokens.read())!;
      await s.tokens.save(Tokens(
          accessToken: 'not-a-real-token', refreshToken: before.refreshToken));
      expect(await s.appointments.list(statuses: ['CONFIRMED']),
          isA<Paged<Appointment>>());
      final after = (await s.tokens.read())!;
      expect(after.refreshToken, isNot(before.refreshToken));
      expect(after.accessToken, isNot('not-a-real-token'));
    }, skip: skip);

    test(
        'several requests failing together share ONE refresh: the single use of a rotated token keeps the session alive',
        () async {
      var signedOut = 0;
      final tokens = MemoryTokenStore();
      final api = ApiClient(
          baseUrl: '$base/api/v1',
          tokens: tokens,
          onSignedOut: () => signedOut++);
      final auth = AuthRepository(api, tokens);
      final phone = '9${List.generate(9, (_) => rnd.nextInt(10)).join()}';
      await auth.requestOtp('+91$phone');
      final code = (await control.get<Map<String, dynamic>>('/__e2e/otp',
              queryParameters: {'target': '+91$phone'}))
          .data!['code'] as String;
      await auth.verifyOtp(phone: '+91$phone', code: code);
      final t = (await tokens.read())!;
      await tokens
          .save(Tokens(accessToken: 'garbage', refreshToken: t.refreshToken));
      final results = await Future.wait([
        for (var i = 0; i < 4; i++)
          AppointmentRepository(api).list(statuses: ['CONFIRMED'])
      ]);
      expect(results, hasLength(4));
      expect(signedOut, 0);
      expect(await auth.restore(), isNotNull);
    }, skip: skip);

    test(
        'a refresh token used twice (a stolen copy) ends the whole session, and the app signs the person out',
        () async {
      var signedOut = 0;
      final (s, _) = await signedInPatient();
      final stolen = (await s.tokens.read())!.refreshToken;
      await s.tokens.save(Tokens(accessToken: 'garbage', refreshToken: stolen));
      await s.appointments.list(
          statuses: ['CONFIRMED']); // legitimate refresh: rotates the token
      // An attacker (or a second device) replays the old refresh token:
      final thief = ApiClient(
          baseUrl: '$base/api/v1',
          tokens: MemoryTokenStore()
            ..save(Tokens(accessToken: 'garbage', refreshToken: stolen)),
          onSignedOut: () => signedOut++);
      await expectLater(
          AppointmentRepository(thief).list(statuses: ['CONFIRMED']),
          throwsA(isA<ApiException>()));
      expect(signedOut, 1);
      // The reuse revoked the whole family, so the legitimate session ends as well.
      await s.tokens.save(Tokens(
          accessToken: 'garbage',
          refreshToken: (await s.tokens.read())!.refreshToken));
      await expectLater(s.appointments.list(statuses: ['CONFIRMED']),
          throwsA(isA<ApiException>().having((e) => e.status, 'status', 401)));
    }, skip: skip);

    test('signing out revokes the session on the server', () async {
      final (s, _) = await signedInPatient();
      final token = (await s.tokens.read())!;
      await s.auth.signOut();
      expect(await s.tokens.read(), isNull);
      final again = newSession();
      await again.tokens.save(token);
      expect(
          await again.auth.restore(), isNull); // the old tokens no longer work
    }, skip: skip);
  });

  group('finding a doctor', () {
    test('search, profile and slots parse the real responses', () async {
      final doc = await seedDoctor(name: 'Dr. Searchable ${tag()}');
      final s = newSession();
      final found = await s.doctors.search(q: doc['name'] as String);
      expect(found.items.map((d) => d.id), contains(doc['doctorId']));
      final d = await s.doctors.doctor(doc['doctorId'] as String);
      expect(d.consultationFeePaise, 50000);
      expect(d.clinics, isNotEmpty);
      expect(d.rating, isNull); // no rating is ever invented
      final slots = await s.doctors.slots(d.id,
          date: DateTime.now().toUtc().toIso8601String().substring(0, 10));
      expect(slots, isNotEmpty);
      expect(slots.first.startsAt.isUtc, isTrue);
      expect((await s.doctors.specializations()).map((x) => x.slug),
          contains('general-physician'));
    }, skip: skip);

    test('an unknown doctor, and a malformed id, are plain 404s', () async {
      final s = newSession();
      await expectLater(
          s.doctors.doctor('00000000-0000-4000-8000-000000000000'),
          throwsA(isA<ApiException>()
              .having((e) => e.isNotFound, 'isNotFound', true)));
      await expectLater(
          s.doctors.doctor('not-a-real-id'),
          throwsA(isA<ApiException>()
              .having((e) => e.isNotFound, 'isNotFound', true)));
    }, skip: skip);
  });

  group('booking', () {
    test(
        'books once; the SAME key returns the SAME appointment, a different key cannot take the slot',
        () async {
      final doc = await seedDoctor();
      final (a, _) = await signedInPatient();
      final (b, _) = await signedInPatient();
      final key = newIdempotencyKey();
      final d = await a.doctors.doctor(doc['doctorId'] as String);
      final slot = await firstSlot(a, d.id);
      Future<Appointment> attempt() => a.appointments.book(
          doctorId: d.id,
          clinicId: slot.clinicId,
          startsAt: slot.startsAt,
          mode: 'IN_PERSON',
          paymentMode: 'PAY_AT_CLINIC',
          idempotencyKey: key);
      final first = await attempt();
      final replay = await attempt(); // a retry repeats the very same request
      expect(replay.id, first.id);
      expect(first.status, 'CONFIRMED');
      await expectLater(
          b.appointments.book(
              doctorId: d.id,
              clinicId: slot.clinicId,
              startsAt: slot.startsAt,
              mode: 'IN_PERSON',
              paymentMode: 'PAY_AT_CLINIC',
              idempotencyKey: newIdempotencyKey()),
          throwsA(isA<ApiException>()
              .having((e) => e.code, 'code', 'SLOT_UNAVAILABLE')));
      // The same key with a DIFFERENT request is refused rather than quietly booking something else.
      await expectLater(
          a.appointments.book(
              doctorId: d.id,
              clinicId: slot.clinicId,
              startsAt: slot.startsAt.add(const Duration(minutes: 15)),
              mode: 'IN_PERSON',
              paymentMode: 'PAY_AT_CLINIC',
              idempotencyKey: key),
          throwsA(isA<ApiException>()
              .having((e) => e.code, 'code', 'IDEMPOTENCY_KEY_REUSED')));
      expect((await a.appointments.get(first.id)).id, first.id);
      expect(
          (await a.appointments.list(statuses: ['CONFIRMED']))
              .items
              .map((x) => x.id),
          contains(first.id));
      await expectLater(
          b.appointments.get(first.id),
          throwsA(isA<ApiException>().having((e) => e.isNotFound, 'isNotFound',
              true))); // someone else's looks missing
    }, skip: skip);

    test('twenty phones racing for one slot: exactly one wins', () async {
      final doc = await seedDoctor();
      final people =
          await Future.wait(List.generate(20, (_) => signedInPatient()));
      final d = await newSession().doctors.doctor(doc['doctorId'] as String);
      final slot = await firstSlot(people.first.$1, d.id);
      final results = await Future.wait(people.map((p) => p.$1.appointments
          .book(
              doctorId: d.id,
              clinicId: slot.clinicId,
              startsAt: slot.startsAt,
              mode: 'IN_PERSON',
              paymentMode: 'PAY_AT_CLINIC',
              idempotencyKey: newIdempotencyKey())
          .then<Object>((a) => a, onError: (Object e) => e)));
      expect(results.whereType<Appointment>(), hasLength(1));
      expect(results.whereType<ApiException>().map((e) => e.code).toSet(),
          {'SLOT_UNAVAILABLE'});
    }, skip: skip);

    test('cancelling and rescheduling work through the real engine', () async {
      final doc = await seedDoctor();
      final (s, _) = await signedInPatient();
      final a = await bookFirst(s, doc);
      final d = await s.doctors.doctor(doc['doctorId'] as String);
      final other = await firstSlot(s, d.id, skip: 3);
      final moved = await s.appointments.reschedule(a.id,
          startsAt: other.startsAt,
          clinicId: other.clinicId,
          idempotencyKey: newIdempotencyKey());
      expect(moved.startsAt, other.startsAt);
      expect(moved.rescheduleCount, 1);
      final cancelled =
          await s.appointments.cancel(a.id, reason: 'plans changed');
      expect(cancelled.status, 'CANCELLED');
      expect(cancelled.actions.cancel, isFalse);
    }, skip: skip);

    test('a request-mode doctor leaves the booking awaiting approval',
        () async {
      final doc = await seedDoctor(mode: 'REQUEST');
      final (s, _) = await signedInPatient();
      expect((await bookFirst(s, doc)).status, 'PENDING_APPROVAL');
    }, skip: skip);

    test(
        'online consultations are refused while the switch is off, in the app\'s own words',
        () async {
      final doc = await seedDoctor();
      final (s, _) = await signedInPatient();
      final d = await s.doctors.doctor(doc['doctorId'] as String);
      expect(d.offersOnline,
          isFalse); // the harness runs with online consultations off
      await expectLater(
        s.appointments.book(
            doctorId: d.id,
            clinicId: d.clinic.id,
            startsAt: DateTime.now().toUtc().add(const Duration(days: 2)),
            mode: 'ONLINE',
            paymentMode: 'ONLINE',
            idempotencyKey: newIdempotencyKey()),
        throwsA(isA<ApiException>()
            .having((e) => e.code, 'code', 'MODE_NOT_OFFERED')),
      );
    }, skip: skip);
  });

  group('paying', () {
    test(
        'pay now through the development gateway: confirmed by the server, then the doctor cancels and the refund appears',
        () async {
      final doc = await seedDoctor(feeRupees: 600);
      final (s, _) = await signedInPatient();
      final a = await bookFirst(s, doc, pay: 'ONLINE');
      expect(a.status, 'PENDING_PAYMENT');
      expect(a.feePaise, 60000);
      expect(a.holdExpiresAt, isNotNull);

      expect(
          await runPayment(
              payments: s.payments,
              launcher: UnsupportedCheckout(),
              appointmentId: a.id,
              allowTestGateway: true),
          PayOutcome.confirmed);
      expect((await s.appointments.get(a.id)).status, 'CONFIRMED');
      final paid = await s.payments.status(a.id);
      expect(paid.paidPaise, 60000);

      // The doctor cancels from their own session; the background jobs pay the refund.
      final dr = newSession();
      final login = (await control.post<Map<String, dynamic>>(
              '/api/v1/auth/login',
              data: {'email': doc['email'], 'password': doc['password']}))
          .data!['data'] as Map<String, dynamic>;
      final t = login['tokens'] as Map<String, dynamic>;
      await dr.tokens.save(Tokens(
          accessToken: t['accessToken'] as String,
          refreshToken: t['refreshToken'] as String));
      await dr.api
          .post('/appointments/${a.id}/cancel', {'reason': 'Emergency'});

      PaymentView? v;
      for (var i = 0; i < 40; i++) {
        v = await s.payments.status(a.id);
        if (v.refunds.any((r) => r.status == 'PROCESSED')) break;
        await Future<void>.delayed(const Duration(milliseconds: 500));
      }
      expect(v!.refunds.single.amountPaise, 60000);
      expect(v.refunds.single.status, 'PROCESSED');
    }, skip: skip);

    test(
        'a payment the phone makes up is refused: a forged signature never confirms anything',
        () async {
      final doc = await seedDoctor();
      final (s, _) = await signedInPatient();
      final a = await bookFirst(s, doc, pay: 'ONLINE');
      final order = await s.payments.createOrder(a.id);
      await expectLater(
          s.payments.verify(
              orderId: order.orderId,
              paymentId: 'pay_made_up',
              signature: 'f' * 64),
          throwsA(isA<ApiException>()
              .having((e) => e.code, 'code', 'INVALID_SIGNATURE')));
      expect((await s.appointments.get(a.id)).status, 'PENDING_PAYMENT');
    }, skip: skip);

    test(
        'asking for an order twice returns the same order, and the amount is the server\'s',
        () async {
      final doc = await seedDoctor(feeRupees: 750);
      final (s, _) = await signedInPatient();
      final a = await bookFirst(s, doc, pay: 'ONLINE');
      final o1 = await s.payments.createOrder(a.id),
          o2 = await s.payments.createOrder(a.id);
      expect(o2.orderId, o1.orderId);
      expect(o1.amountPaise, 75000);
      expect(o1.provider, 'MOCK');
    }, skip: skip);
  });

  group('family', () {
    test(
        'adds a member, books for them (the server says who it is for), and cannot remove them while booked',
        () async {
      final doc = await seedDoctor();
      final (s, _) = await signedInPatient();
      final kid = await s.family.add(
          fullName: 'Little Contract',
          relationship: 'CHILD',
          dob: '2018-05-01');
      expect((await s.family.list()).map((d) => d.fullName),
          contains('Little Contract'));
      final a = await bookFirst(s, doc, dependentId: kid.id);
      expect(a.bookedFor!.name, 'Little Contract');
      await expectLater(
          s.family.remove(kid.id),
          throwsA(isA<ApiException>()
              .having((e) => e.code, 'code', 'HAS_UPCOMING_APPOINTMENTS')));
      await s.appointments.cancel(a.id);
      await s.family.remove(kid.id);
      expect((await s.family.list()).where((d) => d.id == kid.id), isEmpty);
    }, skip: skip);

    test('another patient\'s family member cannot be booked for or removed',
        () async {
      final doc = await seedDoctor();
      final (a, _) = await signedInPatient();
      final (b, _) = await signedInPatient();
      final kid =
          await a.family.add(fullName: 'Private Person', relationship: 'CHILD');
      await expectLater(
          bookFirst(b, doc, dependentId: kid.id),
          throwsA(isA<ApiException>()
              .having((e) => e.isNotFound, 'isNotFound', true)));
      await expectLater(
          b.family.remove(kid.id),
          throwsA(isA<ApiException>()
              .having((e) => e.isNotFound, 'isNotFound', true)));
    }, skip: skip);
  });

  group('what the app must never be able to do', () {
    test('a signed-out device cannot read appointments, payments or family',
        () async {
      final s = newSession();
      for (final f in [
        () => s.appointments.list(statuses: ['CONFIRMED']),
        () => s.family.list(),
        () => s.payments.createOrder('00000000-0000-4000-8000-000000000000')
      ]) {
        await expectLater(
            f(),
            throwsA(
                isA<ApiException>().having((e) => e.status, 'status', 401)));
      }
    }, skip: skip);

    test('a patient session cannot reach doctor or admin endpoints', () async {
      final (s, _) = await signedInPatient();
      for (final path in [
        '/admin/overview',
        '/admin/refunds',
        '/payments/earnings'
      ]) {
        await expectLater(s.api.get(path),
            throwsA(isA<ApiException>().having((e) => e.status, 'status', 403)),
            reason: path);
      }
    }, skip: skip);
  });
}
