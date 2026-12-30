import { NextResponse } from "next/server";

import { randomUUID } from "node:crypto";

import {
  enforceRateLimit,
  PaymentError,
  paymentErrorResponse,
  requireAdminUserId,
} from "@/lib/payments/server/auth";
import { toStripeAmount } from "@/lib/payments/currencies";
import { refundFeeParams } from "@/lib/payments/server/refund-fee";
import { getStripeClient } from "@/lib/payments/server/stripe";
import { isSameOrigin } from "@/lib/security/request-origin";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

// Admin refund (ported from Firebase issueAdminRefund). requireAdminUserId()
// replaces the roles.includes("admin") gate. Full refund when amountMinor is
// omitted, else a partial capped against what is STILL refundable (total −
// already refunded) so repeated partials can never exceed the original charge.
// The order/ledger/enrollment transition flows through the charge.refunded
// WEBHOOK — NOT duplicated here.

/**
 * A refusal is an answer the admin can act on (disputed, already refunded, account
 * disconnected), not an outage. Anything else keeps going up as an error.
 */
function throwRefusal(error: unknown): never {
  const refusal = error as { type?: unknown; code?: unknown; message?: unknown } | null;
  if (refusal?.type !== "StripeInvalidRequestError" && refusal?.type !== "StripePermissionError") throw error;
  console.error("admin refund refused by Stripe", { message: refusal.message });
  throw new PaymentError(
    "Stripe refused this refund.",
    409,
    typeof refusal.code === "string" ? refusal.code : "refund_refused",
  );
}

export async function POST(request: Request) {
  try {
    // Same guard as operations/invitations, on top of the proxy's.
    if (!isSameOrigin(request)) {
      throw new PaymentError("Cross-site request refused.", 403);
    }
    const callerId = await requireAdminUserId();
    const body = (await request.json().catch(() => ({}))) as {
      orderId?: string;
      amountMinor?: unknown;
    };

    const orderId = String(body?.orderId || "").trim();
    if (!orderId || orderId.length > 220) {
      throw new PaymentError("A valid orderId is required.", 400);
    }

    const rawAmount = body?.amountMinor;
    let amountMinor: number | null = null;
    if (rawAmount !== undefined && rawAmount !== null) {
      const parsed = Number(rawAmount);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new PaymentError(
          "amountMinor must be a positive integer in minor units.",
          400,
        );
      }
      amountMinor = parsed;
    }

    await enforceRateLimit(`admin_refund_${callerId}`, 30, 60 * 60 * 1000);

    const admin = getSupabaseAdminClient();
    const { data: order } = await admin
      .from("orders")
      .select(
        "status, payment_intent_id, amount_minor, refunded_amount_minor, currency, course_id, user_id, teacher_stripe_connected_account_id",
      )
      .eq("id", orderId)
      .maybeSingle();

    if (!order) {
      throw new PaymentError("Order not found.", 404);
    }

    // The first answer can get lost after Stripe accepted it: a retry must not read as
    // "no money was sent".
    if (order.status === "refunded") {
      throw new PaymentError("This order was already refunded.", 409, "charge_already_refunded");
    }

    if (order.status !== "paid" && order.status !== "partially_refunded") {
      throw new PaymentError("Only paid orders can be refunded.", 400);
    }

    const paymentIntentId = String(order.payment_intent_id || "");
    if (!paymentIntentId) {
      throw new PaymentError("Payment intent not found for this order.", 400);
    }

    const orderAmountMinor = Number(order.amount_minor || 0);
    // For a partially_refunded order, cap against what is STILL refundable
    // (total − already refunded), not the original total. Cap unconditionally:
    // a stored amount_minor of 0/null must FAIL the partial (not skip the cap),
    // so a corrupt/zero order can't wave a partial past this local guard —
    // Stripe caps at the captured amount too, but this is the first line.
    const alreadyRefundedMinor = Number(order.refunded_amount_minor || 0);
    const remainingRefundableMinor = orderAmountMinor - alreadyRefundedMinor;

    if (amountMinor !== null && amountMinor > remainingRefundableMinor) {
      throw new PaymentError(
        "Refund amount exceeds the remaining refundable balance.",
        400,
      );
    }

    // DIRECT CHARGES: the PaymentIntent belongs to the teacher's connected
    // account, so the refund is created there (a platform-scoped call 404s) and
    // is debited from the TEACHER's balance. `refund_application_fee` returns
    // our commission proportionally so the teacher never eats our fee on an
    // undone sale. The account id is the frozen snapshot from checkout time.
    const connectedAccountId = String(
      order.teacher_stripe_connected_account_id || "",
    );
    if (!connectedAccountId) {
      throw new PaymentError(
        "This order has no connected account on record; refund it from the Stripe dashboard.",
        409,
      );
    }

    const stripe = getStripeClient();
    // Stripe's smallest unit, not ours. A partial refund on a zero-decimal order
    // would otherwise ask for 100x the amount and be rejected (or, worse,
    // over-refund a large order). Omitting `amount` = full refund, which Stripe
    // computes itself and needs no conversion.
    const stripeRefundAmount =
      amountMinor !== null
        ? toStripeAmount(amountMinor, String(order.currency || "USD"))
        : null;
    // What was already given back, in the same unit. The key below needs to say
    // WHICH refund in the sequence this is, and it is compared inside Stripe.
    const stripeAlreadyRefunded = toStripeAmount(
      alreadyRefundedMinor,
      String(order.currency || "USD"),
    );
    const feeParams = await refundFeeParams(stripe, paymentIntentId, connectedAccountId).catch(throwRefusal);
    const refund = await stripe.refunds.create(
      {
        payment_intent: paymentIntentId,
        ...feeParams,
        ...(stripeRefundAmount !== null ? { amount: stripeRefundAmount } : {}),
        metadata: {
          orderId,
          courseId: typeof order.course_id === "string" ? order.course_id : "",
          userId: typeof order.user_id === "string" ? order.user_id : "",
          source: "admin_request",
          adminId: callerId,
        },
      },
      {
        // Keyed on what Stripe is actually asked for, not on what we were sent.
        // Conversion is many-to-one (100050 and 100100 JPY both become 1001), so
        // keying on the raw request would mint two keys for one identical refund
        // and let both through.
        // The already-refunded total is in the key because amount alone repeats:
        // two legitimate partial refunds of the same size on one order produced
        // the same key, so Stripe replayed the first and the second silently
        // never happened. That total only moves once a refund lands, so a true
        // double-submit still collides and still dedupes.
        idempotencyKey:
          stripeRefundAmount !== null
            ? `admin_refund_${orderId}_${stripeAlreadyRefunded}_${stripeRefundAmount}`
            : `admin_refund_${orderId}_full`,
        stripeAccount: connectedAccountId,
      },
    ).catch(throwRefusal);

    // ponytail: log, never throw. Stripe already moved the money, so failing
    // here would report a refund that actually happened as an error. But a lost
    // write is not harmless: refunds/request gates its duplicate guard on
    // refund_request_id being non-null, so this row silently looks refundable
    // again. Visible beats swallowed.
    const { error: refundStampError } = await admin
      .from("orders")
      .update({
        refund_requested_at: new Date().toISOString(),
        refund_request_id: refund.id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId);
    if (refundStampError) {
      console.error("Refund stamp failed after Stripe accepted the refund", {
        orderId,
        refundId: refund.id,
        message: refundStampError.message,
      });
    }

    // Audit trail: record who refunded what. The charge.refunded webhook does
    // the money/ledger transition; this is the who-did-what record so a rogue or
    // compromised admin action is investigable after the fact. Best-effort — a
    // logging failure must NEVER fail a refund Stripe already accepted.
    const { error: auditError } = await admin.from("audit_log").insert({
      id: randomUUID(),
      action: "refund.issued",
      actor_id: callerId,
      target_type: "order",
      target_id: orderId,
      summary: `Admin issued a ${
        amountMinor === null ? "full" : `${amountMinor} minor-unit`
      } refund on order ${orderId}`,
      metadata: {
        refundId: refund.id,
        amountMinor,
        courseId: typeof order.course_id === "string" ? order.course_id : null,
        buyerId: typeof order.user_id === "string" ? order.user_id : null,
      },
    });
    if (auditError) {
      console.error("admin refund: audit_log insert failed", auditError);
    }

    return NextResponse.json({ refundId: refund.id, status: refund.status });
  } catch (error) {
    return paymentErrorResponse(error);
  }
}
