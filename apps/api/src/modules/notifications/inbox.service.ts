import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { notFound } from "../../platform/errors.js";
import { isTemplate, renderInApp, type Vars } from "./templates.js";

export const preferencesSchema = z.object({
  emailEnabled: z.boolean(),
  smsEnabled: z.boolean(),
  remindersEnabled: z.boolean(),
}).strict();
export type Preferences = z.infer<typeof preferencesSchema>;

export const inboxQuerySchema = z.object({
  unread: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const DEFAULTS: Preferences = { emailEnabled: true, smsEnabled: true, remindersEnabled: true };

/**
 * The signed-in person's own inbox: every message we sent them, kept in the app. Rows are rendered from the template
 * when read, so wording fixes apply to old messages and the stored payload stays ids and times only.
 */
export class InboxService {
  constructor(private prisma: PrismaClient) {}

  async list(userId: string, q: { unreadOnly: boolean; skip: number; take: number }) {
    const where = { userId, channel: "IN_APP" as const, ...(q.unreadOnly && { readAt: null }) };
    const [rows, total, unread] = await this.prisma.$transaction([
      this.prisma.notification.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: q.skip, take: q.take }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, channel: "IN_APP", readAt: null } }),
    ]);
    return {
      rows: rows.map((n) => {
        const p = n.payload as Record<string, unknown>;
        const text = isTemplate(n.template) ? renderInApp(n.template, p as unknown as Vars) : { title: "Notification", body: "" };
        return {
          id: n.id, template: n.template, title: text.title, body: text.body,
          appointmentId: typeof p.appointmentId === "string" ? p.appointmentId : null,
          complaintId: typeof p.complaintId === "string" ? p.complaintId : null,
          createdAt: n.createdAt.toISOString(), readAt: n.readAt?.toISOString() ?? null,
        };
      }),
      total, unread,
    };
  }

  async unreadCount(userId: string) {
    return { count: await this.prisma.notification.count({ where: { userId, channel: "IN_APP", readAt: null } }) };
  }

  async markRead(userId: string, id: string) {
    const own = await this.prisma.notification.findFirst({ where: { id, userId, channel: "IN_APP" }, select: { id: true } });
    if (!own) throw notFound("Notification not found"); // someone else's id looks the same as a missing one
    await this.prisma.notification.updateMany({ where: { id, readAt: null }, data: { readAt: new Date() } }); // keeps the first read time
    return { read: true };
  }

  async markAllRead(userId: string) {
    const r = await this.prisma.notification.updateMany({ where: { userId, channel: "IN_APP", readAt: null }, data: { readAt: new Date() } });
    return { marked: r.count };
  }

  async preferences(userId: string): Promise<Preferences> {
    const p = await this.prisma.notificationPreference.findUnique({ where: { userId } });
    return p ? { emailEnabled: p.emailEnabled, smsEnabled: p.smsEnabled, remindersEnabled: p.remindersEnabled } : { ...DEFAULTS };
  }

  async setPreferences(userId: string, input: Preferences): Promise<Preferences> {
    const p = await this.prisma.notificationPreference.upsert({ where: { userId }, update: input, create: { userId, ...input } });
    return { emailEnabled: p.emailEnabled, smsEnabled: p.smsEnabled, remindersEnabled: p.remindersEnabled };
  }
}
