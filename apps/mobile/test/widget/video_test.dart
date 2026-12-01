import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fake_server.dart';
import '../support/harness.dart';

Map<String, dynamic> online(String status) =>
    {...apptJson, 'mode': 'ONLINE', 'paymentMode': 'ONLINE', 'status': status};
Map<String, dynamic> view(String state,
        {bool doctor = false, bool waiting = false, String? joinUrl}) =>
    {
      'state': state,
      'role': 'PATIENT',
      'opensAt': '2030-01-01T09:50:00.000Z',
      'closesAt': '2030-01-01T10:45:00.000Z',
      'doctorPresent': doctor,
      'patientWaiting': waiting,
      if (joinUrl != null) 'joinUrl': joinUrl,
    };

void main() {
  setUpAll(loadTestFonts);
  group('video visit', () {
    testWidgets(
        'a patient who arrives first waits without a link; once the doctor is in, joining opens the personal link',
        (t) async {
      final server = standardServer();
      var doctorIn = false;
      final opened = <Uri>[];
      server.reply('GET', '/appointments/$apptId', ok(online('CONFIRMED')));
      server.on(
          'GET',
          '/appointments/$apptId/video',
          (_) => ok(doctorIn
              ? view('READY', doctor: true)
              : view('WAITING_ROOM')));
      server.on(
          'POST',
          '/appointments/$apptId/video/join',
          (_) => ok(doctorIn
              ? view('READY',
                  doctor: true, joinUrl: 'https://video.example.test/r?t=abc')
              : view('WAITING_ROOM', waiting: true)));
      await pumpApp(t, server, path: '/appointments/$apptId', launcher: (u) async {
        opened.add(u);
        return true;
      });

      await tapVisible(t, find.byKey(const Key('video-join')));
      await settle(t);
      expect(opened, isEmpty); // the server issued no link yet
      expect(server.callsTo('POST', '/appointments/$apptId/video/join'),
          hasLength(1));

      doctorIn = true;
      await tapVisible(t, find.byKey(const Key('video-join')));
      await settle(t);
      expect(opened.single.toString(), 'https://video.example.test/r?t=abc');
    });

    testWidgets('too early shows when the room opens and offers no button',
        (t) async {
      final server = standardServer();
      server.reply('GET', '/appointments/$apptId', ok(online('CONFIRMED')));
      server.reply(
          'GET', '/appointments/$apptId/video', ok(view('NOT_OPEN')));
      await pumpApp(t, server, path: '/appointments/$apptId');
      expect(find.byKey(const Key('video-join')), findsNothing);
      expect(find.textContaining('The room opens at'), findsOneWidget);
    });

    testWidgets('an in-person appointment never asks about video',
        (t) async {
      final server = standardServer();
      await pumpApp(t, server, path: '/appointments/$apptId');
      expect(server.callsTo('GET', '/appointments/$apptId/video'), isEmpty);
    });

    testWidgets('a failed join says so plainly and can be retried',
        (t) async {
      final server = standardServer();
      server.reply('GET', '/appointments/$apptId', ok(online('CONFIRMED')));
      server.reply(
          'GET', '/appointments/$apptId/video', ok(view('READY', doctor: true)));
      server.reply('POST', '/appointments/$apptId/video/join',
          failure(503, 'VIDEO_UNAVAILABLE'));
      await pumpApp(t, server, path: '/appointments/$apptId');
      await tapVisible(t, find.byKey(const Key('video-join')));
      await settle(t);
      expect(find.byKey(const Key('video-join')), findsOneWidget);
      expect(find.textContaining('HTTP'), findsNothing);
    });
  });
}
