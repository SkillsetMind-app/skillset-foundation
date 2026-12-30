"use client";

import { PaymentRequestError, postPaymentRoute } from "@/lib/payments/client-fetch";

/**
 * Sends back everything that is still left on the order. Returns Stripe's status:
 * "succeeded", or "pending" while the teacher's balance does not cover it.
 */
export async function refundOrder(orderId: string): Promise<string> {
  return (await postPaymentRoute<{ status: string }>("/api/payments/refunds/admin", { orderId })).status;
}

const errorKeys: Record<string, string> = {
  mfa_required: "refundMfa",
  charge_disputed: "refundDisputed",
  charge_already_refunded: "refundAlready",
};

/** The message for a refund that did not go through (key under paymentsPanel). */
export function refundErrorKey(error: unknown): string {
  if (!(error instanceof PaymentRequestError)) return "refundUnknown";
  if (error.code && errorKeys[error.code]) return errorKeys[error.code];
  // 4xx is an answer (nothing moved); anything else may have reached Stripe.
  return error.status >= 400 && error.status < 500 ? "refundRefused" : "refundUnknown";
}
