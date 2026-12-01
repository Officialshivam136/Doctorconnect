import type { Config } from "../platform/config.js";
import type { Logger } from "../platform/logger.js";
import { ConsoleEmail, ConsoleSms, EmailInviteSender, Msg91Sms, RoutingOtpSender, SesEmail, type EmailSender, type SmsSender } from "./messaging.js";
import type { InviteSender, OtpSender } from "./notify.js";
import { MockStorage, S3Storage, type StorageProvider } from "./storage.js";
import { ChannelNotificationSender, type NotificationSender } from "./notification-sender.js";
import { MockGateway, RazorpayGateway, type PaymentGateway } from "./payments.js";
import { DailyVideo, MockVideo, type VideoProvider } from "./video.js";
import { ClamAvScanner, MockScanner, type MalwareScanner } from "./scanner.js";

export type Adapters = { otpSender: OtpSender; inviteSender: InviteSender; storage: StorageProvider; scanner: MalwareScanner; gateway: PaymentGateway; notifier: NotificationSender; video: VideoProvider };

/** Single place that turns configuration into concrete provider adapters. loadConfig() has already validated completeness. */
export function buildAdapters(cfg: Config, logger: Logger): Adapters {
  const sms: SmsSender = cfg.SMS_PROVIDER === "msg91"
    ? new Msg91Sms({ authKey: cfg.MSG91_AUTH_KEY!, templateId: cfg.MSG91_TEMPLATE_ID! })
    : new ConsoleSms(logger);
  const email: EmailSender = cfg.EMAIL_PROVIDER === "ses"
    ? new SesEmail({ from: cfg.SES_FROM_ADDRESS!, region: cfg.AWS_REGION })
    : new ConsoleEmail(logger);
  const storage: StorageProvider = cfg.STORAGE_PROVIDER === "s3"
    ? new S3Storage({ bucket: cfg.S3_BUCKET!, region: cfg.AWS_REGION, kmsKeyId: cfg.S3_KMS_KEY_ID })
    : new MockStorage();
  const gateway: PaymentGateway = cfg.PAYMENT_PROVIDER === "razorpay"
    ? new RazorpayGateway({ keyId: cfg.RAZORPAY_KEY_ID!, keySecret: cfg.RAZORPAY_KEY_SECRET!, webhookSecret: cfg.RAZORPAY_WEBHOOK_SECRET! })
    : new MockGateway();
  const video: VideoProvider = cfg.VIDEO_PROVIDER === "daily" ? new DailyVideo({ apiKey: cfg.DAILY_API_KEY!, domain: cfg.DAILY_DOMAIN! }) : new MockVideo();
  return {
    gateway, video,
    notifier: new ChannelNotificationSender(sms, email, cfg.MSG91_SMS_TEMPLATES ? (JSON.parse(cfg.MSG91_SMS_TEMPLATES) as Record<string, string>) : {}),
    otpSender: new RoutingOtpSender(sms, email, Math.round(cfg.OTP_TTL_SEC / 60)),
    inviteSender: new EmailInviteSender(email, cfg.APP_BASE_URL),
    storage,
    scanner: cfg.SCANNER_PROVIDER === "clamav" ? new ClamAvScanner({ host: cfg.CLAMAV_HOST, port: cfg.CLAMAV_PORT }) : new MockScanner(),
  };
}
