import type { Logger } from "../platform/logger.js";

export type OtpMessage = { channel: "SMS" | "EMAIL"; target: string; code: string; purpose: string };

/** Adapter boundary: swap for MSG91 / Amazon SES without touching auth logic. */
export interface OtpSender {
  send(msg: OtpMessage): Promise<void>;
}

export type InviteMessage = { email: string; token: string; organizationName: string; role: string };

/** Sends staff invitations. The token is the credential, so it is only ever delivered out-of-band. */
export interface InviteSender {
  send(msg: InviteMessage): Promise<void>;
}

export class ConsoleInviteSender implements InviteSender {
  constructor(private log: Logger) {}
  async send(m: InviteMessage) {
    this.log.warn({ email: m.email, organization: m.organizationName, devOnlyInviteToken: m.token }, "DEV INVITE");
  }
}

export class CapturingInviteSender implements InviteSender {
  messages: InviteMessage[] = [];
  async send(m: InviteMessage) {
    this.messages.push(m);
  }
  last(email: string) {
    return [...this.messages].reverse().find((m) => m.email === email);
  }
}

/** Development only. Refused in production by loadConfig(). Never logs in tests unless captured. */
export class ConsoleOtpSender implements OtpSender {
  constructor(private log: Logger) {}
  async send(m: OtpMessage) {
    this.log.warn({ channel: m.channel, target: m.target, purpose: m.purpose, devOnlyCode: m.code }, "DEV OTP");
  }
}

/** Test helper: captures messages so tests can read codes. */
export class CapturingOtpSender implements OtpSender {
  messages: OtpMessage[] = [];
  async send(m: OtpMessage) {
    this.messages.push(m);
  }
  last(target: string) {
    return [...this.messages].reverse().find((m) => m.target === target);
  }
}
