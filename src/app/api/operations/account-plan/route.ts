import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";
import type Stripe from "stripe";

import { LIVE_PLAN_STATUSES, plans } from "@/data/plans";
import { caughtFailure, databaseFailure, failure, isSameOrigin, readSmallObject, uuidPattern } from "@/lib/operations/http";
import { notifyOps } from "@/lib/ops/alert";
import { enforceRateLimit, PaymentError, requireAdminUserId } from "@/lib/payments/server/auth";
import { refundChargeOfCancelledPlan } from "@/lib/payments/server/cancelled-plan-refund";
import { getStripeClient } from "@/lib/payments/server/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Suspending an account does not reach Stripe: the plan kept renewing and the card
// kept being charged. The "Account access" window reads and cancels the plan here.

const isLive = (status: string | null) => (LIVE_PLAN_STATUSES as ReadonlyArray<string>).includes(status ?? "");
const hasEnded = (status: string) => status === "canceled" || status === "incomplete_expired";

async function planRows(uid: string) {
  const { data, error } = await getSupabaseAdminClient()
    .from("subscriptions")
    .select("id,plan_id,status")
    .eq("user_id", uid)
    .order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

function failed(error: unknown) {
  if (!(error instanceof PaymentError)) {
    console.error("[operations/account-plan] failed", error instanceof Error ? error.message : "unknown");
  }
  return caughtFailure(error);
}

async function openInvoices(stripe: Stripe, subscriptionId: string) {
  return (await stripe.invoices.list({ subscription: subscriptionId, status: "open", limit: 20 })).data;
}

const toCharge = (invoice: Stripe.Invoice) => ({ amountMinor: invoice.amount_remaining, currency: invoice.currency });

export async function GET(request: Request) {
  try {
    await requireAdminUserId();
    const uid = new URL(request.url).searchParams.get("uid") ?? "";
    if (!uuidPattern.test(uid)) return failure(400, "Choose an account.");
    const rows = (await planRows(uid)).filter((row) => isLive(row.status));
    const headers = { "Cache-Control": "no-store" };
    if (!rows.length) return NextResponse.json({ plan: null }, { headers });
    const stripe = getStripeClient();
    const invoices = (await Promise.all(rows.map((row) => openInvoices(stripe, row.id)))).flat();
    const name = plans.find((plan) => plan.id === rows[0].plan_id)?.name ?? rows[0].plan_id ?? "";
    return NextResponse.json({ plan: { name, openCharges: invoices.map(toCharge) } }, { headers });
  } catch (error) { return failed(error); }
}

/** Cancels every live plan of a suspended account now and voids what is still open. */
export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) return failure(403);
    const adminId = await requireAdminUserId();
    const body = await readSmallObject(request);
    const uid = body.uid;
    if (Object.keys(body).length !== 1 || typeof uid !== "string" || !uuidPattern.test(uid)) return failure(400, "Choose an account.");
    await enforceRateLimit(`ops_cancel_plan_${adminId}`, 30, 3600000);

    // The database decides, not the screen: only the plan of a suspended account.
    const client = await createSupabaseServerClient();
    const { data: control, error: controlError } = await client.rpc("admin_get_account_control", { p_target_uid: uid });
    if (controlError) return databaseFailure(controlError);
    if (!control || typeof control !== "object" || Array.isArray(control) || control.suspended !== true) {
      return failure(409, "Suspend the account before cancelling its plan.");
    }

    const admin = getSupabaseAdminClient();
    const stripe = getStripeClient();
    const unstoppable: ReturnType<typeof toCharge>[] = [];
    // Every row, ended ones included: a retry after a half-done cancellation finds the
    // plan already off in Stripe and still has the open invoice to void.
    for (const row of await planRows(uid)) {
      const subscription = await stripe.subscriptions.retrieve(row.id).catch((error: { code?: unknown }) => {
        // An ended row from another Stripe key or mode must not hold back the live one.
        if (!isLive(row.status) && error?.code === "resource_missing") return null;
        throw error;
      });
      // "incomplete": a checkout never paid. It charges nothing, expires on its own, and
      // Stripe refuses to cancel it from here.
      if (!subscription || subscription.status === "incomplete") continue;
      if (subscription.metadata?.uid && subscription.metadata.uid !== uid) {
        throw new PaymentError("This plan belongs to another account.", 409);
      }
      // Read before cancelling, void after: with the plan cancelled Stripe stops
      // collecting, so a void that fails cannot be followed by a new attempt.
      const invoices = await openInvoices(stripe, row.id);
      const cancels = !hasEnded(subscription.status);
      if (cancels) await stripe.subscriptions.cancel(row.id);
      // Also when Stripe had already ended it and our row missed the news.
      const changed = cancels || isLive(row.status);
      if (changed) {
        const { error } = await admin.from("subscriptions")
          .update({ status: cancels ? "canceled" : subscription.status, updated_at: new Date().toISOString() }).eq("id", row.id);
        // Stripe has the cancellation and the webhook re-syncs the row and the plan.
        if (error) console.error("[operations/account-plan] mirror failed", error.message);
      }
      if (changed || invoices.length) {
        // Before the voids, so a failure there does not lose the record.
        const { error } = await admin.from("audit_log").insert({
          id: randomUUID(),
          action: "user.plan_cancelled",
          actor_id: adminId,
          target_type: "user",
          target_id: uid,
          summary: "Admin cancelled the plan of a suspended account",
          metadata: { subscriptionId: row.id, openInvoiceIds: invoices.map((invoice) => invoice.id) },
        });
        if (error) {
          console.error("[operations/account-plan] audit_log insert failed", error.message);
          // With a charge still open this record is what sends the money back if it goes
          // through (cancelled-plan-refund.ts): without it, stop here. Trying again writes it.
          if (invoices.length) {
            // The plan is already off, so the window may not offer the button again.
            notifyOps({
              event: "plan.cancelled.record_failed",
              severity: "critical",
              summary: "A plan was cancelled with a charge still open, and that could not be recorded. Void the invoice in the Stripe dashboard, or refund it if it was paid.",
              context: { subscriptionId: row.id },
              throttleKey: `plan.cancelled.record_failed:${row.id}`,
            });
            throw new Error("The cancellation could not be recorded.");
          }
        }
      }
      for (const invoice of invoices) {
        try {
          await stripe.invoices.voidInvoice(invoice.id);
        } catch (error) {
          // Only a refusal is final: a charge already with the bank cannot be withdrawn (cards
          // issued in India wait 26 hours in "processing"). A network failure goes back as an
          // error, and trying again picks up from here.
          if ((error as { type?: unknown } | null)?.type !== "StripeInvalidRequestError") throw error;
          console.error("[operations/account-plan] void refused", invoice.id, (error as Error).message);
          unstoppable.push(toCharge(invoice));
          // Paid between the list and the record above: the notice came and found nothing.
          const current = await stripe.invoices.retrieve(invoice.id);
          if (current.status === "paid") await refundChargeOfCancelledPlan(admin, current);
        }
      }
    }
    return NextResponse.json({ unstoppable });
  } catch (error) { return failed(error); }
}
