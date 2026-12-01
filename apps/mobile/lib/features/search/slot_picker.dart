import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/format.dart';
import '../../data/models.dart';
import '../../l10n/l10n.dart';
import '../../state/providers.dart';
import '../../ui/common.dart';

const slotDays = 7;

final slotsProvider = FutureProvider.autoDispose
    .family<List<Slot>, (String, String)>((ref, key) => ref
        .watch(doctorRepoProvider)
        .slots(key.$1, date: key.$2, days: slotDays));

/// Real, currently-open slots from the server, a week at a time. The visit type and clinic come from the slot itself,
/// so what is shown is exactly what the booking request will contain. Times are shown in the clinic's own zone.
class SlotPicker extends ConsumerStatefulWidget {
  const SlotPicker(
      {super.key,
      required this.doctorId,
      required this.clinics,
      required this.offersOnline,
      required this.selected,
      required this.onPick,
      this.fixedMode});
  final String doctorId;
  final List<Clinic> clinics;
  final bool offersOnline;
  final Slot? selected;
  final ValueChanged<Slot> onPick;
  final String? fixedMode;
  @override
  ConsumerState<SlotPicker> createState() => _SlotPickerState();
}

class _SlotPickerState extends ConsumerState<SlotPicker> {
  String _start = todayIst();
  String _mode = 'IN_PERSON';
  String? _day;

  String get mode => widget.fixedMode ?? _mode;
  String _tz(String clinicId) =>
      widget.clinics
          .where((c) => c.id == clinicId)
          .map((c) => c.timezone)
          .firstOrNull ??
      'Asia/Kolkata';

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final lang = s.locale.languageCode;
    final async = ref.watch(slotsProvider((widget.doctorId, _start)));
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (widget.offersOnline && widget.fixedMode == null)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: SegmentedButton<String>(
            segments: [
              ButtonSegment(
                  value: 'IN_PERSON', label: Text(s.t('mode.inPerson'))),
              ButtonSegment(value: 'ONLINE', label: Text(s.t('mode.online')))
            ],
            selected: {_mode},
            onSelectionChanged: (v) => setState(() {
              _mode = v.first;
              _day = null;
            }),
          ),
        ),
      async.when(
        loading: () => const LoadingView(),
        error: (e, _) => ErrorView(
            error: e,
            onRetry: () =>
                ref.invalidate(slotsProvider((widget.doctorId, _start)))),
        data: (all) {
          final byDay = <String, List<Slot>>{};
          for (final x in all.where((x) => x.mode == mode)) {
            byDay.putIfAbsent(x.localDate, () => []).add(x);
          }
          final days = byDay.keys.toList()..sort();
          if (days.isEmpty) {
            return EmptyView(
                title: s.t('slots.none'),
                hint: s.t('slots.noneHint'),
                action: OutlinedButton(
                    onPressed: () => setState(() {
                          _start = addDays(_start, slotDays);
                          _day = null;
                        }),
                    child: Text(s.t('slots.nextWeek'))));
          }
          final active =
              (_day != null && byDay.containsKey(_day)) ? _day! : days.first;
          return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  height: MediaQuery.textScalerOf(context)
                      .scale(64)
                      .clamp(64.0, 160.0),
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    itemCount: days.length,
                    separatorBuilder: (_, __) => const SizedBox(width: 8),
                    itemBuilder: (_, i) => ChoiceChip(
                      key: Key('day-${days[i]}'),
                      selected: days[i] == active,
                      label: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Text(formatDay(days[i], lang)),
                            Text(
                                s.t('slots.count',
                                    {'n': byDay[days[i]]!.length}),
                                style: const TextStyle(fontSize: 11))
                          ]),
                      onSelected: (_) => setState(() => _day = days[i]),
                    ),
                  ),
                ),
                const SizedBox(height: 8),
                Semantics(
                  label: s.t('slots.times'),
                  child: Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final x in byDay[active]!)
                      ChoiceChip(
                        key: Key('slot-${x.startsAt.toIso8601String()}'),
                        selected: widget.selected?.startsAt == x.startsAt &&
                            widget.selected?.clinicId == x.clinicId,
                        label: Text(formatTime(
                                x.startsAt, _tz(x.clinicId), lang) +
                            (widget.clinics.length > 1
                                ? ' · ${widget.clinics.firstWhere((c) => c.id == x.clinicId).locality}'
                                : '')),
                        onSelected: (_) => widget.onPick(x),
                      ),
                  ]),
                ),
                Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      TextButton(
                          onPressed: _start.compareTo(todayIst()) <= 0
                              ? null
                              : () => setState(() {
                                    _start = addDays(_start, -slotDays);
                                    _day = null;
                                  }),
                          child: Text(s.t('slots.prevWeek'))),
                      TextButton(
                          onPressed: () => setState(() {
                                _start = addDays(_start, slotDays);
                                _day = null;
                              }),
                          child: Text(s.t('slots.nextWeek'))),
                    ]),
              ]);
        },
      ),
    ]);
  }
}
