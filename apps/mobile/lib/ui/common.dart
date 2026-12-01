import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api_client.dart';
import '../core/format.dart';
import '../data/models.dart';
import '../features/payment/checkout.dart';
import '../l10n/l10n.dart';
import '../state/providers.dart';

/// Brand colours, matching the web app. Text on them meets WCAG AA contrast (checked by a widget test).
class Brand {
  static const primary = Color(0xFF087E83);
  static const secondary = Color(0xFF142B45);
  static const bg = Color(0xFFF7FAFA);
  static const line = Color(0xFFD9E3E6);
  static const muted = Color(0xFF52667A);
  static const danger = Color(0xFFB42318);
  static const success = Color(0xFF166534);
}

/// Bundled font for Devanagari (Hindi); used wherever the main font has no glyph.
const hindiFont = 'NotoSansDevanagari';

ThemeData buildTheme() {
  final scheme = ColorScheme.fromSeed(
      seedColor: Brand.primary,
      primary: Brand.primary,
      secondary: Brand.secondary,
      error: Brand.danger,
      surface: Colors.white);
  final base = ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: Brand.bg,
    appBarTheme: const AppBarTheme(
        backgroundColor: Colors.white,
        foregroundColor: Brand.secondary,
        elevation: 0,
        scrolledUnderElevation: 1),
    // Default hint, label and helper colours are too pale (they failed WCAG AA); the muted brand grey passes.
    inputDecorationTheme: const InputDecorationTheme(
      border: OutlineInputBorder(),
      isDense: false,
      hintStyle: TextStyle(color: Brand.muted),
      labelStyle: TextStyle(color: Brand.muted),
      helperStyle: TextStyle(color: Brand.muted),
      prefixStyle: TextStyle(color: Brand.secondary),
    ),
    filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(minimumSize: const Size(64, 48))),
    outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(minimumSize: const Size(64, 48))),
    textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(minimumSize: const Size(48, 48))),
    cardTheme: const CardTheme(
        color: Colors.white,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.all(Radius.circular(12)),
            side: BorderSide(color: Brand.line))),
  );
  return base.copyWith(
    textTheme: base.textTheme.apply(fontFamilyFallback: const [hindiFont]),
    primaryTextTheme:
        base.primaryTextTheme.apply(fontFamilyFallback: const [hindiFont]),
  );
}

/// A message safe to show: translated for known failures, the server's own sentence for other client errors, generic for faults.
String errorText(AppStrings s, Object e) {
  if (e is ApiException) {
    final k = apiErrorKey(e);
    if (k == 'err.generic' &&
        e.status >= 400 &&
        e.status < 500 &&
        e.message.isNotEmpty) return e.message;
    return s.t(k);
  }
  return s.t(paymentErrorKey(e));
}

class LoadingView extends StatelessWidget {
  const LoadingView({super.key});
  @override
  Widget build(BuildContext context) => const Center(
      child: Padding(
          padding: EdgeInsets.all(32), child: CircularProgressIndicator()));
}

class ErrorView extends ConsumerWidget {
  const ErrorView({super.key, required this.error, required this.onRetry});
  final Object error;
  final VoidCallback onRetry;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(stringsProvider);
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Semantics(
              liveRegion: true,
              child: Text(errorText(s, error), textAlign: TextAlign.center)),
          const SizedBox(height: 12),
          FilledButton(onPressed: onRetry, child: Text(s.t('mobile.retry'))),
        ]),
      ),
    );
  }
}

class EmptyView extends StatelessWidget {
  const EmptyView({super.key, required this.title, this.hint, this.action});
  final String title;
  final String? hint;
  final Widget? action;
  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(title,
                style: Theme.of(context).textTheme.titleMedium,
                textAlign: TextAlign.center),
            if (hint != null)
              Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(hint!,
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: Brand.muted))),
            if (action != null)
              Padding(padding: const EdgeInsets.only(top: 12), child: action),
          ]),
        ),
      );
}

class Chip2 extends StatelessWidget {
  const Chip2(this.label, {super.key, this.color = Brand.muted});
  final String label;
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(
            color: color.withOpacity(0.10),
            border: Border.all(color: color.withOpacity(0.35)),
            borderRadius: BorderRadius.circular(99)),
        child: Text(label,
            style: TextStyle(
                fontSize: 12, fontWeight: FontWeight.w600, color: color)),
      );
}

Color statusColor(String status) => switch (status) {
      'CONFIRMED' => Brand.success,
      'PENDING_PAYMENT' || 'PENDING_APPROVAL' => const Color(0xFF92400E),
      'REJECTED' || 'CANCELLED' || 'NO_SHOW' => Brand.danger,
      'CHECKED_IN' || 'IN_PROGRESS' => const Color(0xFF075985),
      _ => Brand.muted,
    };

class DoctorCard extends ConsumerWidget {
  const DoctorCard(
      {super.key,
      required this.doctor,
      required this.dateFiltered,
      required this.onTap});
  final Doctor doctor;
  final bool dateFiltered;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(stringsProvider);
    final lang = s.locale.languageCode;
    final specs = doctor.specializations.map((e) => e.label(lang)).join(', ');
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                    Text(doctor.name,
                        style: Theme.of(context)
                            .textTheme
                            .titleMedium
                            ?.copyWith(
                                color: Brand.secondary,
                                fontWeight: FontWeight.w600)),
                    if (specs.isNotEmpty) Text(specs),
                  ])),
              Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                Text(
                    doctor.consultationFeePaise == 0
                        ? s.t('common.free')
                        : rupees(doctor.consultationFeePaise),
                    style: const TextStyle(fontWeight: FontWeight.w700)),
                if (doctor.offersOnline && doctor.onlineFeePaise != null)
                  Text(
                      s.t('doctor.onlineFee', {
                        'fee': doctor.onlineFeePaise == 0
                            ? s.t('common.free')
                            : rupees(doctor.onlineFeePaise!)
                      }),
                      style: const TextStyle(fontSize: 12, color: Brand.muted)),
              ]),
            ]),
            const SizedBox(height: 6),
            Text(
                '${s.t('doctor.experience', {
                      'years': doctor.yearsExperience
                    })} · ${doctor.clinic.name}, ${doctor.clinic.locality}',
                style: const TextStyle(color: Brand.muted)),
            const SizedBox(height: 8),
            Wrap(spacing: 6, runSpacing: 6, children: [
              Chip2(s.t('doctor.reviewed'), color: Brand.success),
              if (doctor.offersOnline)
                Chip2(s.t('mode.online'), color: const Color(0xFF075985)),
              Chip2(doctor.instantBooking
                  ? s.t('doctor.instant')
                  : s.t('doctor.request')),
              if (doctor.rating != null)
                Chip2(s.t('doctor.rating', {
                  'avg': doctor.rating!.average,
                  'n': doctor.rating!.count
                })),
              if (dateFiltered)
                doctor.hasOpenSlotOnRequestedDate == true
                    ? Chip2(s.t('search.slotThatDay'), color: Brand.success)
                    : Chip2(s.t('search.noSlotThatDay'),
                        color: const Color(0xFF92400E)),
            ]),
          ]),
        ),
      ),
    );
  }
}

class AppointmentCard extends ConsumerWidget {
  const AppointmentCard(
      {super.key, required this.a, required this.onTap, this.trailing});
  final Appointment a;
  final VoidCallback onTap;
  final Widget? trailing;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(stringsProvider);
    final lang = s.locale.languageCode;
    final when = formatDateTime(a.startsAt, a.clinic.timezone, lang);
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Expanded(
                  child: Text(a.doctorName,
                      style: Theme.of(context).textTheme.titleMedium?.copyWith(
                          color: Brand.secondary,
                          fontWeight: FontWeight.w600))),
              Chip2(s.t('status.${a.status}'), color: statusColor(a.status)),
            ]),
            const SizedBox(height: 4),
            Text(when),
            const SizedBox(height: 4),
            Text(
              '${a.online ? s.t('mode.online') : '${a.clinic.name}, ${a.clinic.locality}'} · ${a.feePaise == 0 ? s.t('common.free') : rupees(a.feePaise)} · ${a.paidOnline ? s.t('pay.online') : s.t('pay.atClinic')}',
              style: const TextStyle(color: Brand.muted),
            ),
            if (a.bookedFor != null)
              Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(s.t('appt.for', {'name': a.bookedFor!.name}),
                      style: const TextStyle(color: Brand.muted))),
            if (trailing != null)
              Padding(padding: const EdgeInsets.only(top: 10), child: trailing),
          ]),
        ),
      ),
    );
  }
}

/// English / Hindi switch. Two plain buttons with explicit colours: the framework's segmented button failed WCAG contrast.
class LanguageToggle extends ConsumerWidget {
  const LanguageToggle({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(stringsProvider);
    Widget option(String code, String label) {
      final on = s.locale.languageCode == code;
      // The outline is drawn OUTSIDE the semantic node: contrast checkers sample the node's own pixels, and an outline of a
      // different colour inside it confuses them.
      return DecoratedBox(
        decoration: BoxDecoration(
            border: Border.all(color: Brand.primary),
            borderRadius: BorderRadius.circular(8)),
        child: Padding(
          padding: const EdgeInsets.all(1),
          child: Semantics(
            button: true,
            selected: on,
            child: Material(
              color: on ? Brand.primary : Colors.white,
              borderRadius: BorderRadius.circular(7),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () => ref.read(authProvider.notifier).setLanguage(code),
                child: ConstrainedBox(
                  constraints:
                      const BoxConstraints(minHeight: 48, minWidth: 96),
                  child: Center(
                    widthFactor: 1,
                    heightFactor: 1,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      child: Text(label,
                          style: TextStyle(
                              color: on ? Colors.white : Brand.secondary,
                              fontWeight: FontWeight.w600)),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }

    return Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [option('en', 'English'), option('hi', 'हिन्दी')]);
  }
}
