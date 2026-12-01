import '../core/api_client.dart';
import '../core/token_store.dart';
import 'models.dart';

Map<String, dynamic> _map(Object? v) => v as Map<String, dynamic>;

class AuthRepository {
  AuthRepository(this._api, this._tokens);
  final ApiClient _api;
  final TokenStore _tokens;

  Future<void> requestOtp(String phone) =>
      _api.post('/auth/otp/request', {'phone': phone});

  /// Verifies the code and signs in (a first-time number creates the patient account). Stores the session securely.
  Future<User> verifyOtp(
      {required String phone, required String code, String? fullName}) async {
    final d = _map(await _api.post('/auth/otp/verify', {
      'phone': phone,
      'code': code,
      if (fullName != null && fullName.trim().isNotEmpty)
        'fullName': fullName.trim()
    }));
    final t = _map(d['tokens']);
    await _tokens.save(Tokens(
        accessToken: t['accessToken'] as String,
        refreshToken: t['refreshToken'] as String));
    return User.fromJson(_map(d['user']));
  }

  /// The signed-in user, or null when there is no (usable) session on this device.
  Future<User?> restore() async {
    if (await _tokens.read() == null) return null;
    try {
      return User.fromJson(_map(await _api.get('/users/me')));
    } on ApiException catch (e) {
      if (e.isUnauthenticated) {
        await _tokens.clear();
        return null;
      }
      rethrow; // offline or server trouble: do not log the person out for it
    }
  }

  Future<User> updateMe({String? fullName, String? locale}) async =>
      User.fromJson(_map(await _api.patch('/users/me', {
        if (fullName != null) 'fullName': fullName,
        if (locale != null) 'locale': locale
      })));

  Future<void> signOut() async {
    try {
      await _api.post('/auth/logout');
    } on ApiException {
      // The server may be unreachable or the session already gone; the device is signed out either way.
    }
    await _tokens.clear();
  }
}

class DoctorRepository {
  DoctorRepository(this._api);
  final ApiClient _api;

  Future<List<Specialization>> specializations() async =>
      parseList(await _api.get('/specializations'), Specialization.fromJson);

  Future<Paged<Doctor>> search(
      {String? q,
      String? specialization,
      String? locality,
      String? mode,
      String? date,
      int? maxFeePaise,
      String sort = 'relevance',
      int page = 1,
      int pageSize = 10}) async {
    final r = await _api.getPage('/doctors', query: {
      'city': 'Noida', // launch market
      'q': q?.trim(), 'specialization': specialization, 'locality': locality,
      'mode': mode, 'date': date, 'maxFee': maxFeePaise,
      'sort': sort == 'relevance' ? null : sort, 'page': page,
      'pageSize': pageSize,
    });
    return Paged(parseList(r.data, Doctor.fromJson), r.page?.page ?? page,
        r.page?.totalPages ?? 1, r.page?.total ?? 0);
  }

  Future<Doctor> doctor(String id) async =>
      Doctor.fromJson(_map(await _api.get('/doctors/$id')));

  Future<List<Slot>> slots(String doctorId,
          {required String date, int days = 7}) async =>
      parseList(
          await _api.get('/availability/doctors/$doctorId/slots',
              query: {'date': date, 'days': days}),
          Slot.fromJson);

  Future<List<String>> localities() async {
    final rows = parseList(
        await _api.get('/locations/localities', query: {'city': 'Noida'}),
        (m) => m['locality'] as String);
    return rows;
  }
}

class AppointmentRepository {
  AppointmentRepository(this._api);
  final ApiClient _api;

  /// [idempotencyKey] identifies this booking INTENT: the same key returns the same booking, never a second one.
  Future<Appointment> book({
    required String doctorId,
    required String clinicId,
    required DateTime startsAt,
    required String mode,
    required String paymentMode,
    String? dependentId,
    String? reason,
    required String idempotencyKey,
  }) async {
    final d = await _api.post('/appointments', {
      'doctorId': doctorId,
      'clinicId': clinicId,
      'startsAt': startsAt.toUtc().toIso8601String(),
      'mode': mode,
      'paymentMode': paymentMode,
      if (dependentId != null) 'dependentId': dependentId,
      if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim(),
    }, {
      'Idempotency-Key': idempotencyKey
    });
    return Appointment.fromJson(_map(d));
  }

  Future<Paged<Appointment>> list(
      {required List<String> statuses, int page = 1, int pageSize = 10}) async {
    final r = await _api.getPage('/appointments', query: {
      'status': statuses.join(','),
      'page': page,
      'pageSize': pageSize
    });
    return Paged(parseList(r.data, Appointment.fromJson), r.page?.page ?? page,
        r.page?.totalPages ?? 1, r.page?.total ?? 0);
  }

  /// The patient's answer to a time proposed by the doctor or clinic. Declining cancels the appointment with a full refund.
  Future<Appointment> answerProposal(String id, {required bool accept}) async =>
      Appointment.fromJson(_map(await _api.post(
          '/appointments/$id/reschedule-proposal/${accept ? 'accept' : 'decline'}')));

  Future<VideoVisit> video(String id) async =>
      VideoVisit.fromJson(_map(await _api.get('/appointments/$id/video')));

  /// A patient who arrives before the doctor is held in the waiting room and gets no link; the server issues one only once the doctor is in.
  Future<VideoVisit> joinVideo(String id) async =>
      VideoVisit.fromJson(_map(await _api.post('/appointments/$id/video/join')));

  Future<Appointment> get(String id) async =>
      Appointment.fromJson(_map(await _api.get('/appointments/$id')));

  Future<Appointment> cancel(String id, {String? reason}) async =>
      Appointment.fromJson(_map(await _api.post('/appointments/$id/cancel', {
        if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim()
      })));

  Future<Appointment> reschedule(String id,
          {required DateTime startsAt,
          required String clinicId,
          required String idempotencyKey}) async =>
      Appointment.fromJson(_map(await _api.post(
          '/appointments/$id/reschedule', {
        'startsAt': startsAt.toUtc().toIso8601String(),
        'clinicId': clinicId
      }, {
        'Idempotency-Key': idempotencyKey
      })));
}

class PaymentRepository {
  PaymentRepository(this._api);
  final ApiClient _api;

  Future<PaymentOrder> createOrder(String appointmentId) async =>
      PaymentOrder.fromJson(_map(await _api
          .post('/payments/orders', {'appointmentId': appointmentId})));

  /// The checkout result is only RELAYED here. The server checks the signature and reads the payment from the gateway.
  Future<PaymentView> verify(
          {required String orderId,
          required String paymentId,
          required String signature}) async =>
      PaymentView.fromJson(_map(await _api.post('/payments/verify', {
        'orderId': orderId,
        'paymentId': paymentId,
        'signature': signature
      })));

  Future<PaymentView> status(String appointmentId) async =>
      PaymentView.fromJson(
          _map(await _api.get('/payments/appointments/$appointmentId')));

  /// Development gateway only: asks the server to play the customer. Unavailable (404) against a real gateway.
  Future<Map<String, String>> simulate(String orderId) async {
    final d =
        _map(await _api.post('/payments/dev/simulate', {'orderId': orderId}));
    return {
      'orderId': d['orderId'] as String,
      'paymentId': d['paymentId'] as String,
      'signature': d['signature'] as String
    };
  }
}

class FamilyRepository {
  FamilyRepository(this._api);
  final ApiClient _api;
  Future<List<Dependent>> list() async =>
      parseList(await _api.get('/users/me/dependents'), Dependent.fromJson);
  Future<Dependent> add(
          {required String fullName,
          required String relationship,
          String? dob,
          String? gender}) async =>
      Dependent.fromJson(_map(await _api.post('/users/me/dependents', {
        'fullName': fullName.trim(),
        'relationship': relationship,
        if (dob != null && dob.isNotEmpty) 'dob': dob,
        if (gender != null && gender.isNotEmpty) 'gender': gender
      })));
  Future<void> remove(String id) async =>
      _api.delete('/users/me/dependents/$id');
}
