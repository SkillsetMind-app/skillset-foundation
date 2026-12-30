import { randomUUID } from "node:crypto";
import type Stripe from "stripe";

import { notifyOps } from "@/lib/ops/alert";
import { getStripeClient } from "@/lib/payments/server/stripe";
import type { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * A plan cancelled by an admin can still have a charge on its way: once the bank has
 * it (cards issued in India wait 26 hours in "processing"), Stripe does not let anyone
 * withdraw it. When such a charge goes through, the money goes straight back.
 *
 * Only invoices that `operations/account-plan` wrote down as open while cancelling
 * count. That record is server-only (nobody can insert in audit_log), so no customer
 * can point this at a charge of their choice. Any other paid invoice is left alone.
 *
 * Throws when it cannot tell or Stripe is out of reach: the webhook answers 500 and
 * Stripe delivers the event again. The key per payment keeps that to one refund.
 */
export async function refundChargeOfCancelledPlan(
  admin: ReturnType<typeof getSupabaseAdminClient>,
  invoice: Stripe.Invoice,
): Promise<void> {
  if (!invoice.id || !(invoice.amount_paid > 0)) return;

  const { data: cancellation, error } = await admin
    .from("audit_log")
    .select("actor_id,target_id")
    .eq("action", "user.plan_cancelled")
    .contains("metadata", { openInvoiceIds: [invoice.id] })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!cancellation) return;

  const stripe = getStripeClient();
  const refundIds: string[] = [];
  let returned = false;
  let failed = false;
  for await (const payment of stripe.invoicePayments.list({ invoice: invoice.id, status: "paid" })) {
    const intent = payment.payment.payment_intent;
    const paymentIntentId = typeof intent === "string" ? intent : intent?.id;
    if (!paymentIntentId) continue;
    try {
      const refund = await stripe.refunds.create(
        {
          payment_intent: paymentIntentId,
          metadata: { source: "cancelled_plan", invoiceId: invoice.id, uid: cancellation.target_id },
        },
        { idempotencyKey: `cancelled_plan_refund_${paymentIntentId}` },
      );
      if (refund.status === "failed" || refund.status === "canceled") {
        failed = true;
        console.error("cancelled plan refund did not go through", { invoiceId: invoice.id, status: refund.status });
      } else {
        returned = true;
        refundIds.push(refund.id);
      }
    } catch (caught) {
      const refusal = caught as { type?: unknown; code?: unknown } | null;
      // Someone refunded it by hand first: nothing left to do.
      if (refusal?.code === "charge_already_refunded") returned = true;
      // Any other refusal is final (a dispute, a key without permission): a person has to act.
      else if (refusal?.type === "StripeInvalidRequestError" || refusal?.type === "StripePermissionError") {
        failed = true;
        console.error("cancelled plan refund refused by Stripe", { invoiceId: invoice.id, code: refusal.code ?? refusal.type });
      } else throw caught;
    }
  }

  // Also when no card payment was found, as in an invoice settled outside Stripe.
  if (failed || !returned) {
    notifyOps({
      event: "plan.cancelled.refund_failed",
      severity: "critical",
      summary: "A charge went through after its plan was cancelled, and it could not be refunded automatically. Refund it in the Stripe dashboard.",
      context: { invoiceId: invoice.id },
      throttleKey: `plan.cancelled.refund_failed:${invoice.id}`,
    });
  }
  if (!refundIds.length) return;

  // Best effort, as in the admin refund: Stripe already sent the money back.
  const { error: auditError } = await admin.from("audit_log").insert({
    id: randomUUID(),
    action: "user.plan_charge_refunded",
    actor_id: cancellation.actor_id,
    target_type: "user",
    target_id: cancellation.target_id,
    summary: "A charge that went through after the plan was cancelled was refunded automatically",
    metadata: { invoiceId: invoice.id, refundIds },
  });
  if (auditError) console.error("cancelled plan refund: audit_log insert failed", auditError.message);
}
