import type { EmailSender, SmsSender } from "./messaging.js";

/** One outbound transactional message. Contains no clinical information by construction (see notification templates). */
export type OutboundMessage = {
  channel: "EMAIL" | "SMS";
  to: string;
  template: string;
  subject: string;
  /** Email body. */
  text: string;
  /** Positional variables for the DLT-approved SMS template. */
  smsVars: string[];
};

export interface NotificationSender {
  /** True when this template can be sent by SMS (a DLT template id is configured for it). */
  canSms(template: string): boolean;
  send(m: OutboundMessage): Promise<void>;
}

/** Routes by channel onto the SMS and email providers. */
export class ChannelNotificationSender implements NotificationSender {
  constructor(private sms: SmsSender, private email: EmailSender, private smsTemplates: Record<string, string>) {}
  canSms(template: string) { return !!this.smsTemplates[template]; }
  async send(m: OutboundMessage) {
    if (m.channel === "EMAIL") return this.email.send({ to: m.to, subject: m.subject, text: m.text });
    const id = this.smsTemplates[m.template];
    if (!id) throw new Error(`No SMS template configured for ${m.template}`);
    return this.sms.sendTemplate(m.to, id, m.smsVars);
  }
}

/** Test helper: records messages instead of sending, and can be told to fail. */
export class CapturingNotificationSender implements NotificationSender {
  sent: OutboundMessage[] = [];
  smsTemplates = new Set<string>();
  /** Reject the next N sends. */
  failNext = 0;
  canSms(template: string) { return this.smsTemplates.has(template); }
  async send(m: OutboundMessage) {
    if (this.failNext > 0) { this.failNext--; throw new Error(`provider outage while sending to ${m.to}`); }
    this.sent.push(m);
  }
  to(target: string) { return this.sent.filter((m) => m.to === target); }
}
