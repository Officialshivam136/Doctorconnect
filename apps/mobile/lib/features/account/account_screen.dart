import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/l10n.dart';
import '../../state/providers.dart';
import '../../ui/common.dart';

class AccountScreen extends ConsumerStatefulWidget {
  const AccountScreen({super.key});
  @override
  ConsumerState<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends ConsumerState<AccountScreen> {
  final _name = TextEditingController();
  String? _seeded;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    final auth = ref.watch(authProvider);
    final user = auth.valueOrNull;
    if (auth.isLoading) return const LoadingView();
    if (user == null)
      return EmptyView(
          title: s.t('mobile.signInRequired'),
          action: FilledButton(
              onPressed: () => context.go('/login?next=/account'),
              child: Text(s.t('nav.signIn'))));
    if (_seeded != user.fullName) {
      _name.text = user.fullName;
      _seeded = user.fullName;
    }
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text(s.t('account.title'),
          style: Theme.of(context).textTheme.headlineSmall),
      Text(user.phone ?? user.email ?? '',
          style: const TextStyle(color: Brand.muted)),
      const SizedBox(height: 16),
      TextField(
          key: const Key('account-name'),
          controller: _name,
          textCapitalization: TextCapitalization.words,
          onChanged: (_) => setState(() {}),
          decoration: InputDecoration(labelText: s.t('account.name'))),
      if (_error != null)
        Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(_error!, style: const TextStyle(color: Brand.danger))),
      const SizedBox(height: 8),
      Align(
        alignment: Alignment.centerLeft,
        child: FilledButton(
          key: const Key('save-name'),
          onPressed: (_busy ||
                  _name.text.trim().length < 2 ||
                  _name.text.trim() == user.fullName)
              ? null
              : () async {
                  setState(() {
                    _busy = true;
                    _error = null;
                  });
                  try {
                    await ref
                        .read(authProvider.notifier)
                        .rename(_name.text.trim());
                    if (mounted)
                      ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(content: Text(s.t('account.saved'))));
                  } catch (e) {
                    if (mounted) setState(() => _error = errorText(s, e));
                  } finally {
                    if (mounted) setState(() => _busy = false);
                  }
                },
          child: Text(s.t('common.save')),
        ),
      ),
      const SizedBox(height: 24),
      Text(s.t('account.language'),
          style: const TextStyle(fontWeight: FontWeight.w600)),
      const SizedBox(height: 8),
      const LanguageToggle(),
      const SizedBox(height: 32),
      OutlinedButton.icon(
        key: const Key('sign-out'),
        icon: const Icon(Icons.logout),
        label: Text(s.t('nav.signOut')),
        onPressed: () async {
          final yes = await showDialog<bool>(
            context: context,
            builder: (ctx) => AlertDialog(
              title: Text(s.t('mobile.signOutTitle')),
              actions: [
                TextButton(
                    onPressed: () => Navigator.pop(ctx, false),
                    child: Text(s.t('common.cancel'))),
                FilledButton(
                    onPressed: () => Navigator.pop(ctx, true),
                    child: Text(s.t('nav.signOut')))
              ],
            ),
          );
          if (yes == true) await ref.read(authProvider.notifier).signOut();
        },
      ),
      const SizedBox(height: 24),
      Text(s.t('footer.note'),
          style: const TextStyle(fontSize: 12, color: Brand.muted)),
    ]);
  }
}
