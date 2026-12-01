import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/format.dart';
import '../../data/models.dart';
import '../../l10n/l10n.dart';
import '../../state/providers.dart';
import '../../ui/common.dart';

class SearchQuery {
  const SearchQuery(
      {this.q = '',
      this.specialization,
      this.locality,
      this.mode,
      this.date,
      this.maxFeePaise,
      this.sort = 'relevance'});
  final String q;
  final String? specialization, locality, mode, date;
  final int? maxFeePaise;
  final String sort;

  SearchQuery copyWith(
          {String? q,
          Object? specialization = _keep,
          Object? locality = _keep,
          Object? mode = _keep,
          Object? date = _keep,
          Object? maxFeePaise = _keep,
          String? sort}) =>
      SearchQuery(
        q: q ?? this.q,
        specialization: identical(specialization, _keep)
            ? this.specialization
            : specialization as String?,
        locality:
            identical(locality, _keep) ? this.locality : locality as String?,
        mode: identical(mode, _keep) ? this.mode : mode as String?,
        date: identical(date, _keep) ? this.date : date as String?,
        maxFeePaise: identical(maxFeePaise, _keep)
            ? this.maxFeePaise
            : maxFeePaise as int?,
        sort: sort ?? this.sort,
      );
  static const _keep = Object();
  int get activeFilters =>
      [specialization, locality, mode, date, maxFeePaise]
          .where((e) => e != null)
          .length +
      (sort != 'relevance' ? 1 : 0);
}

class SearchState {
  const SearchState(
      {this.query = const SearchQuery(),
      this.items = const [],
      this.page = 0,
      this.totalPages = 1,
      this.total = 0,
      this.loading = false,
      this.error});
  final SearchQuery query;
  final List<Doctor> items;
  final int page, totalPages, total;
  final bool loading;
  final Object? error;
  bool get hasMore => page < totalPages;
  SearchState copyWith(
          {SearchQuery? query,
          List<Doctor>? items,
          int? page,
          int? totalPages,
          int? total,
          bool? loading,
          Object? error,
          bool clearError = false}) =>
      SearchState(
          query: query ?? this.query,
          items: items ?? this.items,
          page: page ?? this.page,
          totalPages: totalPages ?? this.totalPages,
          total: total ?? this.total,
          loading: loading ?? this.loading,
          error: clearError ? null : (error ?? this.error));
}

/// Pages through the server's results. A new search discards the old list so stale results never mix in.
class SearchController extends Notifier<SearchState> {
  int _generation = 0;

  @override
  SearchState build() {
    Future.microtask(() => search(const SearchQuery()));
    return const SearchState(loading: true);
  }

  Future<void> search(SearchQuery q) => _load(q, 1);
  Future<void> loadMore() => state.hasMore && !state.loading
      ? _load(state.query, state.page + 1)
      : Future.value();
  Future<void> refresh() => _load(state.query, 1);

  Future<void> _load(SearchQuery q, int page) async {
    final gen = ++_generation;
    state = state.copyWith(
        query: q,
        loading: true,
        clearError: true,
        items: page == 1 ? const [] : state.items);
    try {
      final r = await ref.read(doctorRepoProvider).search(
          q: q.q,
          specialization: q.specialization,
          locality: q.locality,
          mode: q.mode,
          date: q.date,
          maxFeePaise: q.maxFeePaise,
          sort: q.sort,
          page: page);
      if (gen != _generation) return; // a newer search started meanwhile
      state = state.copyWith(
          items: page == 1 ? r.items : [...state.items, ...r.items],
          page: r.page,
          totalPages: r.totalPages,
          total: r.total,
          loading: false);
    } catch (e) {
      if (gen != _generation) return;
      state = state.copyWith(loading: false, error: e);
    }
  }
}

final searchProvider =
    NotifierProvider<SearchController, SearchState>(SearchController.new);

class SearchScreen extends ConsumerStatefulWidget {
  const SearchScreen({super.key});
  @override
  ConsumerState<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends ConsumerState<SearchScreen> {
  final _text = TextEditingController();
  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 300)
        ref.read(searchProvider.notifier).loadMore();
    });
  }

  @override
  void dispose() {
    _text.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _filters(SearchQuery current) async {
    final result = await showModalBottomSheet<SearchQuery>(
        context: context,
        isScrollControlled: true,
        builder: (_) => _FilterSheet(initial: current));
    if (result != null)
      ref.read(searchProvider.notifier).search(result.copyWith(q: _text.text));
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final st = ref.watch(searchProvider);
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
        child: Row(children: [
          Expanded(
            child: TextField(
              key: const Key('search-field'),
              controller: _text,
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                  labelText: s.t('home.nameLabel'),
                  hintText: s.t('home.namePlaceholder'),
                  prefixIcon: const Icon(Icons.search)),
              onSubmitted: (v) => ref
                  .read(searchProvider.notifier)
                  .search(st.query.copyWith(q: v)),
            ),
          ),
          const SizedBox(width: 8),
          Badge(
            isLabelVisible: st.query.activeFilters > 0,
            label: Text('${st.query.activeFilters}'),
            child: IconButton.filledTonal(
                key: const Key('filters-button'),
                tooltip: s.t('search.title'),
                onPressed: () => _filters(st.query.copyWith(q: _text.text)),
                icon: const Icon(Icons.tune)),
          ),
        ]),
      ),
      Expanded(
        child: RefreshIndicator(
          onRefresh: () => ref.read(searchProvider.notifier).refresh(),
          child: _body(s, st),
        ),
      ),
    ]);
  }

  Widget _body(AppStrings s, SearchState st) {
    if (st.items.isEmpty && st.loading) return const LoadingView();
    if (st.items.isEmpty && st.error != null)
      return ListView(children: [
        SizedBox(
            height: 300,
            child: ErrorView(
                error: st.error!,
                onRetry: () => ref.read(searchProvider.notifier).refresh()))
      ]);
    if (st.items.isEmpty)
      return ListView(children: [
        SizedBox(
            height: 300,
            child: EmptyView(
                title: s.t('search.none'), hint: s.t('search.noneHint')))
      ]);
    return ListView.separated(
      controller: _scroll,
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      itemCount: st.items.length + 2,
      separatorBuilder: (_, __) => const SizedBox(height: 10),
      itemBuilder: (context, i) {
        if (i == 0)
          return Padding(
              padding: const EdgeInsets.only(bottom: 2),
              child: Text(s.t('search.count', {'n': st.total}),
                  style: const TextStyle(color: Brand.muted)));
        if (i == st.items.length + 1) {
          if (st.loading) return const LoadingView();
          if (st.error != null)
            return TextButton(
                onPressed: () => ref.read(searchProvider.notifier).loadMore(),
                child: Text(s.t('mobile.retry')));
          return st.hasMore
              ? TextButton(
                  onPressed: () => ref.read(searchProvider.notifier).loadMore(),
                  child: Text(s.t('mobile.loadMore')))
              : const SizedBox.shrink();
        }
        final d = st.items[i - 1];
        return DoctorCard(
            doctor: d,
            dateFiltered: st.query.date != null,
            onTap: () => context.push('/doctors/${d.id}'));
      },
    );
  }
}

class _FilterSheet extends ConsumerStatefulWidget {
  const _FilterSheet({required this.initial});
  final SearchQuery initial;
  @override
  ConsumerState<_FilterSheet> createState() => _FilterSheetState();
}

class _FilterSheetState extends ConsumerState<_FilterSheet> {
  late SearchQuery q = widget.initial;
  late final _fee = TextEditingController(
      text: q.maxFeePaise == null
          ? ''
          : (q.maxFeePaise! % 100 == 0
              ? '${q.maxFeePaise! ~/ 100}'
              : (q.maxFeePaise! / 100).toStringAsFixed(2)));
  String? _feeError;

  @override
  void dispose() {
    _fee.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final lang = s.locale.languageCode;
    final specs = ref.watch(specializationsProvider).valueOrNull ??
        const <Specialization>[];
    final places =
        ref.watch(localitiesProvider).valueOrNull ?? const <String>[];
    return Padding(
      padding: EdgeInsets.only(
          left: 16,
          right: 16,
          top: 16,
          bottom: MediaQuery.of(context).viewInsets.bottom + 16),
      child: SingleChildScrollView(
        child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(s.t('search.title'),
                  style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 12),
              DropdownButtonFormField<String?>(
                value: q.specialization,
                isExpanded: true,
                decoration:
                    InputDecoration(labelText: s.t('home.specialization')),
                items: [
                  DropdownMenuItem(
                      value: null, child: Text(s.t('home.anySpecialization'))),
                  for (final x in specs)
                    DropdownMenuItem(value: x.slug, child: Text(x.name(lang)))
                ],
                onChanged: (v) =>
                    setState(() => q = q.copyWith(specialization: v)),
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String?>(
                value: places.contains(q.locality) ? q.locality : null,
                isExpanded: true,
                decoration: InputDecoration(labelText: s.t('search.area')),
                items: [
                  DropdownMenuItem(
                      value: null, child: Text(s.t('search.anyArea'))),
                  for (final x in places)
                    DropdownMenuItem(value: x, child: Text(x))
                ],
                onChanged: (v) => setState(() => q = q.copyWith(locality: v)),
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String?>(
                value: q.mode,
                decoration: InputDecoration(labelText: s.t('search.visitType')),
                items: [
                  DropdownMenuItem(
                      value: null, child: Text(s.t('search.anyType'))),
                  DropdownMenuItem(
                      value: 'IN_PERSON', child: Text(s.t('mode.inPerson'))),
                  DropdownMenuItem(
                      value: 'ONLINE', child: Text(s.t('mode.online')))
                ],
                onChanged: (v) => setState(() => q = q.copyWith(mode: v)),
              ),
              const SizedBox(height: 12),
              Row(children: [
                Expanded(
                    child: Text(q.date == null
                        ? s.t('search.date')
                        : formatDay(q.date!, lang))),
                TextButton(
                  onPressed: () async {
                    final today = DateTime.parse('${todayIst()}T00:00:00Z');
                    final d = await showDatePicker(
                        context: context,
                        initialDate: today,
                        firstDate: today,
                        lastDate: today.add(const Duration(days: 60)));
                    if (d != null)
                      setState(() => q = q.copyWith(
                          date:
                              '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}'));
                  },
                  child: Text(s.t('search.date')),
                ),
                if (q.date != null)
                  IconButton(
                      tooltip: s.t('common.cancel'),
                      onPressed: () =>
                          setState(() => q = q.copyWith(date: null)),
                      icon: const Icon(Icons.clear)),
              ]),
              TextField(
                  controller: _fee,
                  keyboardType:
                      const TextInputType.numberWithOptions(decimal: true),
                  decoration: InputDecoration(
                      labelText: s.t('search.maxFee'), errorText: _feeError)),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                value: q.sort,
                decoration: InputDecoration(labelText: s.t('search.sort')),
                items: [
                  for (final e in {
                    'relevance': 'search.sortRelevance',
                    'fee_asc': 'search.sortFeeAsc',
                    'fee_desc': 'search.sortFeeDesc',
                    'experience': 'search.sortExperience'
                  }.entries)
                    DropdownMenuItem(value: e.key, child: Text(s.t(e.value)))
                ],
                onChanged: (v) => setState(() => q = q.copyWith(sort: v)),
              ),
              const SizedBox(height: 16),
              Row(children: [
                TextButton(
                    onPressed: () => Navigator.pop(context),
                    child: Text(s.t('common.cancel'))),
                const Spacer(),
                FilledButton(
                  key: const Key('apply-filters'),
                  onPressed: () {
                    int? fee;
                    if (_fee.text.trim().isNotEmpty) {
                      fee = toPaise(_fee.text);
                      if (fee == null) {
                        setState(() => _feeError = s.t('search.feeInvalid'));
                        return;
                      }
                    }
                    Navigator.pop(context, q.copyWith(maxFeePaise: fee));
                  },
                  child: Text(s.t('common.search')),
                ),
              ]),
            ]),
      ),
    );
  }
}

final localitiesProvider = FutureProvider<List<String>>(
    (ref) => ref.watch(doctorRepoProvider).localities());
