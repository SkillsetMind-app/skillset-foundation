import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";
import type Stripe from "stripe";

import { LIVE_PLAN_STATUSES, plans } from "@/data/plans";
import { caughtFailure, databaseFailure, failure, isSameOrigin, readSmallObject, uuidPattern } from "@/lib/operations/http";
import { enforceRateLimit, PaymentError, requireAdminUserId } from "@/lib/payments/server/auth";
import { getStripeClient } from "@/lib/payments/server/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Suspending an account does not reach Stripe: the plan kept renewing and the card
// kept being charged. The "Account access" window reads and cancels the plan here.

async function livePlans(uid: string) {
  const { data, error } = await getSupabaseAdminClient()
    .from("subscriptions")
    .select("id,plan_id")
    .eq("user_id", uid)
    .in("status", [...LIVE_PLAN_STATUSES])
    .order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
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
    const rows = await livePlans(uid);
    const headers = { "Cache-Control": "no-store" };
    if (!rows.length) return NextResponse.json({ plan: null }, { headers });
    const stripe = getStripeClient();
    const invoices = (await Promise.all(rows.map((row) => openInvoices(stripe, row.id)))).flat();
    const name = plans.find((plan) => plan.id === rows[0].plan_id)?.name ?? rows[0].plan_id ?? "";
    return NextResponse.json({ plan: { name, openCharges: invoices.map(toCharge) } }, { headers });
  } catch (error) { return caughtFailure(error); }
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
    const rows = await livePlans(uid);
    const unstoppable: ReturnType<typeof toCharge>[] = [];
    for (const row of rows) {
      const subscription = await stripe.subscriptions.retrieve(row.id);
      if (subscription.metadata?.uid && subscription.metadata.uid !== uid) {
        throw new PaymentError("This plan belongs to another account.", 409);
      }
      // Read before cancelling, void after: with the plan cancelled Stripe stops
      // collecting, so a void that fails cannot be followed by a new attempt.
      const invoices = await openInvoices(stripe, row.id);
      if (subscription.status !== "canceled") await stripe.subscriptions.cancel(row.id);
      for (const invoice of invoices) {
        try {
          await stripe.invoices.voidInvoice(invoice.id);
        } catch (error) {
          // A charge already sent to the bank cannot be withdrawn (cards issued in India
          // wait 26 hours in "processing"). The plan is off either way: say so, do not fail.
          console.error("[operations/account-plan] void failed", invoice.id, error instanceof Error ? error.message : "unknown");
          unstoppable.push(toCharge(invoice));
        }
      }
      const { error } = await admin.from("subscriptions")
        .update({ status: "canceled", updated_at: new Date().toISOString() }).eq("id", row.id);
      // Stripe has the cancellation and the webhook re-syncs the row and the plan.
      if (error) console.error("[operations/account-plan] mirror failed", error.message);
    }

    if (rows.length) {
      // Best effort, as in the admin refund: Stripe already did it.
      const { error } = await admin.from("audit_log").insert({
        id: randomUUID(),
        action: "user.plan_cancelled",
        actor_id: adminId,
        target_type: "user",
        target_id: uid,
        summary: "Admin cancelled the plan of a suspended account",
        metadata: { subscriptionIds: rows.map((row) => row.id), unstoppable },
      });
      if (error) console.error("[operations/account-plan] audit_log insert failed", error.message);
    }
    return NextResponse.json({ unstoppable });
  } catch (error) { return caughtFailure(error); }
}
