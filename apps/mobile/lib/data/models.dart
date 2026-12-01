// Shapes of the API responses the app uses. They mirror apps/api; the server stays the authority for every rule.

DateTime _dt(Object? v) => DateTime.parse(v as String).toUtc();
DateTime? _dtOpt(Object? v) => v == null ? null : _dt(v);
List<T> _list<T>(Object? v, T Function(Map<String, dynamic>) f) =>
    ((v as List?) ?? const [])
        .map((e) => f(e as Map<String, dynamic>))
        .toList();

class User {
  const User(
      {required this.id,
      required this.fullName,
      required this.role,
      this.email,
      this.phone,
      this.locale = 'en'});
  final String id, fullName, role, locale;
  final String? email, phone;
  factory User.fromJson(Map<String, dynamic> j) => User(
        id: j['id'] as String,
        fullName: j['fullName'] as String,
        role: j['role'] as String,
        email: j['email'] as String?,
        phone: j['phone'] as String?,
        locale: (j['locale'] as String?) ?? 'en',
      );
}

class Specialization {
  const Specialization({required this.slug, required this.nameEn, this.nameHi});
  final String slug, nameEn;
  final String? nameHi;
  String name(String lang) =>
      (lang == 'hi' && nameHi != null) ? nameHi! : nameEn;
  factory Specialization.fromJson(Map<String, dynamic> j) => Specialization(
      slug: j['slug'] as String,
      nameEn: j['nameEn'] as String,
      nameHi: j['nameHi'] as String?);
}

class Clinic {
  const Clinic(
      {required this.id,
      required this.name,
      required this.addressLine,
      required this.locality,
      required this.city,
      this.pincode,
      this.timezone = 'Asia/Kolkata',
      this.organizationName});
  final String id, name, addressLine, locality, city, timezone;
  final String? pincode, organizationName;
  factory Clinic.fromJson(Map<String, dynamic> j) => Clinic(
        id: j['id'] as String,
        name: j['name'] as String,
        addressLine: (j['addressLine'] as String?) ?? '',
        locality: (j['locality'] as String?) ?? '',
        city: (j['city'] as String?) ?? '',
        pincode: j['pincode'] as String?,
        timezone: (j['timezone'] as String?) ?? 'Asia/Kolkata',
        organizationName:
            (j['organization'] as Map<String, dynamic>?)?['name'] as String?,
      );
}

class DoctorSpec {
  const DoctorSpec({required this.name, this.nameHi});
  final String name;
  final String? nameHi;
  String label(String lang) =>
      (lang == 'hi' && nameHi != null) ? nameHi! : name;
}

class Rating {
  const Rating(this.average, this.count);
  final double average;
  final int count;
}

class Doctor {
  const Doctor({
    required this.id,
    required this.name,
    this.bio,
    required this.yearsExperience,
    required this.languages,
    required this.consultationFeePaise,
    this.onlineFeePaise,
    required this.offersOnline,
    this.payAtClinicEnabled = true,
    required this.instantBooking,
    this.rating,
    required this.clinics,
    required this.specializations,
    this.hasOpenSlotOnRequestedDate,
  });
  final String id, name;
  final String? bio;
  final int yearsExperience, consultationFeePaise;
  final int? onlineFeePaise;
  final List<String> languages;
  final bool offersOnline, payAtClinicEnabled, instantBooking;
  final bool? hasOpenSlotOnRequestedDate;
  final Rating? rating;
  final List<Clinic> clinics;
  final List<DoctorSpec> specializations;

  Clinic get clinic => clinics.first;

  /// Search results carry one clinic under `clinic`; the public profile carries `clinics`.
  factory Doctor.fromJson(Map<String, dynamic> j) {
    final r = j['rating'] as Map<String, dynamic>?;
    return Doctor(
      id: j['id'] as String,
      name: j['name'] as String,
      bio: j['bio'] as String?,
      yearsExperience: (j['yearsExperience'] as num).toInt(),
      languages: ((j['languages'] as List?) ?? const []).cast<String>(),
      consultationFeePaise: (j['consultationFeePaise'] as num).toInt(),
      onlineFeePaise: (j['onlineFeePaise'] as num?)?.toInt(),
      offersOnline: (j['offersOnline'] as bool?) ?? false,
      payAtClinicEnabled: (j['payAtClinicEnabled'] as bool?) ?? true,
      instantBooking: j['bookingMode'] == 'INSTANT',
      rating: r == null
          ? null
          : Rating(
              (r['average'] as num).toDouble(), (r['count'] as num).toInt()),
      clinics: j['clinics'] != null
          ? _list(j['clinics'], Clinic.fromJson)
          : [Clinic.fromJson(j['clinic'] as Map<String, dynamic>)],
      specializations: ((j['specializations'] as List?) ?? const [])
          .map((e) => DoctorSpec(
              name: (e as Map<String, dynamic>)['name'] as String,
              nameHi: e['nameHi'] as String?))
          .toList(),
      hasOpenSlotOnRequestedDate: j['hasOpenSlotOnRequestedDate'] as bool?,
    );
  }
}

class Slot {
  const Slot(
      {required this.startsAt,
      required this.endsAt,
      required this.clinicId,
      required this.mode,
      required this.localDate});
  final DateTime startsAt, endsAt;
  final String clinicId, mode, localDate;
  bool get online => mode == 'ONLINE';
  factory Slot.fromJson(Map<String, dynamic> j) => Slot(
      startsAt: _dt(j['startsAt']),
      endsAt: _dt(j['endsAt']),
      clinicId: j['clinicId'] as String,
      mode: j['mode'] as String,
      localDate: j['localDate'] as String);
}

class AppointmentActions {
  const AppointmentActions(
      {this.cancel = false,
      this.reschedule = false,
      this.answerProposal = false});
  final bool cancel, reschedule, answerProposal;
}

/// The state of a video visit, decided entirely by the server. [joinUrl] exists only in a join reply and is personal.
class VideoVisit {
  const VideoVisit(
      {required this.state,
      required this.opensAt,
      this.doctorPresent = false,
      this.patientWaiting = false,
      this.joinUrl});
  final String state; // UNAVAILABLE NOT_OPEN WAITING_ROOM READY OPEN ENDED
  final DateTime opensAt;
  final bool doctorPresent, patientWaiting;
  final String? joinUrl;

  factory VideoVisit.fromJson(Map<String, dynamic> j) => VideoVisit(
        state: j['state'] as String,
        opensAt: _dt(j['opensAt']),
        doctorPresent: j['doctorPresent'] == true,
        patientWaiting: j['patientWaiting'] == true,
        joinUrl: j['joinUrl'] as String?,
      );
}

/// A time the doctor or clinic proposes instead of the booked one. The booked time stays until the patient answers.
class Proposal {
  const Proposal(
      {required this.startsAt, required this.expiresAt, this.note});
  final DateTime startsAt, expiresAt;
  final String? note;
}

class BookedFor {
  const BookedFor(
      {required this.id, required this.name, required this.relationship});
  final String id, name, relationship;
}

class Appointment {
  const Appointment({
    required this.id,
    required this.status,
    required this.mode,
    required this.paymentMode,
    required this.startsAt,
    required this.endsAt,
    required this.feePaise,
    required this.doctorId,
    required this.doctorName,
    required this.clinic,
    this.bookedFor,
    this.reason,
    this.holdExpiresAt,
    this.cancelledBy,
    this.cancelledLate = false,
    this.rejectedReason,
    required this.rescheduleCount,
    required this.freeCancellationUntil,
    required this.actions,
    this.proposal,
  });
  final Proposal? proposal;
  final String id, status, mode, paymentMode, doctorId, doctorName;
  final DateTime startsAt, endsAt, freeCancellationUntil;
  final int feePaise, rescheduleCount;
  final Clinic clinic;
  final BookedFor? bookedFor;
  final String? reason, cancelledBy, rejectedReason;
  final DateTime? holdExpiresAt;
  final bool cancelledLate;
  final AppointmentActions actions;

  bool get awaitingPayment => status == 'PENDING_PAYMENT';
  bool get online => mode == 'ONLINE';
  bool get paidOnline => paymentMode == 'ONLINE';

  factory Appointment.fromJson(Map<String, dynamic> j) {
    final a = (j['actions'] as Map<String, dynamic>?) ?? const {};
    final b = j['bookedFor'] as Map<String, dynamic>?;
    final doc = j['doctor'] as Map<String, dynamic>;
    return Appointment(
      id: j['id'] as String,
      status: j['status'] as String,
      mode: j['mode'] as String,
      paymentMode: j['paymentMode'] as String,
      startsAt: _dt(j['startsAt']),
      endsAt: _dt(j['endsAt']),
      feePaise: (j['feePaise'] as num).toInt(),
      doctorId: doc['id'] as String,
      doctorName: doc['name'] as String,
      clinic: Clinic.fromJson(j['clinic'] as Map<String, dynamic>),
      bookedFor: b == null
          ? null
          : BookedFor(
              id: b['id'] as String,
              name: b['name'] as String,
              relationship: b['relationship'] as String),
      reason: j['reason'] as String?,
      holdExpiresAt: _dtOpt(j['holdExpiresAt']),
      cancelledBy: j['cancelledBy'] as String?,
      cancelledLate: (j['cancelledLate'] as bool?) ?? false,
      rejectedReason: j['rejectedReason'] as String?,
      rescheduleCount: (j['rescheduleCount'] as num?)?.toInt() ?? 0,
      freeCancellationUntil: _dt(j['freeCancellationUntil']),
      actions: AppointmentActions(
          cancel: (a['cancel'] as bool?) ?? false,
          reschedule: (a['reschedule'] as bool?) ?? false,
          answerProposal: (a['answerProposal'] as bool?) ?? false),
      proposal: j['proposal'] == null
          ? null
          : Proposal(
              startsAt: _dt((j['proposal'] as Map)['startsAt']),
              expiresAt: _dt((j['proposal'] as Map)['expiresAt']),
              note: (j['proposal'] as Map)['note'] as String?),
    );
  }
}

class PaymentOrder {
  const PaymentOrder(
      {required this.paymentId,
      required this.provider,
      required this.orderId,
      required this.keyId,
      required this.amountPaise,
      required this.currency,
      this.holdExpiresAt});
  final String paymentId, provider, orderId, keyId, currency;
  final int amountPaise;
  final DateTime? holdExpiresAt;
  factory PaymentOrder.fromJson(Map<String, dynamic> j) => PaymentOrder(
        paymentId: j['paymentId'] as String,
        provider: j['provider'] as String,
        orderId: j['orderId'] as String,
        keyId: j['keyId'] as String,
        amountPaise: (j['amountPaise'] as num).toInt(),
        currency: j['currency'] as String,
        holdExpiresAt: _dtOpt(j['holdExpiresAt']),
      );
}

class RefundInfo {
  const RefundInfo({required this.amountPaise, required this.status});
  final int amountPaise;
  final String status;
}

class PaymentView {
  const PaymentView(
      {required this.appointmentStatus,
      required this.paidPaise,
      required this.refunds,
      this.result});
  final String appointmentStatus;
  final int? paidPaise;
  final List<RefundInfo> refunds;
  final String? result;
  factory PaymentView.fromJson(Map<String, dynamic> j) {
    final pays = _list(j['payments'], (p) => p);
    final paid = pays
        .where((p) => const ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED']
            .contains(p['status']))
        .toList();
    return PaymentView(
      appointmentStatus: j['appointmentStatus'] as String,
      paidPaise:
          paid.isEmpty ? null : (paid.first['amountPaise'] as num).toInt(),
      refunds: [
        for (final p in pays)
          ..._list(
              p['refunds'],
              (r) => RefundInfo(
                  amountPaise: (r['amountPaise'] as num).toInt(),
                  status: r['status'] as String))
      ],
      result: j['result'] as String?,
    );
  }
}

class Dependent {
  const Dependent(
      {required this.id,
      required this.fullName,
      required this.relationship,
      this.dob,
      this.gender});
  final String id, fullName, relationship;
  final String? dob, gender;
  factory Dependent.fromJson(Map<String, dynamic> j) => Dependent(
      id: j['id'] as String,
      fullName: j['fullName'] as String,
      relationship: j['relationship'] as String,
      dob: j['dob'] as String?,
      gender: j['gender'] as String?);
}

class Paged<T> {
  const Paged(this.items, this.page, this.totalPages, this.total);
  final List<T> items;
  final int page, totalPages, total;
}

class SessionInfo {
  const SessionInfo({required this.user});
  final User user;
}

List<T> parseList<T>(Object? v, T Function(Map<String, dynamic>) f) =>
    _list(v, f);
