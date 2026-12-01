import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fake_server.dart';
import '../support/harness.dart';

Map<String, dynamic> withProposal() => {
      ...apptJson,
      'status': 'CONFIRMED',
      'proposal': {
        'id': 'p1',
        'startsAt': '2030-03-01T05:00:00.000Z',
        'endsAt': '2030-03-01T05:15:00.000Z',
        'note': 'Clinic closing early',
        'expiresAt': '2030-02-28T05:00:00.000Z',
      },
      'actions': {
        ...(apptJson['actions'] as Map<String, dynamic>),
        'answerProposal': true,
      },
    };

void main() {
  setUpAll(loadTestFonts);
  group('a new time proposed by the doctor', () {
    testWidgets(
        'shows both times and the refund promise, and accepting sends the answer once',
        (t) async {
      final server = standardServer();
      var answered = false;
      server.on('GET', '/appointments/$apptId',
          (_) => ok(answered ? apptJson : withProposal()));
      server.on('POST', '/appointments/$apptId/reschedule-proposal/accept',
          (_) {
        answered = true;
        return ok(apptJson);
      });
      await pumpApp(t, server, path: '/appointments/$apptId');
      expect(find.byKey(const Key('proposal-card')), findsOneWidget);
      expect(find.textContaining('Clinic closing early'), findsOneWidget);
      expect(find.textContaining('refunded in full'), findsOneWidget);

      await tapVisible(t, find.byKey(const Key('proposal-accept')));
      await settle(t);
      expect(
          server.callsTo(
              'POST', '/appointments/$apptId/reschedule-proposal/accept'),
          hasLength(1));
      expect(find.byKey(const Key('proposal-card')), findsNothing);
      expect(find.text('Appointment moved to the new time'), findsOneWidget);
    });

    testWidgets('declining says the appointment is cancelled and refunded',
        (t) async {
      final server = standardServer();
      server.reply('GET', '/appointments/$apptId', ok(withProposal()));
      server.reply(
          'POST',
          '/appointments/$apptId/reschedule-proposal/decline',
          ok({...apptJson, 'status': 'CANCELLED'}));
      await pumpApp(t, server, path: '/appointments/$apptId');
      await tapVisible(t, find.byKey(const Key('proposal-decline')));
      await settle(t);
      expect(
          server.callsTo(
              'POST', '/appointments/$apptId/reschedule-proposal/decline'),
          hasLength(1));
      expect(find.textContaining('refunded in full'), findsWidgets);
    });

    testWidgets('a lapsed offer is reported plainly and the card goes away',
        (t) async {
      final server = standardServer();
      var lapsed = false;
      server.on('GET', '/appointments/$apptId',
          (_) => ok(lapsed ? apptJson : withProposal()));
      server.on('POST', '/appointments/$apptId/reschedule-proposal/accept',
          (_) {
        lapsed = true;
        return failure(409, 'PROPOSAL_EXPIRED', 'That offer has expired.');
      });
      await pumpApp(t, server, path: '/appointments/$apptId');
      await tapVisible(t, find.byKey(const Key('proposal-accept')));
      await settle(t);
      expect(find.text('That offer has expired.'), findsOneWidget);
      expect(find.byKey(const Key('proposal-card')), findsNothing);
    });

    testWidgets('without a proposal there is no card', (t) async {
      final server = standardServer();
      await pumpApp(t, server, path: '/appointments/$apptId');
      expect(find.byKey(const Key('proposal-card')), findsNothing);
    });
  });
}
