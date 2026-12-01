import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../data/models.dart';
import '../../l10n/l10n.dart';
import '../../state/providers.dart';
import '../../ui/common.dart';

const _tabs = <String, List<String>>{
  'appt.upcoming': [
    'PENDING_PAYMENT',
    'PENDING_APPROVAL',
    'CONFIRMED',
    'CHECKED_IN',
    'IN_PROGRESS'
  ],
  'appt.past': ['COMPLETED', 'NO_SHOW'],
  'appt.closed': ['CANCELLED', 'REJECTED', 'EXPIRED'],
};

class AppointmentsScreen extends ConsumerWidget {
  const AppointmentsScreen({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(stringsProvider);
    final auth = ref.watch(authProvider);
    if (auth.isLoading) return const LoadingView();
    if (auth.valueOrNull == null)
      return EmptyView(
          title: s.t('mobile.signInRequired'),
          action: FilledButton(
              onPressed: () => context.go('/login?next=/appointments'),
              child: Text(s.t('nav.signIn'))));
    return DefaultTabController(
      length: _tabs.length,
      child: Column(children: [
        Material(
            color: Colors.white,
            child:
                TabBar(tabs: [for (final k in _tabs.keys) Tab(text: s.t(k))])),
        Expanded(
            child: TabBarView(children: [
          for (final e in _tabs.entries)
            AppointmentList(
                key: PageStorageKey(e.key),
                statuses: e.value,
                canBook: e.key == 'appt.upcoming')
        ])),
      ]),
    );
  }
}

class AppointmentList extends ConsumerStatefulWidget {
  const AppointmentList(
      {super.key, required this.statuses, this.canBook = false});
  final List<String> statuses;
  final bool canBook;
  @override
  ConsumerState<AppointmentList> createState() => _AppointmentListState();
}

class _AppointmentListState extends ConsumerState<AppointmentList>
    with AutomaticKeepAliveClientMixin {
  final List<Appointment> _items = [];
  int _page = 0, _totalPages = 1;
  bool _loading = true;
  Object? _error;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _load(1);
  }

  Future<void> _load(int page) async {
    setState(() {
      _loading = true;
      _error = null;
      if (page == 1) _items.clear();
    });
    try {
      final r = await ref
          .read(appointmentRepoProvider)
          .list(statuses: widget.statuses, page: page);
      if (!mounted) return;
      setState(() {
        _items.addAll(r.items);
        _page = r.page;
        _totalPages = r.totalPages;
        _loading = false;
      });
    } catch (e) {
      if (mounted)
        setState(() {
          _error = e;
          _loading = false;
        });
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final s = ref.watch(stringsProvider);
    if (_items.isEmpty && _loading) return const LoadingView();
    if (_items.isEmpty && _error != null)
      return ErrorView(error: _error!, onRetry: () => _load(1));
    if (_items.isEmpty) {
      return EmptyView(
          title: s.t('appt.none'),
          action: widget.canBook
              ? FilledButton(
                  onPressed: () => context.go('/'),
                  child: Text(s.t('appt.bookNew')))
              : null);
    }
    final sorted = [..._items]..sort((a, b) => widget.canBook
        ? a.startsAt.compareTo(b.startsAt)
        : b.startsAt.compareTo(a.startsAt));
    return RefreshIndicator(
      onRefresh: () => _load(1),
      child: ListView.separated(
        padding: const EdgeInsets.all(16),
        itemCount: sorted.length + 1,
        separatorBuilder: (_, __) => const SizedBox(height: 10),
        itemBuilder: (context, i) {
          if (i == sorted.length) {
            if (_loading) return const LoadingView();
            return _page < _totalPages
                ? TextButton(
                    onPressed: () => _load(_page + 1),
                    child: Text(s.t('mobile.loadMore')))
                : const SizedBox.shrink();
          }
          final a = sorted[i];
          return AppointmentCard(
              a: a,
              onTap: () => context.push('/appointments/${a.id}'),
              trailing: a.awaitingPayment
                  ? FilledButton(
                      onPressed: () =>
                          context.push('/appointments/${a.id}?pay=1'),
                      child: Text(s.t('appt.payNow')))
                  : null);
        },
      ),
    );
  }
}
