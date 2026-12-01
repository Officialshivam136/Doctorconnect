import 'dart:async';
import 'dart:math';

import 'package:dio/dio.dart';

import 'token_store.dart';

/// A failed API call, reduced to what the app needs. Never carries a stack trace, token or request body.
class ApiException implements Exception {
  ApiException(
      {required this.status,
      required this.code,
      required this.message,
      this.details,
      this.requestId});
  final int status;
  final String code;
  final String message;
  final Object? details;
  final String? requestId;

  bool get isNetwork => code == 'NETWORK';
  bool get isNotFound => status == 404;
  bool get isUnauthenticated => status == 401;

  @override
  String toString() => 'ApiException($status $code)';
}

/// Page metadata from list endpoints.
class PageMeta {
  const PageMeta(
      {required this.page,
      required this.pageSize,
      required this.total,
      required this.totalPages});
  final int page, pageSize, total, totalPages;
  factory PageMeta.fromJson(Map<String, dynamic>? j) => j == null
      ? const PageMeta(page: 1, pageSize: 0, total: 0, totalPages: 1)
      : PageMeta(
          page: j['page'] as int,
          pageSize: j['pageSize'] as int,
          total: j['total'] as int,
          totalPages: j['totalPages'] as int);
}

class ApiResult {
  const ApiResult(this.data, this.page);
  final dynamic data;
  final PageMeta? page;
}

/// UUID v4 from a secure random source. One per user intent (a booking), reused on retry, so a double tap or a retry
/// after a dropped connection returns the same booking instead of creating a second one.
String newIdempotencyKey([Random? random]) {
  final r = random ?? Random.secure();
  final b = List<int>.generate(16, (_) => r.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  String h(int i) => b[i].toRadixString(16).padLeft(2, '0');
  return '${h(0)}${h(1)}${h(2)}${h(3)}-${h(4)}${h(5)}-${h(6)}${h(7)}-${h(8)}${h(9)}-${h(10)}${h(11)}${h(12)}${h(13)}${h(14)}${h(15)}';
}

/// HTTP client for the DoctorConnect API.
///
///  - Sends the access token as a bearer token (no cookies, so no CSRF surface).
///  - On 401 it refreshes the session ONCE and retries; several requests failing together share a single refresh,
///    because refresh tokens rotate and a second refresh with the same token would revoke the whole session.
///  - If the refresh is refused the session is cleared and [onSignedOut] fires.
class ApiClient {
  ApiClient(
      {required String baseUrl,
      required TokenStore tokens,
      Dio? dio,
      Dio? refreshDio,
      this.onSignedOut})
      : _tokens = tokens,
        _dio = dio ?? Dio(),
        _refreshDio = refreshDio ?? Dio() {
    for (final d in [_dio, _refreshDio]) {
      d.options
        ..baseUrl = baseUrl
        ..connectTimeout = const Duration(seconds: 10)
        ..receiveTimeout = const Duration(seconds: 20)
        ..sendTimeout = const Duration(seconds: 20)
        ..validateStatus = ((_) => true) // we map statuses ourselves
        ..headers = {'Accept': 'application/json'};
    }
  }

  final TokenStore _tokens;
  final Dio _dio;
  final Dio _refreshDio;
  final void Function()? onSignedOut;
  Future<bool>? _refreshing;

  Future<ApiResult> request(String method, String path,
      {Object? body,
      Map<String, dynamic>? query,
      Map<String, String>? headers}) async {
    var res = await _send(method, path, body, query, headers);
    if (res.statusCode == 401 && !path.startsWith('/auth/')) {
      if (await _refreshOnce())
        res = await _send(method, path, body, query, headers);
    }
    return _unwrap(res);
  }

  Future<dynamic> get(String path, {Map<String, dynamic>? query}) async =>
      (await request('GET', path, query: query)).data;
  Future<ApiResult> getPage(String path, {Map<String, dynamic>? query}) =>
      request('GET', path, query: query);
  Future<dynamic> post(String path,
          [Object? body, Map<String, String>? headers]) async =>
      (await request('POST', path,
              body: body ?? <String, dynamic>{}, headers: headers))
          .data;
  Future<dynamic> patch(String path, Object body) async =>
      (await request('PATCH', path, body: body)).data;
  Future<dynamic> delete(String path) async =>
      (await request('DELETE', path)).data;

  Future<Response<dynamic>> _send(String method, String path, Object? body,
      Map<String, dynamic>? query, Map<String, String>? headers) async {
    final t = await _tokens.read();
    try {
      return await _dio.request<dynamic>(
        path,
        data: body,
        queryParameters: query == null
            ? null
            : {
                for (final e in query.entries)
                  if (e.value != null && '${e.value}'.isNotEmpty)
                    e.key: '${e.value}'
              },
        options: Options(
            method: method,
            headers: {
              if (t != null) 'Authorization': 'Bearer ${t.accessToken}',
              ...?headers
            },
            contentType: body == null ? null : Headers.jsonContentType),
      );
    } on DioException catch (e) {
      throw _networkError(e);
    }
  }

  ApiException _networkError(DioException e) => ApiException(
      status: 0, code: 'NETWORK', message: 'Could not reach the server');

  ApiResult _unwrap(Response<dynamic> res) {
    final json = res.data is Map<String, dynamic>
        ? res.data as Map<String, dynamic>
        : null;
    final status = res.statusCode ?? 0;
    if (status >= 200 && status < 300) {
      final meta = json?['meta'] as Map<String, dynamic>?;
      return ApiResult(
          json?['data'],
          meta?['page'] == null
              ? null
              : PageMeta.fromJson(meta!['page'] as Map<String, dynamic>));
    }
    final err = json?['error'] as Map<String, dynamic>?;
    throw ApiException(
      status: status,
      code: (err?['code'] as String?) ?? 'UNKNOWN',
      message: (err?['message'] as String?) ?? 'Something went wrong',
      details: err?['details'],
      requestId:
          (json?['meta'] as Map<String, dynamic>?)?['requestId'] as String?,
    );
  }

  /// Shares one refresh between all callers that need it at the same moment.
  Future<bool> _refreshOnce() =>
      _refreshing ??= _doRefresh().whenComplete(() => _refreshing = null);

  Future<bool> _doRefresh() async {
    final t = await _tokens.read();
    if (t == null) return false;
    try {
      final res = await _refreshDio.post<dynamic>('/auth/refresh',
          data: {'refreshToken': t.refreshToken},
          options: Options(contentType: Headers.jsonContentType));
      final body = res.data;
      final data = body is Map<String, dynamic> ? body['data'] : null;
      final tokens = data is Map<String, dynamic>
          ? data['tokens'] as Map<String, dynamic>?
          : null;
      if (res.statusCode == 200 && tokens != null) {
        await _tokens.save(Tokens(
            accessToken: tokens['accessToken'] as String,
            refreshToken: tokens['refreshToken'] as String));
        return true;
      }
      // A definite refusal (the token is revoked or reused): the session is over. A server error is not.
      if (res.statusCode == 401 ||
          res.statusCode == 403 ||
          res.statusCode == 400) {
        await _tokens.clear();
        onSignedOut?.call();
      }
      return false;
    } on DioException {
      return false; // offline: keep the session, the caller sees the original 401/network failure
    }
  }
}
