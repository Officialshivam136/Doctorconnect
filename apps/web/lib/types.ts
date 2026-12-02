// Shapes of the API responses the web app uses. They mirror apps/api; the server remains the authority.
export type Role = "PATIENT" | "DOCTOR" | "CLINIC_ADMIN" | "HOSPITAL_ADMIN" | "RECEPTIONIST" | "SUPPORT_AGENT" | "PLATFORM_ADMIN";
export type User = { id: string; fullName: string; role: Role; email: string | null; phone: string | null; locale: "en" | "hi" };

export type Specialization = { id: string; slug: string; nameEn: string; nameHi: string | null };
export type ClinicLite = { id: string; name: string; addressLine: string; locality: string; city: string; pincode?: string; state?: string; timezone?: string };

export type DoctorSummary = {
  id: string; name: string; bio: string | null; yearsExperience: number; languages: string[];
  consultationFeePaise: number; onlineFeePaise: number | null; offersOnline: boolean; bookingMode: "INSTANT" | "REQUEST";
  rating: { average: number; count: number } | null; clinic: ClinicLite; hasOpenSlotOnRequestedDate: boolean | null; distanceKm: number | null; verified: boolean; sponsored: boolean;
  specializations: { slug: string; name: string; nameHi?: string | null }[];
};
export type DoctorPublic = Omit<DoctorSummary, "clinic" | "hasOpenSlotOnRequestedDate"> & { payAtClinicEnabled: boolean; reviews: { rating: number; comment: string | null; createdAt: string }[]; clinics: (ClinicLite & { organization: { id: string; name: string } | null })[] };

export type Slot = { startsAt: string; endsAt: string; clinicId: string; mode: "IN_PERSON" | "ONLINE"; localDate: string };

export type AppointmentStatus = "PENDING_PAYMENT" | "PENDING_APPROVAL" | "CONFIRMED" | "CHECKED_IN" | "IN_PROGRESS" | "COMPLETED" | "REJECTED" | "CANCELLED" | "EXPIRED" | "NO_SHOW";
export type Appointment = {
  id: string; status: AppointmentStatus; mode: "IN_PERSON" | "ONLINE"; paymentMode: "ONLINE" | "PAY_AT_CLINIC";
  startsAt: string; endsAt: string; feePaise: number; doctor: { id: string; name: string }; clinic: ClinicLite & { timezone: string };
  bookedFor?: { id: string; name: string; relationship: string } | null;
  patient?: { name: string; relationship: string; bookedBy?: string };
  reason?: string; holdExpiresAt?: string; cancelledBy?: string; cancelledReason?: string | null; cancelledLate?: boolean; rejectedReason?: string | null;
  rescheduleCount: number; viewerRole: "PATIENT" | "DOCTOR" | "STAFF"; freeCancellationUntil: string;
  proposal?: { id: string; startsAt: string; endsAt: string; note: string | null; expiresAt: string };
  actions: { cancel: boolean; reschedule: boolean; approve: boolean; reject: boolean; checkIn: boolean; start: boolean; complete: boolean; noShow: boolean; proposeReschedule?: boolean; answerProposal?: boolean; withdrawProposal?: boolean };
};

export type PaymentOrder = { paymentId: string; provider: "RAZORPAY" | "MOCK"; orderId: string; keyId: string; amountPaise: number; currency: string; holdExpiresAt: string | null };
export type PaymentView = {
  appointmentId: string; appointmentStatus: AppointmentStatus;
  payments: { id: string; status: string; amountPaise: number; currency: string; capturedAt: string | null; refundedPaise: number; refunds: { id: string; amountPaise: number; status: "PENDING" | "PROCESSED" | "FAILED"; reason: string | null }[] }[];
};

export type Dependent = { id: string; fullName: string; relationship: string; dob: string | null; gender: string | null };

export type Rule = { id: string; doctorId: string; clinicId: string; weekday: number; startMinute: number; endMinute: number; slotMinutes: number; mode: "IN_PERSON" | "ONLINE"; active: boolean };
export type Leave = { id: string; startsAt: string; endsAt: string; reason?: string | null };

export type VerificationStatus = "DRAFT" | "SUBMITTED" | "UNDER_REVIEW" | "VERIFIED" | "REJECTED" | "SUSPENDED";
export type Clinic = ClinicLite & { organizationId: string | null; state: string; pincode: string; phone: string | null; latitude: number | null; longitude: number | null };
export type DoctorMe = {
  id: string; displayName: string; bio: string | null; yearsExperience: number; languages: string[]; consultationFeePaise: number; onlineFeePaise: number | null;
  offersOnline: boolean; payAtClinicEnabled: boolean; bookingMode: "INSTANT" | "REQUEST"; verificationStatus: VerificationStatus; publiclyBookable: boolean; updatedAt: string;
  specializations: { specialization: { slug: string; nameEn: string } }[] | { slug: string; nameEn: string }[];
  clinics: { clinic: Clinic }[]; user: { email: string | null; phone: string | null };
};
export type Credential = { id: string; type: string; registrationNo?: string | null; issuingBody?: string | null; scanStatus: string; createdAt: string };
export type UploadTicket = { key: string; uploadUrl: string; uploadMethod: "PUT" | "POST"; uploadFields: Record<string, string>; expiresInSec: number; maxBytes: number };

export type Org = { id: string; type: "CLINIC" | "HOSPITAL"; name: string; verificationStatus: VerificationStatus; memberRole: "OWNER" | "ADMIN" | "RECEPTIONIST" | "DOCTOR" };
export type OrgDoctor = { clinic: { id: string; name: string }; doctor: { id: string; displayName: string; verificationStatus: VerificationStatus; publiclyBookable: boolean; yearsExperience: number } };
export type Member = { id: string; userId: string; role: string; createdAt: string; user: { id: string; fullName: string; email: string | null; role: string } };
export type Invite = { id: string; email: string; role: string; clinicId: string | null; expiresAt: string; createdAt: string };

export type QueueItem = { id: string; name?: string; displayName?: string; type?: string; verificationStatus: VerificationStatus; updatedAt?: string; submittedAt?: string; createdAt?: string };
export type Overview = {
  awaitingReview: { doctors: number; organizations: number; reportedReviews: number; supportRequests: number };
  attention: { failedRefunds: number; refundsPendingOver30Min: number; failedOutboxEvents: number; outboxEventsStuckOver5Min: number; deadNotificationsLast7Days: number; notificationsQueuedOver15Min: number; capturedPaymentsNotApplied: number };
  bookingsCreatedToday: number; generatedAt: string;
};
export type AuditLog = { id: string; actorId: string | null; action: string; entity: string; entityId: string | null; metadata: unknown; createdAt: string };
export type RefundRow = { id: string; paymentId: string; amountPaise: number; status: "PENDING" | "PROCESSED" | "FAILED"; reason: string | null; attempts: number; lastError: string | null; createdAt: string };
export type Earnings = {
  currency: string; note: string;
  totals: { grossPaise: number; commissionPaise: number; netPaise: number; pendingNetPaise: number; settledNetPaise: number };
  entries: { id: string; visitDate: string; grossPaise: number; commissionPaise: number; netPaise: number; status: string; settledAt: string | null }[];
};

// ───────────── Reviews, visit summaries, notifications, support, account administration ─────────────
export type ReviewStatus = "PENDING" | "PUBLISHED" | "HIDDEN";
export type MyReview = { id: string; rating: number; comment: string | null; status: ReviewStatus; createdAt: string; editedAt: string | null };
export type ReviewState = { review: MyReview | null; canReview: boolean; canEdit: boolean; reviewableUntil: string | null };
export type DoctorReviews = {
  summary: { count: number; average: number | null; distribution: Record<"1" | "2" | "3" | "4" | "5", number> };
  reviews: (MyReview & { visitDate: string; reported: boolean })[];
};
export type AdminReview = MyReview & { hiddenReason: string | null; reportedAt: string | null; reportReason: string | null; doctor: { id: string; name: string }; visitDate: string };

export type Medicine = { name: string; dosage?: string; frequency?: string; duration?: string; instructions?: string };
export type Prescription = {
  id: string; status: "DRAFT" | "ISSUED"; version: number; issuedAt: string | null; amendedAt: string | null;
  diagnosis: string | null; advice: string | null; medicines: Medicine[]; followUpOn: string | null; privateNotes?: string | null;
  visit: {
    appointmentId: string; startsAt: string; mode: "IN_PERSON" | "ONLINE"; timezone: string; patientName: string;
    clinic: { name: string; addressLine: string; locality: string; city: string };
    doctor: { name: string; specializations: string[]; registrationNo: string | null; issuingBody: string | null };
  };
};
export type PrescriptionState = { prescription: Prescription | null; canEdit: boolean; canWrite?: boolean };
export type PrescriptionRow = { appointmentId: string; issuedAt: string; version: number; doctorName: string; visitDate: string; forName: string | null; diagnosis: string | null; medicineCount: number };

export type InboxItem = { id: string; template: string; title: string; body: string; appointmentId: string | null; complaintId: string | null; createdAt: string; readAt: string | null };
export type NotificationPrefs = { emailEnabled: boolean; smsEnabled: boolean; remindersEnabled: boolean };

export type ComplaintStatus = "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED";
export type ComplaintCategory = "APPOINTMENT" | "PAYMENT" | "DOCTOR" | "TECHNICAL" | "ACCOUNT" | "OTHER";
export type ComplaintSummary = { id: string; ticket: string; category: ComplaintCategory; subject: string; status: ComplaintStatus; createdAt: string; updatedAt: string; resolvedAt: string | null };
export type ComplaintDetail = ComplaintSummary & { appointmentId: string | null; messages: { id: string; from: "YOU" | "SUPPORT"; body: string; createdAt: string }[] };
export type StaffComplaintRow = ComplaintSummary & { filer: { id: string; name: string; role: Role }; assignedTo: { id: string; name: string } | null };
export type StaffComplaintDetail = ComplaintSummary & {
  filer: { id: string; name: string; role: Role; email: string | null; phone: string | null; status: string }; assignedTo: { id: string; name: string } | null;
  appointment: { id: string; startsAt: string; status: AppointmentStatus; doctorName: string } | null;
  messages: { id: string; internal: boolean; authorRole: Role; fromFiler: boolean; authorName: string; body: string; createdAt: string }[];
};

export type AdminUserRow = { id: string; fullName: string; email: string | null; phone: string | null; role: Role; status: "ACTIVE" | "SUSPENDED" | "PENDING_VERIFICATION"; createdAt: string; lastLoginAt: string | null };
export type AdminUserDetail = AdminUserRow & {
  mfaEnabled: boolean; locale: string;
  doctor: { id: string; displayName: string; verificationStatus: VerificationStatus; publiclyBookable: boolean } | null;
  organizations: { id: string; name: string; verificationStatus: VerificationStatus; memberRole: string }[];
  counts: { appointments: number; upcomingAsPatient: number; upcomingAsDoctor: number; supportRequests: number };
  suspension: { reason: string | null; at: string; by: string | null } | null;
};

export type ClinicPublic = ClinicLite & {
  state: string; pincode: string; organization: { name: string; type: string } | null;
  doctors: { id: string; name: string; yearsExperience: number; consultationFeePaise: number; offersOnline: boolean; specializations: { slug: string; name: string }[] }[];
};
