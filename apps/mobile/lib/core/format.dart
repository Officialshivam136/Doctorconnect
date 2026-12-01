import 'package:intl/intl.dart';

/// Integer paise to a rupee string with Indian digit grouping: 123456 -> ₹1,234.56, 50000 -> ₹500, 10000000 -> ₹1,00,000.
String rupees(int paise) {
  final neg = paise < 0;
  final abs = paise.abs();
  final whole = abs ~/ 100;
  final frac = abs % 100;
  var digits = whole.toString();
  if (digits.length > 3) {
    final last3 = digits.substring(digits.length - 3);
    var rest = digits.substring(0, digits.length - 3);
    final parts = <String>[];
    while (rest.length > 2) {
      parts.insert(0, rest.substring(rest.length - 2));
      rest = rest.substring(0, rest.length - 2);
    }
    if (rest.isNotEmpty) parts.insert(0, rest);
    digits = '${parts.join(',')},$last3';
  }
  return '${neg ? '-' : ''}₹$digits${frac == 0 ? '' : '.${frac.toString().padLeft(2, '0')}'}';
}

/// A typed rupee amount ("500", "499.50") to paise, or null when invalid. Integer arithmetic only.
int? toPaise(String input) {
  final m = RegExp(r'^\s*(\d{1,7})(?:\.(\d{1,2}))?\s*$').firstMatch(input);
  if (m == null) return null;
  return int.parse(m[1]!) * 100 + int.parse((m[2] ?? "").padRight(2, "0"));
}

/// Offsets of the time zones the app can show exactly. India has no daylight saving, so a fixed offset is exact.
/// A clinic in any other zone is shown in the phone's own time with its zone name, and says so.
const Map<String, int> _fixedOffsetMinutes = {
  'Asia/Kolkata': 330,
  'Asia/Calcutta': 330
};

bool isShownExactly(String tz) => _fixedOffsetMinutes.containsKey(tz);

DateTime _inZone(DateTime instant, String tz) {
  final off = _fixedOffsetMinutes[tz];
  final utc = instant.toUtc();
  return off == null ? instant.toLocal() : utc.add(Duration(minutes: off));
}

String _loc(String lang) => lang == 'hi' ? 'hi_IN' : 'en_IN';

String formatDateTime(DateTime instant, String tz, String lang) {
  final d = _inZone(instant, tz);
  final text = DateFormat('EEE, d MMM, h:mm a', _loc(lang)).format(d);
  return isShownExactly(tz) ? text : '$text ($tz)';
}

String formatTime(DateTime instant, String tz, String lang) =>
    DateFormat('h:mm a', _loc(lang)).format(_inZone(instant, tz));

String formatDay(String yyyyMmDd, String lang) =>
    DateFormat('EEE, d MMM', _loc(lang)).format(DateTime.utc(
        int.parse(yyyyMmDd.substring(0, 4)),
        int.parse(yyyyMmDd.substring(5, 7)),
        int.parse(yyyyMmDd.substring(8, 10))));

/// Today's date in India as YYYY-MM-DD, whatever the phone's own zone is set to.
String todayIst([DateTime? now]) =>
    _ymd((now ?? DateTime.now()).toUtc().add(const Duration(minutes: 330)));

String addDays(String yyyyMmDd, int n) => _ymd(DateTime.utc(
        int.parse(yyyyMmDd.substring(0, 4)),
        int.parse(yyyyMmDd.substring(5, 7)),
        int.parse(yyyyMmDd.substring(8, 10)))
    .add(Duration(days: n)));

String _ymd(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

int secondsUntil(DateTime target, [DateTime? now]) {
  final s = target.difference(now ?? DateTime.now()).inSeconds;
  return s < 0 ? 0 : s;
}

String mmss(int seconds) =>
    '${seconds ~/ 60}:${(seconds % 60).toString().padLeft(2, '0')}';
