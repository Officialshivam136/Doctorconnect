import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/l10n.dart';
import '../../state/providers.dart';
import '../../ui/common.dart';

const relationships = ['SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER'];

class FamilyScreen extends ConsumerWidget {
  const FamilyScreen({super.key});

  Future<void> _add(BuildContext context, WidgetRef ref) async {
    final s = ref.read(stringsProvider);
    final ok = await showDialog<bool>(
        context: context, builder: (_) => const _AddDependentDialog());
    if (ok == true) {
      ref.invalidate(dependentsProvider);
      if (context.mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(s.t('family.added'))));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(stringsProvider);
    final auth = ref.watch(authProvider);
    if (auth.isLoading) return const LoadingView();
    if (auth.valueOrNull == null)
      return EmptyView(
          title: s.t('mobile.signInRequired'),
          action: FilledButton(
              onPressed: () => context.go('/login?next=/family'),
              child: Text(s.t('nav.signIn'))));
    final list = ref.watch(dependentsProvider);
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
          key: const Key('add-family'),
          onPressed: () => _add(context, ref),
          icon: const Icon(Icons.add),
          label: Text(s.t('family.add'))),
      body: list.when(
        loading: () => const LoadingView(),
        error: (e, _) => ErrorView(
            error: e, onRetry: () => ref.invalidate(dependentsProvider)),
        data: (items) => items.isEmpty
            ? EmptyView(title: s.t('family.none'), hint: s.t('family.noneHint'))
            : ListView(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
                children: [
                    Text(s.t('family.subtitle'),
                        style: const TextStyle(color: Brand.muted)),
                    const SizedBox(height: 8),
                    for (final d in items)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Card(
                          child: ListTile(
                            title: Text(d.fullName),
                            subtitle: Text(
                                '${s.t('rel.${d.relationship}')}${d.dob != null ? ' · ${d.dob}' : ''}'),
                            trailing: IconButton(
                              tooltip: s.t('family.remove'),
                              icon: const Icon(Icons.delete_outline),
                              onPressed: () async {
                                final yes = await showDialog<bool>(
                                  context: context,
                                  builder: (ctx) => AlertDialog(
                                    title: Text(s.t('family.removeTitle')),
                                    content: Text(s.t('family.removeText',
                                        {'name': d.fullName})),
                                    actions: [
                                      TextButton(
                                          onPressed: () =>
                                              Navigator.pop(ctx, false),
                                          child: Text(s.t('common.cancel'))),
                                      FilledButton(
                                          onPressed: () =>
                                              Navigator.pop(ctx, true),
                                          child: Text(s.t('family.remove')))
                                    ],
                                  ),
                                );
                                if (yes != true) return;
                                try {
                                  await ref
                                      .read(familyRepoProvider)
                                      .remove(d.id);
                                  ref.invalidate(dependentsProvider);
                                } catch (e) {
                                  if (context.mounted)
                                    ScaffoldMessenger.of(context).showSnackBar(
                                        SnackBar(
                                            content: Text(errorText(s, e))));
                                }
                              },
                            ),
                          ),
                        ),
                      ),
                    Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: Text(s.t('family.privacy'),
                            style: const TextStyle(
                                fontSize: 12, color: Brand.muted))),
                  ]),
      ),
    );
  }
}

/// Owns its text controllers, so they live exactly as long as the dialog (disposing them from the caller breaks the closing animation).
class _AddDependentDialog extends ConsumerStatefulWidget {
  const _AddDependentDialog();
  @override
  ConsumerState<_AddDependentDialog> createState() =>
      _AddDependentDialogState();
}

class _AddDependentDialogState extends ConsumerState<_AddDependentDialog> {
  final _name = TextEditingController();
  final _dob = TextEditingController();
  String _rel = 'CHILD';
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _name.dispose();
    _dob.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    return AlertDialog(
      title: Text(s.t('family.add')),
      content: SingleChildScrollView(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          TextField(
              key: const Key('dep-name'),
              controller: _name,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: s.t('family.name'))),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            value: _rel,
            isExpanded: true,
            decoration: InputDecoration(labelText: s.t('family.relationship')),
            items: [
              for (final r in relationships)
                DropdownMenuItem(value: r, child: Text(s.t('rel.$r')))
            ],
            onChanged: (v) => setState(() => _rel = v ?? _rel),
          ),
          const SizedBox(height: 12),
          TextField(
              controller: _dob,
              keyboardType: TextInputType.datetime,
              decoration: InputDecoration(
                  labelText: s.t('family.dob'), hintText: 'YYYY-MM-DD')),
          if (_error != null)
            Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Semantics(
                    liveRegion: true,
                    child: Text(_error!,
                        style: const TextStyle(color: Brand.danger)))),
        ]),
      ),
      actions: [
        TextButton(
            onPressed: _busy ? null : () => Navigator.pop(context, false),
            child: Text(s.t('common.cancel'))),
        FilledButton(
          key: const Key('dep-save'),
          onPressed: _busy
              ? null
              : () async {
                  if (_name.text.trim().length < 2) return;
                  setState(() {
                    _busy = true;
                    _error = null;
                  });
                  try {
                    await ref.read(familyRepoProvider).add(
                        fullName: _name.text,
                        relationship: _rel,
                        dob: _dob.text.trim());
                    if (mounted) Navigator.pop(context, true);
                  } catch (e) {
                    if (mounted)
                      setState(() {
                        _error = errorText(s, e);
                        _busy = false;
                      });
                  }
                },
          child: Text(s.t('common.save')),
        ),
      ],
    );
  }
}
