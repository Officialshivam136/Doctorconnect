# DoctorConnect — Product Requirements Document

**Market:** Noida, Uttar Pradesh, India (expansion: other Indian cities)
**Timezone / currency:** Asia/Kolkata / INR (stored as integer paise)
**Languages:** English, Hindi (i18n-ready for more)
**Platforms:** Responsive web, Android, iOS

## 1. Objective
Make discovering and booking verified healthcare professionals simple, reliable and accessible.

## 2. Personas and goals
| Persona | Key jobs |
|---|---|
| Patient | Find a doctor by city/locality/specialty, compare fee & experience, see real slots, book (instant or request), pay online or at clinic, manage appointments & family, review after visit |
| Doctor | Register, submit credentials, get verified, set fees & availability, accept/reject requests, run consultations |
| Clinic / Hospital admin | Register organization, manage branches, doctors, staff, schedules, calendar, reporting |
| Receptionist | Manage appointments for their clinic only; no clinical records |
| Platform admin | Verify providers, monitor payments/refunds, moderate reviews, complaints, analytics, audit |
| Support agent | Handle complaints; no default medical-record access |

## 3. Scope
Functional scope follows the master build brief (sections 9–17). Booking models: instant and request-based. Consultation: in-person and video. Patient registration/discovery is free at launch; provider subscriptions exist as a model but are not enforced at launch.

## 4. Non-negotiables
1. No two overlapping active bookings for one doctor (DB-enforced).
2. Payment success only from a verified server-side signal (webhook / server verification), never the frontend.
3. Only admin-approved providers are publicly bookable; never show unverified providers as verified.
4. Health data is accessible only with authorization + consent, and every access is logged.
5. No fabricated doctors, ratings or verification in production. Seed data is clearly fictional.
6. No ABDM/ABHA/Aadhaar features or claims until specifically implemented with safeguards.
7. No automated diagnosis or prescriptions.

## 5. Success metrics (initial)
Search→booking conversion, slot-hold→confirmed rate, % providers verified within SLA, no-show rate, payment success rate, P95 search latency < 400 ms.

## 6. Out of scope for MVP
In-app wallet, consultation recording, ABDM integration, insurance, e-prescriptions, lab bookings.

## 7. Open legal/compliance items (must be resolved before launch)
- DPDP Act 2023 & Rules: consent notices, phased commencement obligations, breach notification, retention/erasure. **Consult healthcare/privacy counsel.**
- Telemedicine Practice Guidelines (NMC) obligations for video consults.
- Credential verification process against State Medical Council / NMC registers (manual review initially).
- Razorpay merchant/marketplace (Route) onboarding and commission/GST treatment.
