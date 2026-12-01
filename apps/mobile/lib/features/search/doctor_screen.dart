import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_client.dart';
import '../../core/format.dart';
import '../../data/models.dart';
import '../../l10n/l10n.dart';
import '../../state/providers.dart';
import '../../ui/common.dart';
import 'slot_picker.dart';

final doctorProvider = FutureProvider.autoDispose.family<Doctor, String>(
    (ref, id) => ref.watch(doctorRepoProvider).doctor(id));

class DoctorScreen extends ConsumerStatefulWidget {
  const DoctorScreen({super.key, required this.doctorId});
  final String doctorId;
  @override
  ConsumerState<DoctorScreen> createState() => _DoctorScreenState();
}

class _DoctorScreenState extends ConsumerState<DoctorScreen> {
  Slot? _slot;

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final async = ref.watch(doctorProvider(widget.doctorId));
    return Scaffold(
      appBar: AppBar(title: Text(async.valueOrNull?.name ?? '')),
      body: SafeArea(
        child: async.when(
          loading: () => const LoadingView(),
          error: (e, _) => e is ApiException && e.isNotFound
              ? EmptyView(
                  title: s.t('doctor.notFound'),
                  hint: s.t('doctor.notFoundHint'))
              : ErrorView(
                  error: e,
                  onRetry: () =>
                      ref.invalidate(doctorProvider(widget.doctorId))),
          data: (d) => _content(s, d),
        ),
      ),
    );
  }

  Widget _content(AppStrings s, Doctor d) {
    final lang = s.locale.languageCode;
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text(d.specializations.map((e) => e.label(lang)).join(', '),
          style: const TextStyle(fontSize: 16)),
      const SizedBox(height: 8),
      Wrap(spacing: 6, runSpacing: 6, children: [
        Chip2(s.t('doctor.reviewed'), color: Brand.success),
        if (d.offersOnline)
          Chip2(s.t('mode.online'), color: const Color(0xFF075985)),
        Chip2(d.instantBooking ? s.t('doctor.instant') : s.t('doctor.request')),
      ]),
      if (d.bio != null)
        Padding(padding: const EdgeInsets.only(top: 12), child: Text(d.bio!)),
      const SizedBox(height: 12),
      Wrap(spacing: 24, runSpacing: 8, children: [
        _fact(s.t('doctor.experienceLabel'),
            s.t('doctor.experience', {'years': d.yearsExperience})),
        _fact(
            s.t('doctor.languages'),
            d.languages
                .map((l) => l == 'hi'
                    ? 'हिन्दी'
                    : l == 'en'
                        ? 'English'
                        : l)
                .join(', ')),
        _fact(
            s.t('doctor.fee'),
            '${d.consultationFeePaise == 0 ? s.t('common.free') : rupees(d.consultationFeePaise)}${d.offersOnline && d.onlineFeePaise != null ? ' · ${s.t('doctor.onlineFee', {
                    'fee': d.onlineFeePaise == 0
                        ? s.t('common.free')
                        : rupees(d.onlineFeePaise!)
                  })}' : ''}'),
      ]),
      const SizedBox(height: 16),
      Text(s.t('doctor.where'), style: Theme.of(context).textTheme.titleMedium),
      for (final c in d.clinics)
        Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Card(
                child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                              '${c.name}${c.organizationName != null ? ' · ${c.organizationName}' : ''}',
                              style:
                                  const TextStyle(fontWeight: FontWeight.w600)),
                          Text(
                              '${c.addressLine}, ${c.locality}, ${c.city} ${c.pincode ?? ''}',
                              style: const TextStyle(color: Brand.muted))
                        ])))),
      const SizedBox(height: 20),
      Text(s.t('slots.title'), style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: 8),
      SlotPicker(
          doctorId: d.id,
          clinics: d.clinics,
          offersOnline: d.offersOnline,
          selected: _slot,
          onPick: (x) => setState(() => _slot = x)),
      if (_slot != null)
        BookingForm(
            key: ValueKey('${_slot!.clinicId}-${_slot!.startsAt}'),
            doctor: d,
            slot: _slot!),
      const SizedBox(height: 20),
      Text(s.t('doctor.disclaimer'),
          style: const TextStyle(fontSize: 12, color: Brand.muted)),
    ]);
  }

  Widget _fact(String label, String value) => Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(label,
                style: const TextStyle(color: Brand.muted, fontSize: 12)),
            Text(value, style: const TextStyle(fontWeight: FontWeight.w600))
          ]);
}

/// The booking step for one chosen slot. The phone sends only ids and the chosen slot: the fee, the visit type's
/// availability and the slot's validity are all decided by the server.
class BookingForm extends ConsumerStatefulWidget {
  const BookingForm({super.key, required this.doctor, required this.slot});
  final Doctor doctor;
  final Slot slot;
  @override
  ConsumerState<BookingForm> createState() => _BookingFormState();
}

class _BookingFormState extends ConsumerState<BookingForm> {
  String _who = 'self';
  late String _pay = (widget.slot.online || !widget.doctor.payAtClinicEnabled)
      ? 'ONLINE'
      : 'PAY_AT_CLINIC';
  final _reason = TextEditingController();
  bool _consent = false;
  bool _busy = false;
  String? _error;
  // One key per booking intent: a double tap or a retry after a dropped connection returns the same booking.
  String _key = newIdempotencyKey();
  void _newIntent() => _key = newIdempotencyKey();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final s = ref.read(stringsProvider);
    if (ref.read(authProvider).valueOrNull == null) {
      context.push(
          '/login?next=${Uri.encodeComponent('/doctors/${widget.doctor.id}')}');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final a = await ref.read(appointmentRepoProvider).book(
            doctorId: widget.doctor.id,
            clinicId: widget.slot.clinicId,
            startsAt: widget.slot.startsAt,
            mode: widget.slot.mode,
            paymentMode: _pay,
            dependentId: _who == 'self' ? null : _who,
            reason: _reason.text,
            idempotencyKey: _key,
          );
      if (mounted)
        context.go('/appointments/${a.id}${a.awaitingPayment ? '?pay=1' : ''}');
    } catch (e) {
      if (mounted)
        setState(() {
          // The key is kept on purpose: if the reply was lost but the booking succeeded, a retry returns it instead of booking twice.
          _error = errorText(s, e);
        });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final lang = s.locale.languageCode;
    final d = widget.doctor;
    final clinic = d.clinics.firstWhere((c) => c.id == widget.slot.clinicId,
        orElse: () => d.clinic);
    final signedIn = ref.watch(authProvider).valueOrNull;
    final online = widget.slot.online;
    final fee = online
        ? (d.onlineFeePaise ?? d.consultationFeePaise)
        : d.consultationFeePaise;
    final deps = signedIn?.role == 'PATIENT'
        ? (ref.watch(dependentsProvider).valueOrNull ?? const <Dependent>[])
        : const <Dependent>[];
    final pay = online ? 'ONLINE' : _pay;
    if (signedIn != null && signedIn.role != 'PATIENT')
      return Padding(
          padding: const EdgeInsets.only(top: 12),
          child: Text(s.t('book.patientsOnly')));

    return Container(
      margin: const EdgeInsets.only(top: 16),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
          color: Colors.white,
          border: Border.all(color: Brand.line),
          borderRadius: BorderRadius.circular(12)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(s.t('book.title'), style: Theme.of(context).textTheme.titleMedium),
        const SizedBox(height: 4),
        Text(s.t('book.summary', {
          'when': formatDateTime(widget.slot.startsAt, clinic.timezone, lang),
          'where':
              online ? s.t('mode.online') : '${clinic.name}, ${clinic.locality}'
        })),
        if (deps.isNotEmpty) ...[
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            value: _who,
            decoration: InputDecoration(labelText: s.t('book.forWhom')),
            items: [
              DropdownMenuItem(value: 'self', child: Text(s.t('book.myself'))),
              for (final x in deps)
                DropdownMenuItem(
                    value: x.id,
                    child:
                        Text('${x.fullName} (${s.t('rel.${x.relationship}')})'))
            ],
            onChanged: (v) => setState(() {
              _who = v ?? 'self';
              _newIntent();
            }),
          ),
        ],
        const SizedBox(height: 12),
        if (!online && d.payAtClinicEnabled)
          RadioGroupLike(
            title: s.t('book.howPay'),
            value: _pay,
            options: {
              'PAY_AT_CLINIC': s.t('book.payClinic'),
              'ONLINE': s.t('book.payOnline', {'fee': rupees(fee)})
            },
            onChanged: (v) => setState(() {
              _pay = v;
              _newIntent();
            }),
          )
        else if (fee > 0)
          Text(s.t('book.payOnlineOnly', {'fee': rupees(fee)})),
        const SizedBox(height: 12),
        TextField(
          key: const Key('reason-field'),
          controller: _reason,
          maxLength: 500,
          maxLines: 3,
          onChanged: (_) => _newIntent(),
          decoration: InputDecoration(
              labelText: s.t('book.reason'),
              helperText: s.t('book.reasonHint'),
              helperMaxLines: 3),
        ),
        if (!d.instantBooking)
          Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(s.t('book.requestNote'),
                  style: const TextStyle(color: Brand.muted))),
        CheckboxListTile(
            key: const Key('consent'),
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            value: _consent,
            onChanged: (v) => setState(() => _consent = v ?? false),
            title: Text(s.t('book.consent'))),
        if (_error != null)
          Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Semantics(
                  liveRegion: true,
                  child: Text(_error!,
                      key: const Key('book-error'),
                      style: const TextStyle(color: Brand.danger)))),
        FilledButton(
          key: const Key('book-button'),
          onPressed: (!_consent || _busy) ? null : _submit,
          child: _busy
              ? const SizedBox(
                  height: 20,
                  width: 20,
                  child: CircularProgressIndicator(strokeWidth: 2))
              : Text(signedIn == null
                  ? s.t('book.signInToBook')
                  : !d.instantBooking
                      ? s.t('book.sendRequest')
                      : (pay == 'ONLINE' && fee > 0)
                          ? s.t('book.continuePay')
                          : s.t('book.confirm')),
        ),
      ]),
    );
  }
}

/// A labelled set of radio options (avoids the deprecated per-tile groupValue API surface across Flutter versions).
class RadioGroupLike extends StatelessWidget {
  const RadioGroupLike(
      {super.key,
      required this.title,
      required this.value,
      required this.options,
      required this.onChanged});
  final String title, value;
  final Map<String, String> options;
  final ValueChanged<String> onChanged;
  @override
  Widget build(BuildContext context) => Semantics(
        container: true,
        label: title,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
          for (final e in options.entries)
            RadioListTile<String>(
                key: Key('opt-${e.key}'),
                contentPadding: EdgeInsets.zero,
                dense: true,
                value: e.key,
                groupValue: value,
                onChanged: (v) => onChanged(v!),
                title: Text(e.value)),
        ]),
      );
}
