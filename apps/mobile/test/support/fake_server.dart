import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:doctorconnect/core/api_client.dart';
import 'package:doctorconnect/core/token_store.dart';
import 'package:doctorconnect/features/payment/checkout.dart';
import 'package:doctorconnect/l10n/l10n.dart';
import 'package:doctorconnect/state/providers.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Real API responses recorded from the running server (test/fixtures), so models are tested against the actual wire format.
Map<String, dynamic> fixture(String name) =>
    jsonDecode(File('test/fixtures/$name.json').readAsStringSync())
        as Map<String, dynamic>;

class FakeReply {
  FakeReply(this.body, {this.status = 200});
  final Object? body;
  final int status;
}

FakeReply ok(Object? data, {Map<String, dynamic>? page, int status = 200}) =>
    FakeReply({
      'data': data,
      'meta': {'requestId': 'test', if (page != null) 'page': page}
    }, status: status);
FakeReply failure(int status, String code, [String message = 'failed']) =>
    FakeReply({
      'error': {'code': code, 'message': message},
      'meta': {'requestId': 'test'}
    }, status: status);

/// An in-memory API. Routes are "METHOD /path" (relative to the base URL). Unrouted requests fail the test loudly.
class FakeServer implements HttpClientAdapter {
  final Map<String, FutureOr<FakeReply> Function(RequestOptions)> routes = {};
  final List<RequestOptions> calls = [];
  Duration latency = Duration.zero;

  void on(String method, String path,
          FutureOr<FakeReply> Function(RequestOptions o) handler) =>
      routes['$method $path'] = handler;
  void reply(String method, String path, FakeReply r) =>
      routes['$method $path'] = (_) => r;
  Iterable<RequestOptions> callsTo(String method, String path) =>
      calls.where((c) => c.method == method && c.path == path);

  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    calls.add(options);
    if (latency > Duration.zero) await Future<void>.delayed(latency);
    final h = routes['${options.method} ${options.path}'];
    if (h == null)
      throw StateError(
          'FakeServer: no route for ${options.method} ${options.path}');
    final r = await h(options);
    return ResponseBody.fromString(jsonEncode(r.body), r.status, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType]
    });
  }

  @override
  void close({bool force = false}) {}
}

ApiClient clientFor(FakeServer server, TokenStore tokens,
        {void Function()? onSignedOut}) =>
    ApiClient(
      baseUrl: 'http://test/api/v1',
      tokens: tokens,
      dio: Dio()..httpClientAdapter = server,
      refreshDio: Dio()..httpClientAdapter = server,
      onSignedOut: onSignedOut,
    );

class FakeCheckout implements CheckoutLauncher {
  FakeCheckout({this.result, this.error});
  final CheckoutResult? result;
  final Object? error;
  int opened = 0;
  PaymentOrderLike? lastOrder;
  @override
  Future<CheckoutResult> open(order, {required String merchantName}) async {
    opened++;
    if (error != null) throw error!;
    return result!;
  }
}

typedef PaymentOrderLike = Object;

/// Provider overrides that point the whole app at a [FakeServer] with an optional signed-in session.
List<Override> testOverrides(FakeServer server,
    {bool signedIn = true,
    CheckoutLauncher? checkout,
    MemoryTokenStore? tokens,
    Future<bool> Function(Uri)? launcher}) {
  final store = tokens ?? MemoryTokenStore();
  if (signedIn)
    store
        .save(const Tokens(accessToken: 'access-1', refreshToken: 'refresh-1'));
  return [
    tokenStoreProvider.overrideWithValue(store),
    apiClientProvider.overrideWith((ref) => clientFor(server, store,
        onSignedOut: () => ref.read(authProvider.notifier).sessionEnded())),
    localeStoreProvider.overrideWithValue(MemoryLocaleStore()),
    if (checkout != null) checkoutProvider.overrideWithValue(checkout),
    if (launcher != null) urlLauncherProvider.overrideWithValue(launcher),
  ];
}
