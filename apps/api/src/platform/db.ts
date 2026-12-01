import type { Prisma, PrismaClient } from "@prisma/client";

/** Either the root client or a transaction client, so services can compose atomically. */
export type Db = PrismaClient | Prisma.TransactionClient;
