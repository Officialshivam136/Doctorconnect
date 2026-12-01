# DoctorConnect patient app (Flutter)

Patients sign in with a mobile code, find doctors, book (for themselves or a family member), pay, manage appointments and, once online consultations are switched on, join video visits. English and Hindi share their wording with the web app. Doctors, clinics and admins use the web app.

## Run
```bash
flutter pub get
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1   # Android emulator -> API on the host
```
Flutter 3.16.5 (Dart 3.2) is what this was built and tested with; packages are pinned to match.

## Wording
Strings are generated from `apps/web/messages`. After changing them run `node tool/gen_strings.mjs`; CI fails if the generated file is stale.

## Tests
```bash
flutter analyze
flutter test                      # unit + widget (contract tests skip without an API)
node tool/contract.mjs            # starts the real API + database, runs the contract tests, stops them
```

## Never verified here
Not run on an Android or iOS device, the native Razorpay sheet, secure storage on a device, and store packaging. See "Phase 7 report" in `docs/IMPLEMENTATION_PLAN.md`.
