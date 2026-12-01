import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/format.dart';
import '../../data/models.dart';
import '../../l10n/l10n.dart';
import '../../state/providers.dart';
import '../../ui/common.dart';
import '../payment/checkout.dart';
import '../search/doctor_screen.dart';
import '../search/slot_picker.dart';

final appointmentProvider = FutureProvider.autoDispose
    .family<Appointment, String>(
        (ref, id) => ref.watch(appointmentRepoProvider).get(id));
final paymentViewProvider = FutureProvider.autoDispose
    .family<PaymentView, String>(
        (ref, id) => ref.watch(paymentRepoProvider).status(id));

class AppointmentDetailScreen extends ConsumerStatefulWidget {
  const AppointmentDetailScreen(
      {super.key, required this.appointmentId, this.justBooked = false});
  final String appointmentId;
  final bool justBooked;
  @override
  ConsumerState<AppointmentDetailScreen> createState() => _State();
}

/// The waiting room and join button for an online visit. The server decides who may join and when; this card shows its state
/// (refreshed every few seconds) and opens the personal link the server returns.
class VideoVisitCard extends ConsumerStatefulWidget {
  const VideoVisitCard(
      {super.key,
      required this.appointmentId,
      required this.timezone,
      required this.lang});
  final String appointmentId, timezone, lang;
  @override
  ConsumerState<VideoVisitCard> createState() => _VideoState();
}

class _VideoState extends ConsumerState<VideoVisitCard> {
  VideoVisit? _v;
  Object? _error;
  bool _busy = false;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _load();
    _poll = Timer.periodic(const Duration(seconds: 5), (_) => _load());
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final v = await ref.read(appointmentRepoProvider).video(widget.appointmentId);
      if (mounted) setState(() => _v = v);
    } catch (_) {
      // A missed refresh keeps the last known state; the join button reports real failures.
    }
  }

  Future<void> _join() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final v = await ref.read(appointmentRepoProvider).joinVideo(widget.appointmentId);
      if (v.joinUrl != null) await ref.read(urlLauncherProvider)(Uri.parse(v.joinUrl!));
      if (mounted) setState(() => _v = v.joinUrl == null ? v : _v);
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final v = _v;
    if (v == null || v.state == 'UNAVAILABLE') return const SizedBox.shrink();
    final canJoin = const ['WAITING_ROOM', 'READY', 'OPEN'].contains(v.state);
    final message = switch (v.state) {
      'ENDED' => s.t('video.ended'),
      'NOT_OPEN' => s.t('video.notOpen', {
          'time': formatDateTime(v.opensAt, widget.timezone, widget.lang)
        }),
      'WAITING_ROOM' =>
        v.patientWaiting ? s.t('video.waiting') : s.t('video.waitingIntro'),
      _ => s.t('video.ready'),
    };
    final label = v.state == 'WAITING_ROOM'
        ? (v.patientWaiting ? s.t('video.checkAgain') : s.t('video.enterWaiting'))
        : s.t('video.join');
    return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Card(
            child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(s.t('video.title'),
                          style: Theme.of(context).textTheme.titleSmall),
                      const SizedBox(height: 4),
                      Text(message, key: const Key('video-message')),
                      if (_error != null) ...[
                        const SizedBox(height: 8),
                        Text(errorText(s, _error!),
                            style: const TextStyle(color: Brand.danger))
                      ],
                      if (canJoin) ...[
                        const SizedBox(height: 12),
                        FilledButton(
                            key: const Key('video-join'),
                            onPressed: _busy ? null : _join,
                            child: Text(label))
                      ],
                    ]))));
  }
}

class _State extends ConsumerState<AppointmentDetailScreen> {
  Timer? _tick, _poll;
  int _left = 0;
  bool _paying = false, _waiting = false;
  String? _payError;
  bool _sawPayment = false;

  void _refresh() {
    ref.invalidate(appointmentProvider(widget.appointmentId));
    ref.invalidate(paymentViewProvider(widget.appointmentId));
  }

  @override
  void dispose() {
    _tick?.cancel();
    _poll?.cancel();
    super.dispose();
  }

  void _startCountdown(DateTime until) {
    _tick?.cancel();
    _left = secondsUntil(until);
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() => _left = secondsUntil(until));
    });
  }

  Future<void> _pay(Appointment a) async {
    final s = ref.read(stringsProvider);
    setState(() {
      _paying = true;
      _payError = null;
    });
    try {
      final outcome = await runPayment(
          payments: ref.read(paymentRepoProvider),
          launcher: ref.read(checkoutProvider),
          appointmentId: a.id);
      if (!mounted) return;
      switch (outcome) {
        case PayOutcome.confirmed:
          _sawPayment = true;
          _refresh();
        case PayOutcome.failed:
          setState(() => _payError = s.t('pay.failed'));
        case PayOutcome.pending:
          _sawPayment = true;
          _watchForConfirmation();
      }
    } catch (e) {
      if (mounted) setState(() => _payError = s.t(paymentErrorKey(e)));
    } finally {
      if (mounted) setState(() => _paying = false);
    }
  }

  /// Paid but not yet confirmed by the gateway: keep asking the server (never decide locally) for up to a minute.
  void _watchForConfirmation() {
    setState(() => _waiting = true);
    var tries = 0;
    _poll?.cancel();
    _poll = Timer.periodic(const Duration(seconds: 2), (t) async {
      tries++;
      try {
        final v =
            await ref.read(paymentRepoProvider).status(widget.appointmentId);
        if (v.appointmentStatus != 'PENDING_PAYMENT' || tries > 30) {
          t.cancel();
          if (mounted) {
            setState(() => _waiting = false);
            _refresh();
          }
        }
      } catch (_) {/* keep trying */}
    });
  }

  bool _answering = false;
  Future<void> _answer(Appointment a, AppStrings s, bool accept) async {
    setState(() => _answering = true);
    try {
      await ref.read(appointmentRepoProvider).answerProposal(a.id, accept: accept);
      _refresh();
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
            content: Text(s.t(accept ? 'proposal.accepted' : 'proposal.declined'))));
    } catch (e) {
      _refresh();
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(errorText(s, e))));
    } finally {
      if (mounted) setState(() => _answering = false);
    }
  }

  Widget _proposalCard(Appointment a, AppStrings s, String lang) {
    final p = a.proposal!;
    String when(DateTime d) => formatDateTime(d, a.clinic.timezone, lang);
    return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Card(
            key: const Key('proposal-card'),
            child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(s.t('proposal.title'),
                          style: Theme.of(context).textTheme.titleSmall),
                      const SizedBox(height: 4),
                      Text(s.t('proposal.body', {
                        'doctor': a.doctorName,
                        'time': when(p.startsAt),
                        'current': when(a.startsAt)
                      })),
                      if (p.note != null && p.note!.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Text(s.t('proposal.note', {'note': p.note}))
                      ],
                      const SizedBox(height: 8),
                      Text(s.t('proposal.expires', {'time': when(p.expiresAt)})),
                      const SizedBox(height: 8),
                      Text(s.t('proposal.declineHint')),
                      const SizedBox(height: 12),
                      Wrap(spacing: 12, runSpacing: 8, children: [
                        FilledButton(
                            key: const Key('proposal-accept'),
                            onPressed:
                                _answering ? null : () => _answer(a, s, true),
                            child: Text(s.t('proposal.accept'))),
                        OutlinedButton(
                            key: const Key('proposal-decline'),
                            onPressed:
                                _answering ? null : () => _answer(a, s, false),
                            child: Text(s.t('proposal.decline'))),
                      ]),
                    ]))));
  }

  Future<void> _cancel(Appointment a, AppStrings s) async {
    final reason = await showDialog<String>(
        context: context, builder: (_) => _CancelDialog(appointment: a));
    if (reason == null) return; // kept the appointment
    try {
      await ref.read(appointmentRepoProvider).cancel(a.id, reason: reason);
      _refresh();
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(s.t('appt.cancelled'))));
    } catch (e) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(errorText(s, e))));
    }
  }

  Future<void> _reschedule(Appointment a, AppStrings s) async {
    final done = await showModalBottomSheet<bool>(
        context: context,
        isScrollControlled: true,
        builder: (_) => _RescheduleSheet(appointment: a));
    if (done == true) {
      _refresh();
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(s.t('appt.rescheduled'))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final lang = s.locale.languageCode;
    final async = ref.watch(appointmentProvider(widget.appointmentId));
    return Scaffold(
      appBar: AppBar(
          title: Text(async.valueOrNull?.doctorName ?? s.t('appt.title'))),
      body: SafeArea(
        child: async.when(
          loading: () => const LoadingView(),
          error: (e, _) => e is ApiException && e.isNotFound
              ? EmptyView(title: s.t('appt.notFound'))
              : ErrorView(error: e, onRetry: _refresh),
          data: (a) {
            if (a.awaitingPayment && a.holdExpiresAt != null && _tick == null)
              WidgetsBinding.instance.addPostFrameCallback(
                  (_) => _startCountdown(a.holdExpiresAt!));
            final pay = a.paidOnline
                ? ref.watch(paymentViewProvider(a.id)).valueOrNull
                : null;
            return ListView(padding: const EdgeInsets.all(16), children: [
              Row(children: [
                Expanded(
                    child: Text(
                        formatDateTime(a.startsAt, a.clinic.timezone, lang),
                        style: Theme.of(context).textTheme.titleMedium)),
                Chip2(s.t('status.${a.status}'), color: statusColor(a.status))
              ]),
              const SizedBox(height: 12),
              Card(
                  child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            _row(
                                s.t('appt.where'),
                                a.online
                                    ? s.t('mode.online')
                                    : '${a.clinic.name}, ${a.clinic.addressLine}, ${a.clinic.locality}'),
                            _row(s.t('appt.fee'),
                                '${a.feePaise == 0 ? s.t('common.free') : rupees(a.feePaise)} · ${a.paidOnline ? s.t('pay.online') : s.t('pay.atClinic')}'),
                            if (a.bookedFor != null)
                              _row(s.t('appt.forLabel'), a.bookedFor!.name),
                            if (a.reason != null)
                              _row(s.t('appt.reason'), a.reason!),
                          ]))),
              const SizedBox(height: 12),
              if (a.proposal != null && a.actions.answerProposal)
                _proposalCard(a, s, lang),
              if (a.awaitingPayment) _paymentCard(a, s),
              if (a.online &&
                  const ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED']
                      .contains(a.status))
                VideoVisitCard(
                    appointmentId: a.id, timezone: a.clinic.timezone, lang: lang),
              if (a.status == 'PENDING_APPROVAL')
                Text(pay?.paidPaise != null
                    ? s.t('appt.awaitingApprovalPaid')
                    : s.t('appt.awaitingApproval')),
              if (a.status == 'REJECTED')
                Text(
                    '${s.t('appt.rejected')}${a.rejectedReason != null ? ' ${a.rejectedReason}' : ''}',
                    style: const TextStyle(color: Brand.danger)),
              if (a.status == 'EXPIRED') Text(s.t('appt.expired')),
              if (a.status == 'CANCELLED')
                Text(s.t(a.cancelledBy == 'PATIENT'
                    ? 'appt.cancelledByYou'
                    : 'appt.cancelledByProvider')),
              if (widget.justBooked && _sawPayment && a.status == 'CONFIRMED')
                Text(s.t('appt.paidConfirmed'),
                    key: const Key('paid-confirmed'),
                    style: const TextStyle(color: Brand.success)),
              if (pay?.paidPaise != null) ...[
                const SizedBox(height: 12),
                Card(
                    child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(s.t('appt.payment'),
                                  style: const TextStyle(
                                      fontWeight: FontWeight.w700)),
                              Text(s.t('appt.paidAmount',
                                  {'amount': rupees(pay!.paidPaise!)})),
                              for (final r in pay.refunds)
                                Text(
                                    s.t('appt.refundLine', {
                                      'amount': rupees(r.amountPaise),
                                      'status': s.t('refund.${r.status}')
                                    }),
                                    key: const Key('refund-line')),
                            ]))),
              ],
              if (a.actions.cancel || a.actions.reschedule) ...[
                const SizedBox(height: 16),
                Wrap(spacing: 12, runSpacing: 8, children: [
                  if (a.actions.reschedule)
                    OutlinedButton(
                        key: const Key('reschedule-button'),
                        onPressed: () => _reschedule(a, s),
                        child: Text(s.t('appt.reschedule'))),
                  if (a.actions.cancel)
                    OutlinedButton(
                        key: const Key('cancel-button'),
                        style: OutlinedButton.styleFrom(
                            foregroundColor: Brand.danger),
                        onPressed: () => _cancel(a, s),
                        child: Text(s.t('appt.cancel'))),
                ]),
              ],
            ]);
          },
        ),
      ),
    );
  }

  Widget _row(String label, String value) => Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(label, style: const TextStyle(color: Brand.muted, fontSize: 12)),
        Text(value)
      ]));

  Widget _paymentCard(Appointment a, AppStrings s) {
    final expired = a.holdExpiresAt != null && _left == 0 && _tick != null;
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
          color: const Color(0xFFFFFBEB),
          border: Border.all(color: const Color(0xFFFDE68A)),
          borderRadius: BorderRadius.circular(12)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(s.t('pay.due', {'amount': rupees(a.feePaise)}),
            style: const TextStyle(fontWeight: FontWeight.w700)),
        if (a.holdExpiresAt != null && _tick != null)
          Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Semantics(
                  child: Text(expired
                      ? s.t('pay.holdExpired')
                      : s.t('pay.holdLeft', {'time': mmss(_left)})))),
        if (_payError != null)
          Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Semantics(
                  liveRegion: true,
                  child: Text(_payError!,
                      key: const Key('pay-error'),
                      style: const TextStyle(color: Brand.danger)))),
        if (_waiting)
          Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(s.t('pay.waiting'))),
        const SizedBox(height: 12),
        FilledButton(
            key: const Key('pay-button'),
            onPressed: (_paying || _waiting || expired) ? null : () => _pay(a),
            child: _paying
                ? const SizedBox(
                    height: 20,
                    width: 20,
                    child: CircularProgressIndicator(strokeWidth: 2))
                : Text(s.t('pay.payNow', {'amount': rupees(a.feePaise)}))),
        const SizedBox(height: 6),
        Text(s.t('pay.secureNote'),
            style: const TextStyle(fontSize: 12, color: Brand.muted)),
      ]),
    );
  }
}

class _RescheduleSheet extends ConsumerStatefulWidget {
  const _RescheduleSheet({required this.appointment});
  final Appointment appointment;
  @override
  ConsumerState<_RescheduleSheet> createState() => _RescheduleSheetState();
}

class _RescheduleSheetState extends ConsumerState<_RescheduleSheet> {
  Slot? _slot;
  bool _busy = false;
  String? _error;
  String _key = newIdempotencyKey();

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final a = widget.appointment;
    final doctor = ref.watch(doctorProvider(a.doctorId));
    return Padding(
      padding: EdgeInsets.only(
          left: 16,
          right: 16,
          top: 16,
          bottom: MediaQuery.of(context).viewInsets.bottom + 16),
      child: SingleChildScrollView(
        child: doctor.when(
          loading: () => const LoadingView(),
          error: (e, _) => ErrorView(
              error: e,
              onRetry: () => ref.invalidate(doctorProvider(a.doctorId))),
          data: (d) => Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(s.t('appt.rescheduleTitle'),
                    style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 4),
                Text(s.t('appt.rescheduleHint',
                    {'n': (2 - a.rescheduleCount).clamp(0, 2)})),
                const SizedBox(height: 12),
                SlotPicker(
                    doctorId: d.id,
                    clinics: d.clinics,
                    offersOnline: d.offersOnline,
                    fixedMode: a.mode,
                    selected: _slot,
                    onPick: (x) => setState(() {
                          _slot = x;
                          _key = newIdempotencyKey();
                        })),
                if (_error != null)
                  Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(_error!,
                          style: const TextStyle(color: Brand.danger))),
                const SizedBox(height: 12),
                Wrap(
                    alignment: WrapAlignment.end,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: 8,
                    children: [
                      TextButton(
                          onPressed: () => Navigator.pop(context, false),
                          child: Text(s.t('common.close'))),
                      FilledButton(
                        key: const Key('reschedule-confirm'),
                        onPressed: (_slot == null || _busy)
                            ? null
                            : () async {
                                setState(() {
                                  _busy = true;
                                  _error = null;
                                });
                                try {
                                  await ref
                                      .read(appointmentRepoProvider)
                                      .reschedule(a.id,
                                          startsAt: _slot!.startsAt,
                                          clinicId: _slot!.clinicId,
                                          idempotencyKey: _key);
                                  if (context.mounted)
                                    Navigator.pop(context, true);
                                } catch (e) {
                                  if (mounted)
                                    setState(() {
                                      _error = errorText(s,
                                          e); // the key is kept: a retry after a lost reply must not move the booking twice
                                    });
                                } finally {
                                  if (mounted) setState(() => _busy = false);
                                }
                              },
                        child: Text(s.t('appt.rescheduleConfirm')),
                      ),
                    ]),
              ]),
        ),
      ),
    );
  }
}

/// Explains the refund rule before the person confirms. Owns its text controller.
class _CancelDialog extends ConsumerStatefulWidget {
  const _CancelDialog({required this.appointment});
  final Appointment appointment;
  @override
  ConsumerState<_CancelDialog> createState() => _CancelDialogState();
}

class _CancelDialogState extends ConsumerState<_CancelDialog> {
  final _reason = TextEditingController();
  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final a = widget.appointment;
    final late = DateTime.now().isAfter(a.freeCancellationUntil);
    final when = formatDateTime(
        a.freeCancellationUntil, a.clinic.timezone, s.locale.languageCode);
    return AlertDialog(
      title: Text(s.t('appt.cancelTitle')),
      content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (a.status == 'CONFIRMED' && a.feePaise > 0 && a.paidOnline)
              Text(
                  s.t(late ? 'appt.cancelLate' : 'appt.cancelFree',
                      {'time': when}),
                  style: TextStyle(
                      color: late ? const Color(0xFF92400E) : Brand.success)),
            const SizedBox(height: 8),
            TextField(
                controller: _reason,
                maxLength: 300,
                decoration:
                    InputDecoration(labelText: s.t('appt.cancelReason'))),
          ]),
      actions: [
        TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text(s.t('appt.keep'))),
        FilledButton(
            onPressed: () => Navigator.pop(context, _reason.text),
            child: Text(s.t('appt.cancelConfirm'))),
      ],
    );
  }
}
