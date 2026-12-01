import type { PrismaClient, Prisma } from "@prisma/client";
import type { Request } from "express";
import { reqId } from "../../platform/http.js";

export class AuditService {
  constructor(private prisma: PrismaClient) {}

  async record(
    entry: { actorId?: string | null; action: string; entity: string; entityId?: string; metadata?: Prisma.InputJsonValue },
    req?: Request,
    tx: Pick<PrismaClient, "auditLog"> = this.prisma,
  ) {
    await tx.auditLog.create({
      data: {
        actorId: entry.actorId ?? null,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId,
        metadata: entry.metadata,
        ip: req?.ip,
        requestId: req ? reqId(req) : undefined,
      },
    });
  }

  list(skip: number, take: number, filter: { entity?: string; actorId?: string } = {}) {
    const where = { ...(filter.entity && { entity: filter.entity }), ...(filter.actorId && { actorId: filter.actorId }) };
    return this.prisma.$transaction([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
      this.prisma.auditLog.count({ where }),
    ]);
  }
}
