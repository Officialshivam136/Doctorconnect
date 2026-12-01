import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/providers.dart';
import '../../ui/common.dart';

/// Patients sign in with a mobile number and a one-time code. (Doctors and clinic staff use the web dashboard.)
class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key, this.next});
  final String? next;
  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _phone = TextEditingController();
  final _code = TextEditingController();
  final _name = TextEditingController();
  String? _sentTo;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _phone.dispose();
    _code.dispose();
    _name.dispose();
    super.dispose();
  }

  /// Accepts 98XXXXXXXX, 9198XXXXXXXX and +9198XXXXXXXX; returns the 10 digits or null.
  static String? tenDigits(String raw) {
    var d = raw.replaceAll(RegExp(r'[\s-]'), '');
    if (d.startsWith('+91')) {
      d = d.substring(3);
    } else if (d.startsWith('91') && d.length == 12) {
      d = d.substring(2);
    }
    return RegExp(r'^[6-9]\d{9}$').hasMatch(d) ? d : null;
  }

  Future<void> _run(Future<void> Function() f) async {
    final s = ref.read(stringsProvider);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await f();
    } catch (e) {
      if (mounted) setState(() => _error = errorText(s, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(stringsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('login.title'))),
      body: SafeArea(
        child: ListView(padding: const EdgeInsets.all(20), children: [
          if (_error != null)
            Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Semantics(
                    liveRegion: true,
                    child: Text(_error!,
                        key: const Key('login-error'),
                        style: const TextStyle(color: Brand.danger)))),
          if (_sentTo == null) ...[
            Text(s.t('login.otpIntro')),
            const SizedBox(height: 16),
            TextField(
              key: const Key('phone-field'),
              controller: _phone,
              keyboardType: TextInputType.phone,
              autofillHints: const [AutofillHints.telephoneNumber],
              inputFormatters: [
                FilteringTextInputFormatter.allow(RegExp(r'[0-9+\s-]'))
              ],
              decoration: InputDecoration(
                  labelText: s.t('login.mobile'),
                  hintText: '98XXXXXXXX',
                  prefixText: '+91 '),
            ),
            const SizedBox(height: 16),
            FilledButton(
              key: const Key('send-code'),
              onPressed: _busy
                  ? null
                  : () {
                      final d = tenDigits(_phone.text);
                      if (d == null) {
                        setState(() => _error = s.t('login.phoneInvalid'));
                        return;
                      }
                      _run(() async {
                        await ref.read(authRepoProvider).requestOtp('+91$d');
                        if (mounted) setState(() => _sentTo = '+91$d');
                      });
                    },
              child: _busy
                  ? const SizedBox(
                      height: 20,
                      width: 20,
                      child: CircularProgressIndicator(strokeWidth: 2))
                  : Text(s.t('login.sendCode')),
            ),
          ] else ...[
            TextField(
              key: const Key('code-field'),
              controller: _code,
              keyboardType: TextInputType.number,
              autofillHints: const [AutofillHints.oneTimeCode],
              maxLength: 6,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(
                  labelText: s.t('login.codeSentTo', {'phone': _sentTo})),
            ),
            const SizedBox(height: 8),
            TextField(
              key: const Key('name-field'),
              controller: _name,
              textCapitalization: TextCapitalization.words,
              autofillHints: const [AutofillHints.name],
              decoration: InputDecoration(
                  labelText: s.t('login.nameFirstTime'),
                  helperText: s.t('login.nameHint')),
            ),
            const SizedBox(height: 16),
            FilledButton(
              key: const Key('verify'),
              onPressed: _busy
                  ? null
                  : () {
                      if (!RegExp(r'^\d{6}$').hasMatch(_code.text)) {
                        setState(() => _error = s.t('login.codeInvalid'));
                        return;
                      }
                      _run(() async {
                        await ref.read(authProvider.notifier).signIn(
                            phone: _sentTo!,
                            code: _code.text,
                            name: _name.text);
                        // The router sees the signed-in state and moves on (to `next` if there is one).
                      });
                    },
              child: _busy
                  ? const SizedBox(
                      height: 20,
                      width: 20,
                      child: CircularProgressIndicator(strokeWidth: 2))
                  : Text(s.t('login.verify')),
            ),
            TextButton(
                onPressed: _busy
                    ? null
                    : () => setState(() {
                          _sentTo = null;
                          _error = null;
                          _code.clear();
                        }),
                child: Text(s.t('login.differentNumber'))),
          ],
          const SizedBox(height: 24),
          const Align(alignment: Alignment.centerLeft, child: LanguageToggle()),
        ]),
      ),
    );
  }
}
