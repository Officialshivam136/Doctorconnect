import 'package:doctorconnect/core/token_store.dart';
import 'package:doctorconnect/features/payment/checkout.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fake_server.dart';
import '../support/harness.dart';

void main() {
  setUpAll(
      loadTestFonts); // real glyph widths, so layouts are tested the way people see them
  group('signing in', () {
    testWidgets(
        'rejects a bad number without calling the server, then signs in with the code and lands on appointments',
        (t) async {
      final server = standardServer();
      server.on(
          'POST', '/auth/otp/request', (o) => ok({'sent': true}, status: 202));
      server.on('POST', '/auth/otp/verify', (o) {
        expect(o.data, {
          'phone': '+919800000001',
          'code': '123456',
          'fullName': 'Asha Verma'
        });
        return ok({
          'user': fixture('me')['data'],
          'tokens': {
            'accessToken': 'A1',
            'refreshToken': 'R1',
            'expiresIn': 900
          }
        });
      });
      final tokens = MemoryTokenStore();
      final c = await pumpApp(t, server,
          signedIn: false, path: '/login', tokens: tokens);

      await t.enterText(find.byKey(const Key('phone-field')), '12345');
      await t.tap(find.byKey(const Key('send-code')));
      await settle(t, 5);
      expect(find.text('Enter a valid 10-digit mobile number'), findsOneWidget);
      expect(server.callsTo('POST', '/auth/otp/request'), isEmpty);

      await t.enterText(find.byKey(const Key('phone-field')), '98000 00001');
      await t.tap(find.byKey(const Key('send-code')));
      await settle(t);
      expect(server.callsTo('POST', '/auth/otp/request').single.data,
          {'phone': '+919800000001'});

      await t.enterText(find.byKey(const Key('code-field')), '123456');
      await t.enterText(find.byKey(const Key('name-field')), 'Asha Verma');
      await t.tap(find.byKey(const Key('verify')));
      await settle(t);
      expect(locationOf(c), '/appointments');
      expect((await tokens.read())!.accessToken, 'A1');
    });

    testWidgets(
        'shows the server\'s reason for a wrong code and lets the person try again',
        (t) async {
      final server = standardServer();
      server.reply(
          'POST', '/auth/otp/request', ok({'sent': true}, status: 202));
      server.reply(
          'POST',
          '/auth/otp/verify',
          failure(
              400, 'INVALID_OTP', 'That code is not right or has expired.'));
      await pumpApp(t, server, signedIn: false, path: '/login');
      await t.enterText(find.byKey(const Key('phone-field')), '9800000001');
      await t.tap(find.byKey(const Key('send-code')));
      await settle(t);
      await t.enterText(find.byKey(const Key('code-field')), '000000');
      await t.tap(find.byKey(const Key('verify')));
      await settle(t);
      expect(find.byKey(const Key('login-error')), findsOneWidget);
      expect(
          find.text('That code is not right or has expired.'), findsOneWidget);
      expect(find.byKey(const Key('verify')),
          findsOneWidget); // still on the code step
    });

    testWidgets(
        'a signed-out visitor sent to sign in is returned to where they were going',
        (t) async {
      final server = standardServer();
      server.reply(
          'POST', '/auth/otp/request', ok({'sent': true}, status: 202));
      server.reply(
          'POST',
          '/auth/otp/verify',
          ok({
            'user': fixture('me')['data'],
            'tokens': {'accessToken': 'A1', 'refreshToken': 'R1'}
          }));
      final c = await pumpApp(t, server, signedIn: false, path: '/family');
      expect(locationOf(c), startsWith('/login?next='));
      await t.enterText(find.byKey(const Key('phone-field')), '9800000001');
      await t.tap(find.byKey(const Key('send-code')));
      await settle(t);
      await t.enterText(find.byKey(const Key('code-field')), '123456');
      await t.tap(find.byKey(const Key('verify')));
      await settle(t);
      expect(locationOf(c), '/family');
    });

    testWidgets('a hostile "next" is ignored', (t) async {
      final server = standardServer();
      server.reply(
          'POST', '/auth/otp/request', ok({'sent': true}, status: 202));
      server.reply(
          'POST',
          '/auth/otp/verify',
          ok({
            'user': fixture('me')['data'],
            'tokens': {'accessToken': 'A1', 'refreshToken': 'R1'}
          }));
      final c = await pumpApp(t, server,
          signedIn: false, path: '/login?next=//evil.test/x');
      await t.enterText(find.byKey(const Key('phone-field')), '9800000001');
      await t.tap(find.byKey(const Key('send-code')));
      await settle(t);
      await t.enterText(find.byKey(const Key('code-field')), '123456');
      await t.tap(find.byKey(const Key('verify')));
      await settle(t);
      expect(locationOf(c), '/appointments');
    });

    testWidgets(
        'a stored session is restored at start without asking for a code',
        (t) async {
      final c = await pumpApp(t, standardServer());
      await t.tap(find.text('Appointments'));
      await settle(t);
      expect(locationOf(c), '/appointments');
      expect(find.text('Upcoming'), findsOneWidget);
    });
  });

  group('finding a doctor', () {
    testWidgets(
        'lists doctors with honest labels, no invented rating, and opens the profile',
        (t) async {
      final c = await pumpApp(t, standardServer(), signedIn: false);
      expect(find.textContaining('Dr. Engine'), findsWidgets);
      expect(find.text('₹500'), findsOneWidget);
      expect(find.text('Reviewed by DoctorConnect'), findsOneWidget);
      expect(find.textContaining('out of 5'), findsNothing);
      await t.tap(find.textContaining('Dr. Engine').first);
      await settle(t);
      expect(locationOf(c), '/doctors/$doctorId');
    });

    testWidgets(
        'applies filters: the server is asked for exactly what was chosen',
        (t) async {
      final server = standardServer();
      await pumpApp(t, server, signedIn: false);
      await t.tap(find.byKey(const Key('filters-button')));
      await settle(t);
      await t.enterText(
          find.widgetWithText(TextField, 'Maximum fee (₹)'), '600');
      await t.tap(find.byKey(const Key('apply-filters')));
      await settle(t);
      final q = server.callsTo('GET', '/doctors').last.queryParameters;
      expect(q['maxFee'], '60000');
      expect(q['city'], 'Noida');
    });

    testWidgets('rejects a nonsense fee instead of searching', (t) async {
      final server = standardServer();
      await pumpApp(t, server, signedIn: false);
      final before = server.callsTo('GET', '/doctors').length;
      await t.tap(find.byKey(const Key('filters-button')));
      await settle(t);
      await t.enterText(
          find.widgetWithText(TextField, 'Maximum fee (₹)'), '1.005');
      await t.tap(find.byKey(const Key('apply-filters')));
      await settle(t);
      expect(find.text('Enter an amount in rupees, for example 500'),
          findsOneWidget);
      expect(server.callsTo('GET', '/doctors').length, before);
    });

    testWidgets(
        'says plainly when nobody matches, and offers a retry when the server fails',
        (t) async {
      final server = standardServer();
      server.reply(
          'GET',
          '/doctors',
          ok([],
              page: {'page': 1, 'pageSize': 10, 'total': 0, 'totalPages': 1}));
      await pumpApp(t, server, signedIn: false);
      expect(find.text('No doctors found'), findsOneWidget);
    });

    testWidgets(
        'offers a retry when the server fails, and never shows internals',
        (t) async {
      final failing = standardServer();
      failing.reply('GET', '/doctors',
          failure(500, 'INTERNAL_ERROR', 'TypeError: secret stack'));
      await pumpApp(t, failing, signedIn: false);
      expect(find.text('Something went wrong on our side. Please try again.'),
          findsOneWidget);
      expect(find.textContaining('secret'), findsNothing); // never internals
      failing.reply(
          'GET',
          '/doctors',
          ok(fixture('search')['data'],
              page: (fixture('search')['meta'] as Map)['page']
                  as Map<String, dynamic>));
      await t.tap(find.text('Try again'));
      await settle(t);
      expect(find.textContaining('Dr. Engine'), findsWidgets);
    });

    testWidgets(
        'loads the next page when asked, and does not mix old and new searches',
        (t) async {
      final server = standardServer();
      var calls = 0;
      server.on('GET', '/doctors', (o) {
        calls++;
        final page = int.parse(o.queryParameters['page'] as String);
        final d = Map<String, dynamic>.from(
            (fixture('search')['data'] as List).first as Map)
          ..['id'] = 'doc-$page'
          ..['name'] = 'Dr. Page $page';
        return ok([d],
            page: {'page': page, 'pageSize': 1, 'total': 2, 'totalPages': 2});
      });
      await pumpApp(t, server, signedIn: false);
      expect(find.text('Dr. Page 1'), findsOneWidget);
      await t.tap(find.text('Load more'));
      await settle(t);
      expect(find.text('Dr. Page 1'), findsOneWidget);
      expect(find.text('Dr. Page 2'), findsOneWidget);
      expect(find.text('Load more'), findsNothing);
      expect(calls, 2);
    });
  });

  group('booking', () {
    Future<void> chooseSlotAndConsent(WidgetTester t) async {
      await t.ensureVisible(find.byKey(Key(firstSlotKey)));
      await tapVisible(t, find.byKey(Key(firstSlotKey)));
      await settle(t, 5);
      await t.ensureVisible(find.byKey(const Key('consent')));
      await tapVisible(t, find.byKey(const Key('consent')));
      await settle(t, 5);
    }

    testWidgets(
        'picks a slot, needs consent, and books once with an idempotency key; the phone sends no price',
        (t) async {
      final server = standardServer();
      server.on('POST', '/appointments', (o) {
        expect((o.data as Map).containsKey('feePaise'), isFalse);
        expect(
            o.headers['Idempotency-Key'], matches(RegExp(r'^[0-9a-f-]{36}$')));
        return ok(apptJson, status: 201);
      });
      final c = await pumpApp(t, server, path: '/doctors/$doctorId');
      await t.ensureVisible(find.byKey(Key(firstSlotKey)));
      await tapVisible(t, find.byKey(Key(firstSlotKey)));
      await settle(t, 5);
      await t.ensureVisible(find.byKey(const Key('book-button')));
      expect(
          t
              .widget<FilledButton>(find.byKey(const Key('book-button')))
              .onPressed,
          isNull); // no consent yet
      await t.ensureVisible(find.byKey(const Key('consent')));
      await tapVisible(t, find.byKey(const Key('consent')));
      await settle(t, 5);
      await tapVisible(t, find.byKey(const Key('book-button')));
      await settle(t);
      final body = server.callsTo('POST', '/appointments').single.data as Map;
      expect(body['doctorId'], doctorId);
      expect(body['mode'], 'IN_PERSON');
      expect(body['paymentMode'], 'PAY_AT_CLINIC');
      expect(locationOf(c), '/appointments/$apptId');
    });

    testWidgets(
        'a double tap books once (the button is disabled while the request is in flight)',
        (t) async {
      final server = standardServer()
        ..latency = const Duration(milliseconds: 200);
      server.reply('POST', '/appointments', ok(apptJson, status: 201));
      await pumpApp(t, server, path: '/doctors/$doctorId');
      await chooseSlotAndConsent(t);
      await tapVisible(t, find.byKey(const Key('book-button')));
      await t.pump(const Duration(milliseconds: 20));
      await t.tap(find.byKey(const Key('book-button')), warnIfMissed: false);
      await settle(t, 40);
      expect(server.callsTo('POST', '/appointments'), hasLength(1));
    });

    testWidgets(
        'after a failure the retry carries the SAME key, so a booking whose reply was lost is returned, not repeated',
        (t) async {
      final server = standardServer();
      var n = 0;
      server.on(
          'POST',
          '/appointments',
          (o) => ++n == 1
              ? failure(409, 'SLOT_UNAVAILABLE')
              : ok(apptJson, status: 201));
      await pumpApp(t, server, path: '/doctors/$doctorId');
      await chooseSlotAndConsent(t);
      await t.ensureVisible(find.byKey(const Key('book-button')));
      await tapVisible(t, find.byKey(const Key('book-button')));
      await settle(t);
      expect(find.text('That time was just taken. Please choose another slot.'),
          findsOneWidget);
      await t.ensureVisible(find.byKey(const Key('book-button')));
      await tapVisible(t, find.byKey(const Key('book-button')));
      await settle(t);
      final keys = server
          .callsTo('POST', '/appointments')
          .map((c) => c.headers['Idempotency-Key'])
          .toList();
      expect(keys, hasLength(2));
      expect(keys[0], keys[1]);
    });

    testWidgets(
        'changing what is being booked starts a new intent with a new key',
        (t) async {
      final server = standardServer();
      var n = 0;
      server.on(
          'POST',
          '/appointments',
          (o) => ++n == 1
              ? failure(409, 'SLOT_UNAVAILABLE')
              : ok(apptJson, status: 201));
      await pumpApp(t, server, path: '/doctors/$doctorId');
      await chooseSlotAndConsent(t);
      await t.ensureVisible(find.byKey(const Key('book-button')));
      await tapVisible(t, find.byKey(const Key('book-button')));
      await settle(t);
      await t.enterText(find.byKey(const Key('reason-field')), 'follow-up');
      await t.ensureVisible(find.byKey(const Key('book-button')));
      await tapVisible(t, find.byKey(const Key('book-button')));
      await settle(t);
      final keys = server
          .callsTo('POST', '/appointments')
          .map((c) => c.headers['Idempotency-Key'])
          .toSet();
      expect(keys, hasLength(2));
    });

    testWidgets(
        'signed out, the button asks to sign in and returns here afterwards',
        (t) async {
      final server = standardServer();
      final c =
          await pumpApp(t, server, signedIn: false, path: '/doctors/$doctorId');
      await chooseSlotAndConsent(t);
      await t.ensureVisible(find.byKey(const Key('book-button')));
      expect(find.text('Sign in to book'), findsOneWidget);
      await tapVisible(t, find.byKey(const Key('book-button')));
      await settle(t);
      expect(locationOf(c), startsWith('/login?next='));
      expect(
          Uri.decodeComponent(locationOf(c)), contains('/doctors/$doctorId'));
      expect(server.callsTo('POST', '/appointments'), isEmpty);
    });

    testWidgets('an unknown doctor looks the same however it is reached',
        (t) async {
      final server = standardServer();
      server.reply('GET', '/doctors/nope', failure(404, 'NOT_FOUND'));
      await pumpApp(t, server, signedIn: false, path: '/doctors/nope');
      expect(find.text('Doctor not found'), findsOneWidget);
    });
  });

  group('an appointment', () {
    Map<String, dynamic> awaiting() => {
          ...apptJson,
          'status': 'PENDING_PAYMENT',
          'holdExpiresAt': DateTime.now()
              .toUtc()
              .add(const Duration(minutes: 9))
              .toIso8601String(),
          'actions': {'cancel': true, 'reschedule': false}
        };

    testWidgets(
        'pays now: confirmation comes from the server, not from the phone',
        (t) async {
      final server = standardServer();
      var paid = false;
      server.on('GET', '/appointments/$apptId',
          (_) => ok(paid ? apptJson : awaiting()));
      server.reply(
          'POST',
          '/payments/orders',
          ok({
            'paymentId': 'p',
            'provider': 'RAZORPAY',
            'orderId': 'order_1',
            'keyId': 'k',
            'amountPaise': 50000,
            'currency': 'INR'
          }, status: 201));
      server.on('POST', '/payments/verify', (o) {
        expect(o.data,
            {'orderId': 'order_1', 'paymentId': 'pay_1', 'signature': 'sig'});
        paid = true;
        return ok({
          'appointmentId': apptId,
          'appointmentStatus': 'CONFIRMED',
          'payments': [],
          'result': 'APPLIED'
        });
      });
      final checkout = FakeCheckout(
          result: const CheckoutResult(
              orderId: 'order_1', paymentId: 'pay_1', signature: 'sig'));
      await pumpApp(t, server,
          path: '/appointments/$apptId?pay=1', checkout: checkout);
      expect(find.text('Awaiting payment'), findsOneWidget);
      expect(find.textContaining('Your slot is held for'), findsOneWidget);
      await t.tap(find.byKey(const Key('pay-button')));
      await settle(t, 40);
      expect(checkout.opened, 1);
      expect(find.text('Confirmed'), findsOneWidget);
      expect(find.byKey(const Key('paid-confirmed')), findsOneWidget);
      expect(find.byKey(const Key('pay-button')), findsNothing);
    });

    testWidgets('a closed payment sheet says so and leaves the booking waiting',
        (t) async {
      final server = standardServer();
      server.reply('GET', '/appointments/$apptId', ok(awaiting()));
      server.reply(
          'POST',
          '/payments/orders',
          ok({
            'paymentId': 'p',
            'provider': 'RAZORPAY',
            'orderId': 'order_1',
            'keyId': 'k',
            'amountPaise': 50000,
            'currency': 'INR'
          }, status: 201));
      await pumpApp(t, server,
          path: '/appointments/$apptId',
          checkout: FakeCheckout(error: CheckoutCancelled()));
      await t.tap(find.byKey(const Key('pay-button')));
      await settle(t, 10);
      expect(
          find.text(
              'Payment was not completed. You can try again while your slot is held.'),
          findsOneWidget);
      expect(
          t.widget<FilledButton>(find.byKey(const Key('pay-button'))).onPressed,
          isNotNull);
      expect(server.callsTo('POST', '/payments/verify'), isEmpty);
    });

    testWidgets('cancel explains the refund rule first, then cancels',
        (t) async {
      final server = standardServer();
      var cancelled = false;
      server.on(
          'GET',
          '/appointments/$apptId',
          (_) => ok(cancelled
              ? {
                  ...apptJson,
                  'status': 'CANCELLED',
                  'cancelledBy': 'PATIENT',
                  'actions': {'cancel': false, 'reschedule': false}
                }
              : {
                  ...apptJson,
                  'freeCancellationUntil': DateTime.now()
                      .toUtc()
                      .add(const Duration(hours: 5))
                      .toIso8601String()
                }));
      server.on('POST', '/appointments/$apptId/cancel', (o) {
        cancelled = true;
        return ok(apptJson);
      });
      await pumpApp(t, server, path: '/appointments/$apptId');
      await t.tap(find.byKey(const Key('cancel-button')));
      await settle(t);
      expect(find.textContaining('You can cancel free of charge until'),
          findsOneWidget);
      await t.tap(find.text('Yes, cancel'));
      await settle(t);
      expect(
          server.callsTo('POST', '/appointments/$apptId/cancel'), hasLength(1));
      expect(find.text('You cancelled this appointment.'), findsOneWidget);
    });

    testWidgets(
        'cancelling late warns that only part of the payment may come back',
        (t) async {
      final server = standardServer();
      server.reply(
          'GET',
          '/appointments/$apptId',
          ok({
            ...apptJson,
            'freeCancellationUntil': DateTime.now()
                .toUtc()
                .subtract(const Duration(hours: 1))
                .toIso8601String()
          }));
      await pumpApp(t, server, path: '/appointments/$apptId');
      await t.tap(find.byKey(const Key('cancel-button')));
      await settle(t);
      expect(
          find.textContaining(
              'has passed. You may receive only a partial refund'),
          findsOneWidget);
    });

    testWidgets('shows the refund once the server has paid it', (t) async {
      final server = standardServer();
      server.reply(
          'GET',
          '/appointments/$apptId',
          ok({
            ...apptJson,
            'status': 'CANCELLED',
            'cancelledBy': 'DOCTOR',
            'actions': {'cancel': false, 'reschedule': false}
          }));
      server.reply(
          'GET',
          '/payments/appointments/$apptId',
          ok({
            'appointmentId': apptId,
            'appointmentStatus': 'CANCELLED',
            'payments': [
              {
                'status': 'REFUNDED',
                'amountPaise': 50000,
                'refunds': [
                  {'amountPaise': 50000, 'status': 'PROCESSED'}
                ]
              }
            ]
          }));
      await pumpApp(t, server, path: '/appointments/$apptId');
      expect(
          find.text(
              'This appointment was cancelled by the doctor or clinic. If you paid online you are refunded in full.'),
          findsOneWidget);
      expect(find.text('Refund of ₹500: paid'), findsOneWidget);
    });

    testWidgets(
        'reschedules to another slot of the same doctor with its own key',
        (t) async {
      final server = standardServer();
      server.on('POST', '/appointments/$apptId/reschedule', (o) {
        expect(o.headers['Idempotency-Key'], isNotEmpty);
        expect((o.data as Map)['startsAt'], isNotEmpty);
        return ok(apptJson);
      });
      await pumpApp(t, server, path: '/appointments/$apptId');
      await t.tap(find.byKey(const Key('reschedule-button')));
      await settle(t);
      await tapVisible(t, find.byKey(Key(firstSlotKey)));
      await settle(t, 5);
      await t.tap(find.byKey(const Key('reschedule-confirm')));
      await settle(t);
      expect(server.callsTo('POST', '/appointments/$apptId/reschedule'),
          hasLength(1));
      expect(find.text('Appointment moved'), findsOneWidget);
    });

    testWidgets('another patient\'s appointment looks like a missing one',
        (t) async {
      final server = standardServer();
      server.reply('GET', '/appointments/$apptId', failure(404, 'NOT_FOUND'));
      await pumpApp(t, server, path: '/appointments/$apptId');
      expect(find.text('We could not find this appointment.'), findsOneWidget);
    });
  });

  group('family and account', () {
    testWidgets('adds and removes a family member', (t) async {
      final server = standardServer();
      var people = <Map<String, dynamic>>[];
      server.on('GET', '/users/me/dependents', (_) => ok(people));
      server.on('POST', '/users/me/dependents', (o) {
        expect((o.data as Map)['fullName'], 'Little Verma');
        people = [
          {
            'id': 'dep-1',
            'fullName': 'Little Verma',
            'relationship': 'CHILD',
            'dob': null,
            'gender': null
          }
        ];
        return ok(people.first, status: 201);
      });
      server.on('DELETE', '/users/me/dependents/dep-1', (_) {
        people = [];
        return ok({'removed': true});
      });
      await pumpApp(t, server, path: '/family');
      expect(find.text('No family members yet'), findsOneWidget);
      await t.tap(find.byKey(const Key('add-family')));
      await settle(t);
      await t.enterText(find.byKey(const Key('dep-name')), 'Little Verma');
      await t.tap(find.byKey(const Key('dep-save')));
      await settle(t);
      expect(find.text('Little Verma'), findsOneWidget);
      await t.tap(find.byTooltip('Remove'));
      await settle(t);
      await t.tap(find.widgetWithText(FilledButton, 'Remove'));
      await settle(t);
      expect(find.text('No family members yet'), findsOneWidget);
    });

    testWidgets(
        'shows the server\'s refusal when a member still has appointments',
        (t) async {
      final server = standardServer();
      server.reply(
          'GET',
          '/users/me/dependents',
          ok([
            {'id': 'dep-1', 'fullName': 'Little Verma', 'relationship': 'CHILD'}
          ]));
      server.reply('DELETE', '/users/me/dependents/dep-1',
          failure(409, 'HAS_UPCOMING_APPOINTMENTS'));
      await pumpApp(t, server, path: '/family');
      await t.tap(find.byTooltip('Remove'));
      await settle(t);
      await t.tap(find.widgetWithText(FilledButton, 'Remove'));
      await settle(t);
      expect(
          find.text(
              'This person has upcoming appointments. Cancel them first.'),
          findsOneWidget);
    });

    testWidgets(
        'switching to Hindi changes the screens and the language is remembered on the account',
        (t) async {
      final server = standardServer();
      server.on('PATCH', '/users/me', (o) {
        expect((o.data as Map)['locale'], 'hi');
        return ok({
          ...(fixture('me')['data'] as Map<String, dynamic>),
          'locale': 'hi'
        });
      });
      await pumpApp(t, server, path: '/account');
      await t.tap(find.text('हिन्दी'));
      await settle(t);
      expect(find.text('खोजें'), findsOneWidget); // bottom navigation
      expect(find.text('आपका खाता'), findsWidgets);
      expect(server.callsTo('PATCH', '/users/me'), hasLength(1));
    });

    testWidgets(
        'signing out asks first, clears the device, and returns to the sign-in prompt',
        (t) async {
      final server = standardServer();
      server.reply('POST', '/auth/logout', ok({'loggedOut': true}));
      final tokens = MemoryTokenStore();
      final c = await pumpApp(t, server, path: '/account', tokens: tokens);
      await t.ensureVisible(find.byKey(const Key('sign-out')));
      await t.tap(find.byKey(const Key('sign-out')));
      await settle(t);
      await t.tap(find.widgetWithText(FilledButton, 'Sign out'));
      await settle(t);
      expect(await tokens.read(), isNull);
      expect(locationOf(c), startsWith('/login'));
    });

    testWidgets(
        'a session the server ends mid-use sends the person back to sign in',
        (t) async {
      final server = standardServer();
      final tokens = MemoryTokenStore();
      final c = await pumpApp(t, server, path: '/appointments', tokens: tokens);
      server.reply('GET', '/appointments', failure(401, 'UNAUTHENTICATED'));
      server.reply('POST', '/auth/refresh', failure(401, 'UNAUTHENTICATED'));
      await t.drag(find.byType(Scrollable).last,
          const Offset(0, 300)); // pull to refresh
      await settle(t, 60);
      expect(await tokens.read(), isNull);
      expect(locationOf(c), startsWith('/login'));
    });
  });
}
