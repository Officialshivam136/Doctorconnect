import { z } from "zod";

export const createOrderSchema = z.object({ appointmentId: z.string().uuid() }).strict();
export const verifyPaymentSchema = z
  .object({
    orderId: z.string().trim().min(5).max(100),
    paymentId: z.string().trim().min(5).max(100),
    signature: z.string().trim().min(10).max(200),
  })
  .strict();

export const retryRefundParams = z.object({ id: z.string().uuid() });
export const refundsQuerySchema = z.object({
  status: z.enum(["PENDING", "PROCESSED", "FAILED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const simulatePaymentSchema = z.object({ orderId: z.string().trim().min(5).max(100) }).strict();
