import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { InviteMessage, InviteSender, OtpMessage, OtpSender } from "./notify.js";
import type { Logger } from "../platform/logger.js";

export interface SmsSender {
  sendOtp(mobileE164: string, code: string): Promise<void>;
  /** Sends a DLT-approved template with positional variables (var1, var2 ...). */
  sendTemplate(mobileE164: string, templateId: string, vars: string[]): Promise<void>;
}
export interface EmailSender {
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
}

/** Subjects come from user-influenced text (organization names): strip anything that could break a header. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 150);

// ───────────── MSG91 (SMS OTP) ─────────────
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * MSG91 OTP over HTTPS. The auth key travels in a header, never in the URL, so it cannot leak through access logs.
 * India requires DLT-registered sender IDs and templates; `templateId` must be an approved one.
 * UNVERIFIED against a live MSG91 account: request shape follows MSG91's v5 OTP API as documented at time of writing
 * and must be confirmed with a sandbox/real send before launch.
 */
export class Msg91Sms implements SmsSender {
  constructor(private opts: { authKey: string; templateId: string; fetch?: FetchLike }) {}
  async sendOtp(mobileE164: string, code: string) {
    const doFetch: FetchLike = this.opts.fetch ?? ((u, i) => fetch(u, i));
    const res = await doFetch("https://control.msg91.com/api/v5/otp", {
      method: "POST",
      headers: { "Content-Type": "application/json", authkey: this.opts.authKey },
      body: JSON.stringify({ template_id: this.opts.templateId, mobile: mobileE164.replace(/^\+/, ""), otp: code }),
    });
    if (!res.ok) {
      // Never include the request (it contains the OTP) or headers (auth key) in the error.
      throw new Error(`MSG91 rejected the request (HTTP ${res.status})`);
    }
  }

  /**
   * MSG91 Flow API for transactional template SMS. UNVERIFIED against a live account (see sendOtp). Variables are sent
   * as var1..varN, matching the placeholders of the DLT-approved template.
   */
  async sendTemplate(mobileE164: string, templateId: string, vars: string[]) {
    const doFetch: FetchLike = this.opts.fetch ?? ((u, i) => fetch(u, i));
    const recipient: Record<string, string> = { mobiles: mobileE164.replace(/^\+/, "") };
    vars.forEach((v, i) => { recipient[`var${i + 1}`] = v; });
    const res = await doFetch("https://control.msg91.com/api/v5/flow", {
      method: "POST",
      headers: { "Content-Type": "application/json", authkey: this.opts.authKey },
      body: JSON.stringify({ template_id: templateId, short_url: "0", recipients: [recipient] }),
    });
    if (!res.ok) throw new Error(`MSG91 rejected the request (HTTP ${res.status})`);
  }
}

// ───────────── Amazon SES (email) ─────────────
export class SesEmail implements EmailSender {
  private client: Pick<SESv2Client, "send">;
  constructor(private opts: { from: string; region: string; client?: Pick<SESv2Client, "send"> }) {
    this.client = opts.client ?? new SESv2Client({ region: opts.region });
  }
  async send(msg: { to: string; subject: string; text: string }) {
    await this.client.send(new SendEmailCommand({
      FromEmailAddress: this.opts.from,
      Destination: { ToAddresses: [msg.to] },
      Content: { Simple: { Subject: { Data: oneLine(msg.subject), Charset: "UTF-8" }, Body: { Text: { Data: msg.text, Charset: "UTF-8" } } } },
    }));
  }
}

// ───────────── Dev-only console variants (refused in production by loadConfig) ─────────────
export class ConsoleSms implements SmsSender {
  constructor(private log: Logger) {}
  async sendOtp(mobile: string, code: string) { this.log.warn({ mobile, devOnlyCode: code }, "DEV SMS OTP"); }
  async sendTemplate(mobile: string, templateId: string, vars: string[]) { this.log.warn({ mobile, templateId, vars }, "DEV SMS"); }
}
export class ConsoleEmail implements EmailSender {
  constructor(private log: Logger) {}
  async send(m: { to: string; subject: string; text: string }) { this.log.warn({ to: m.to, subject: m.subject, devOnlyText: m.text }, "DEV EMAIL"); }
}

// ───────────── Senders used by the application ─────────────
/** Routes OTPs by channel. Messages contain only the code and expiry: no names, no clinical information. */
export class RoutingOtpSender implements OtpSender {
  constructor(private sms: SmsSender, private email: EmailSender, private ttlMinutes: number) {}
  async send(m: OtpMessage) {
    if (m.channel === "SMS") return this.sms.sendOtp(m.target, m.code);
    const subject = m.purpose === "PASSWORD_RESET" ? "DoctorConnect password reset code" : "Your DoctorConnect verification code";
    await this.email.send({
      to: m.target,
      subject,
      text: `Your DoctorConnect code is ${m.code}. It expires in ${this.ttlMinutes} minutes.\n\nIf you did not request this, you can ignore this email.`,
    });
  }
}

/** The invite token travels in the URL *fragment*, which browsers never send to servers or in Referer headers. */
export class EmailInviteSender implements InviteSender {
  constructor(private email: EmailSender, private appBaseUrl: string) {}
  async send(m: InviteMessage) {
    const link = `${this.appBaseUrl.replace(/\/$/, "")}/accept-invite#token=${encodeURIComponent(m.token)}`;
    const org = oneLine(m.organizationName);
    await this.email.send({
      to: m.email,
      subject: `You have been invited to join ${org} on DoctorConnect`,
      text: `You have been invited to join ${org} on DoctorConnect.\n\nOpen this link to accept (valid for 7 days):\n${link}\n\nIf you were not expecting this invitation, ignore this email.`,
    });
  }
}
