import express, { type Express } from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import { pinoHttp } from "pino-http";
import type { PrismaClient } from "@prisma/client";
import type { Config } from "./platform/config.js";
import type { Logger } from "./platform/logger.js";
import { errorHandler, notFoundHandler, requestId, reqId, type ErrorReporter } from "./platform/http.js";
import type { Store } from "express-rate-limit";
import { authenticate } from "./platform/auth.middleware.js";
import type { InviteSender, OtpSender } from "./adapters/notify.js";
import type { StorageProvider } from "./adapters/storage.js";
import type { MalwareScanner } from "./adapters/scanner.js";
import type { PaymentGateway } from "./adapters/payments.js";
import type { NotificationSender } from "./adapters/notification-sender.js";
import { PaymentsService } from "./modules/payments/payments.service.js";
import { PaymentsController } from "./modules/payments/payments.controller.js";
import { adminPaymentsRoutes, paymentsRoutes, webhookRoutes } from "./modules/payments/payments.routes.js";
import { NotificationsService } from "./modules/notifications/notifications.service.js";
import { InboxService } from "./modules/notifications/inbox.service.js";
import { inboxRoutes } from "./modules/notifications/inbox.routes.js";
import { ReviewsService } from "./modules/reviews/reviews.service.js";
import { adminReviewRoutes, appointmentReviewRoutes, doctorReviewRoutes } from "./modules/reviews/reviews.routes.js";
import { PrescriptionsService } from "./modules/prescriptions/prescriptions.service.js";
import { appointmentPrescriptionRoutes, prescriptionListRoutes } from "./modules/prescriptions/prescriptions.routes.js";
import { SupportService } from "./modules/support/support.service.js";
import { supportRoutes, supportStaffRoutes } from "./modules/support/support.routes.js";
import { AdminUsersService } from "./modules/users/admin-users.service.js";
import { adminUsersRoutes } from "./modules/users/admin-users.routes.js";
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from "./demo/accounts.js";
import { buildJobs } from "./jobs.js";
import { OpsService } from "./modules/ops/ops.service.js";
import { opsRoutes } from "./modules/ops/ops.routes.js";
import { ClinicsRepository } from "./modules/clinics/clinics.repository.js";
import { ClinicsService } from "./modules/clinics/clinics.service.js";
import { DoctorsRepository } from "./modules/doctors/doctors.repository.js";
import { DoctorsService } from "./modules/doctors/doctors.service.js";
import { DoctorsController } from "./modules/doctors/doctors.controller.js";
import { doctorsRoutes, specializationsRoutes } from "./modules/doctors/doctors.routes.js";
import { OrganizationsRepository } from "./modules/organizations/organizations.repository.js";
import { OrganizationsService } from "./modules/organizations/organizations.service.js";
import { OrganizationsController } from "./modules/organizations/organizations.controller.js";
import { organizationsRoutes } from "./modules/organizations/organizations.routes.js";
import { VerificationRepository } from "./modules/verification/verification.repository.js";
import { VerificationService } from "./modules/verification/verification.service.js";
import { verificationRoutes } from "./modules/verification/verification.routes.js";
import { PostgresDoctorSearch } from "./modules/search/search.postgres.js";
import { SearchService } from "./modules/search/search.service.js";
import { SearchController } from "./modules/search/search.controller.js";
import { locationRoutes, publicClinicRoutes, publicDoctorRoutes } from "./modules/search/search.routes.js";
import { buildOpenApiDocument } from "./openapi/spec.js";
import { OutboxService } from "./modules/outbox/outbox.service.js";
import { AvailabilityRepository } from "./modules/availability/availability.repository.js";
import { AvailabilityService } from "./modules/availability/availability.service.js";
import { AvailabilityController } from "./modules/availability/availability.controller.js";
import { availabilityRoutes } from "./modules/availability/availability.routes.js";
import { AppointmentsRepository } from "./modules/appointments/appointments.repository.js";
import { AppointmentsService } from "./modules/appointments/appointments.service.js";
import { MockVideo, type VideoProvider } from "./adapters/video.js";
import { ConsultationsService } from "./modules/consultations/consultations.service.js";
import { ConsultationsController } from "./modules/consultations/consultations.controller.js";
import { consultationsRoutes } from "./modules/consultations/consultations.routes.js";
import { AppointmentsController } from "./modules/appointments/appointments.controller.js";
import { appointmentsRoutes, leaveRoutes } from "./modules/appointments/appointments.routes.js";
import { AuditService } from "./modules/audit/audit.service.js";
import { auditRoutes } from "./modules/audit/audit.routes.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { AuthController } from "./modules/auth/auth.controller.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { UsersRepository } from "./modules/users/users.repository.js";
import { UsersService } from "./modules/users/users.service.js";
import { usersRoutes } from "./modules/users/users.routes.js";

export type Deps = {
  prisma: PrismaClient; cfg: Config; logger: Logger; otpSender: OtpSender; inviteSender: InviteSender; storage: StorageProvider; scanner: MalwareScanner; gateway: PaymentGateway; notifier: NotificationSender;
  /** Video host. Defaults to the in-memory mock (which loadConfig refuses in production when online consults are on). */
  video?: VideoProvider;
  /** Shared rate-limit store factory (Redis in deployed environments). Falls back to per-process memory when absent. */
  rateLimitStore?: (prefix: string) => Store;
  /** Error-monitoring hook for unexpected errors. */
  onError?: ErrorReporter;
  /** Clock used by the appointment engine (tests inject a fixed one). Defaults to the system clock. */
  clock?: () => Date;
};

export function createApp({ prisma, cfg, logger, otpSender, inviteSender, storage, scanner, gateway, notifier, video = new MockVideo(), rateLimitStore, onError, clock }: Deps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", cfg.TRUST_PROXY_HOPS); // how many reverse proxies sit in front of this server: rate limits key on the client address behind them

  app.use(requestId());
  app.use(pinoHttp({ logger, genReqId: (req) => (req as any).id, autoLogging: cfg.NODE_ENV !== "test" }));
  app.use(helmet());
  app.use(cors({ origin: cfg.CORS_ORIGINS.split(",").map((s) => s.trim()), credentials: true }));
  // Webhooks need the exact raw bytes (the signature covers them), so the JSON parser skips them.
  const json = express.json({ limit: "100kb" });
  app.use((req, res, next) => (req.path.startsWith("/api/v1/webhooks/") ? next() : json(req, res, next)));
  app.use(cookieParser());
  // Anything a signed-in person receives is personal: no browser, proxy or CDN may keep a copy.
  app.use("/api/v1", (req, res, next) => { if (req.header("authorization") || req.cookies?.dc_access) res.setHeader("Cache-Control", "no-store"); next(); });

  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));
  app.get("/readyz", async (req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ error: { code: "NOT_READY", message: "Database unavailable" }, meta: { requestId: reqId(req) } });
    }
  });

  // Composition root: modules receive each other's *services*, never repositories.
  const audit = new AuditService(prisma);
  const auth = new AuthService(prisma, cfg, otpSender, audit);
  const authn = authenticate(auth);
  const authLimiter: express.RequestHandler = cfg.RATE_LIMIT_ENABLED
    ? rateLimit({
        ...(rateLimitStore && { store: rateLimitStore("auth:") }),
        windowMs: 60_000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false,
        handler: (req, res) =>
          res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests, please try again later" }, meta: { requestId: reqId(req) } }),
      })
    : (_req, _res, next) => next();

  // Endpoints that send a text or email to an address the caller picks. Stricter than the sign-in limit: they cost money and can be aimed at a stranger.
  const sendLimiter: express.RequestHandler = cfg.RATE_LIMIT_ENABLED
    ? rateLimit({
        ...(rateLimitStore && { store: rateLimitStore("send:") }),
        windowMs: 10 * 60_000, limit: cfg.SEND_LIMIT_PER_10_MIN, standardHeaders: "draft-7", legacyHeaders: false,
        handler: (req, res) =>
          res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many codes requested. Please wait a few minutes and try again." }, meta: { requestId: reqId(req) } }),
      })
    : (_req, _res, next) => next();

  const publicLimiter: express.RequestHandler = cfg.RATE_LIMIT_ENABLED
    ? rateLimit({
        ...(rateLimitStore && { store: rateLimitStore("public:") }),
        windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false,
        handler: (req, res) =>
          res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests, please try again later" }, meta: { requestId: reqId(req) } }),
      })
    : (_req, _res, next) => next();
  const searchController = new SearchController(new SearchService(prisma, new PostgresDoctorSearch(prisma, "auto", { minLeadMinutes: cfg.MIN_LEAD_MINUTES, horizonDays: cfg.BOOKING_HORIZON_DAYS, onlineEnabled: cfg.ONLINE_CONSULTS_ENABLED }), cfg.ONLINE_CONSULTS_ENABLED));

  const clinics = new ClinicsService(new ClinicsRepository(prisma));
  const doctors = new DoctorsService(prisma, new DoctorsRepository(prisma), clinics, storage, scanner, audit);
  const orgs = new OrganizationsService(prisma, new OrganizationsRepository(prisma), clinics, doctors, inviteSender, audit);
  const outbox = new OutboxService(prisma, logger);
  const availability = new AvailabilityService(prisma, new AvailabilityRepository(prisma), doctors, orgs, audit, cfg);
  const appointments = new AppointmentsService(prisma, new AppointmentsRepository(prisma), doctors, availability, orgs, outbox, audit, cfg, clock);
  const verification = new VerificationService(prisma, new VerificationRepository(prisma), doctors, orgs, appointments, audit);
  const appointmentsController = new AppointmentsController(appointments);
  const payments = new PaymentsService(prisma, gateway, appointments, outbox, audit, cfg, logger, clock);
  const notifications = new NotificationsService(prisma, appointments, notifier, logger, clock);
  const consultations = new ConsultationsService(prisma, appointments, video, audit, cfg, logger, clock);
  const reviews = new ReviewsService(prisma, appointments, audit, outbox, clock);
  const prescriptions = new PrescriptionsService(prisma, appointments, audit, outbox, cfg, clock);
  const support = new SupportService(prisma, appointments, notifications, audit, cfg, clock);
  const paymentsController = new PaymentsController(payments);
  // Background jobs are started by server.ts (or driven directly by tests) through these handles.
  app.locals.engine = appointments;
  app.locals.outbox = outbox;
  app.locals.payments = payments;
  app.locals.notifications = notifications;
  app.locals.jobs = buildJobs({ engine: appointments, outbox, payments, notifications });
  const doctorsController = new DoctorsController(doctors);

  const v1 = express.Router();
  v1.use("/auth", authRoutes(new AuthController(auth, cfg), authn, authLimiter, sendLimiter));
  v1.use("/users", usersRoutes(new UsersService(new UsersRepository(prisma), audit), authn));
  v1.use("/specializations", specializationsRoutes(doctorsController));
  // Public discovery first: /doctors and /doctors/:uuid are open; /doctors/me falls through to the authenticated router.
  v1.use("/doctors", publicDoctorRoutes(searchController, publicLimiter));
  v1.use("/clinics", publicClinicRoutes(searchController, publicLimiter));
  v1.use("/locations", locationRoutes(searchController, publicLimiter));
  v1.use("/doctors", doctorsRoutes(doctorsController, authn));
  v1.use("/organizations", organizationsRoutes(new OrganizationsController(orgs), authn, authLimiter));
  v1.use("/availability", availabilityRoutes(new AvailabilityController(availability), authn, publicLimiter));
  v1.use("/availability", leaveRoutes(appointmentsController, authn));
  v1.use("/appointments", publicLimiter, appointmentsRoutes(appointmentsController, authn)); // per-IP ceiling on top of the per-patient hold cap
  v1.use("/appointments", publicLimiter, consultationsRoutes(new ConsultationsController(consultations), authn));
  v1.use("/appointments", publicLimiter, appointmentReviewRoutes(reviews, authn));
  v1.use("/appointments", publicLimiter, appointmentPrescriptionRoutes(prescriptions, authn));
  v1.use("/prescriptions", publicLimiter, prescriptionListRoutes(prescriptions, authn));
  v1.use("/reviews", publicLimiter, doctorReviewRoutes(reviews, authn));
  v1.use("/notifications", publicLimiter, inboxRoutes(new InboxService(prisma), authn));
  v1.use("/support", publicLimiter, supportRoutes(support, authn));
  v1.use("/payments", publicLimiter, paymentsRoutes(paymentsController, authn, { devSimulate: gateway.name === "MOCK" && cfg.NODE_ENV !== "production" }));
  v1.use("/webhooks", webhookRoutes(paymentsController));
  v1.use("/admin", adminPaymentsRoutes(paymentsController, authn));
  v1.use("/admin", opsRoutes(new OpsService(prisma, clock), authn));
  v1.use("/admin", auditRoutes(audit, authn));
  v1.use("/admin", verificationRoutes(verification, authn));
  v1.use("/admin", adminUsersRoutes(new AdminUsersService(prisma, audit, clock, cfg.DEMO_MODE), authn));
  v1.use("/admin", adminReviewRoutes(reviews, authn));
  v1.use("/admin", supportStaffRoutes(support, authn));
  // What a client needs to know about this deployment. The demo accounts are listed only in a public demo.
  v1.get("/meta", (req, res) => res.json({ data: cfg.DEMO_MODE ? { demo: true, yourIp: req.ip, forwardedFor: req.header("x-forwarded-for") ?? null, password: DEMO_PASSWORD, accounts: DEMO_ACCOUNTS.map(({ role, email, label }) => ({ role, email, label })) } : { demo: false }, meta: {} }));
  let openApiDoc: ReturnType<typeof buildOpenApiDocument> | undefined;
  v1.get("/openapi.json", (_req, res) => res.json((openApiDoc ??= buildOpenApiDocument())));
  app.use("/api/v1", v1);

  app.use(notFoundHandler());
  app.use(errorHandler(logger, onError));
  return app;
}
