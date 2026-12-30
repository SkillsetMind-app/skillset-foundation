import { after, NextResponse } from "next/server";
import type Stripe from "stripe";

import {
  ACTIVATION_FEE_CHECKOUT_PURPOSE,
  ENTERPRISE_GRANT_METADATA,
  isPlanEntitledStatus,
  PLAN_ENTITLED_STATUSES,
  PLAN_SUBSCRIPTION_CHECKOUT_PURPOSE,
  PLAN_TRIAL_DAYS,
  planAndCycleByStripePriceId,
  plans,
} from "@/data/plans";
import { normalizeLocale, type Locale } from "@/lib/i18n/config";
import { declineCodeToStore } from "@/domain/payment-decline";
import { notifyOps } from "@/lib/ops/alert";
import { buildCourseSubscriptionSaleRecords } from "@/lib/payments/course-subscription-sale";
import {
  DEFAULT_PLATFORM_FEE_BPS,
  canonicalPlatformFeeBpsForPlan,
  ledgerRefundStatus,
  platformFeeForSale,
  platformFixedFeeMinor,
  nextLedgerStatusOnDispute,
  resolveInvoicePaymentIntentId,
  sanitizeStripeSecret,
  shouldCancelCourseSubscriptionForRefund,
  shouldMarkEnrollmentRefundedAfterChargeRefund,
  shouldReleaseCheckoutLock,
  stripeFeeMinorFromBalanceTransaction,
  stripeProcessingFeeMinor,
} from "@/lib/payments/rules";
import { fromStripeAmount, toStripeAmount } from "@/lib/payments/currencies";
import { getAppUrl } from "@/lib/payments/server/app-url";
import { WITHDRAWAL_CONSENT_ACCEPTED } from "@/lib/payments/withdrawal-consent";
import { guestSignInForPurchase } from "@/lib/payments/server/guest-access-link";
import {
  sendCreatorSaleEmail,
  buildPlanPaymentFailedEmail,
  buildPlanTrialEmailPayload,
  sendPurchaseAccessEmail,
  sendResendEmail,
  type PurchaseRenewalTerms,
} from "@/lib/payments/server/purchase-access-email";
import { deliverPlanTrialEmail } from "@/lib/payments/server/plan-trial-email-delivery";
import { refundChargeOfCancelledPlan } from "@/lib/payments/server/cancelled-plan-refund";
import { getStripeClient, isStripeConfigured } from "@/lib/payments/server/stripe";
import {
  connectApplicationId,
  courseSubscriptionInterval,
  ensureCourseSubscriptionCanceled,
  hasRetainedActivationPayment,
} from "@/lib/payments/server/stripe-helpers";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";

// POST /api/webhooks/stripe — the fulfilment core. Verifies the Stripe
// signature, dedupes via two-phase idempotency on processed_stripe_events
// (processing -> done), and fulfils each handled event with the service-role
// client. Idempotency inside each handler comes from writing the payout_ledger
// row LAST and checking it FIRST (the "re-arm guard"), plus existence-guarded
// enrollment writes — so a retried/redelivered event never double-fulfils.
//
// DIRECT CHARGES: sale events now originate on the TEACHER's connected account,
// so Stripe delivers them as Connect events carrying `event.account`. The money
// itself never touches a platform balance — Stripe settles the teacher and our
// application fee at capture time. This webhook therefore only RECORDS what
// already happened; it moves no money.
//
// `payout_ledger` survives as the earnings record that powers creator reports
// and the re-arm guard. It no longer holds funds: rows are written `settled`
// with no release date, there is no release cron, and a refund does not claw a
// transfer back (the refund debits the teacher's own balance at Stripe).

const HANDLED_STRIPE_EVENT_TYPES = new Set<string>([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "payment_intent.payment_failed",
  "charge.refunded",
  "refund.failed",
  "charge.dispute.created",
  "charge.dispute.closed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.trial_will_end",
  "invoice.created",
  "invoice.payment_failed",
  "invoice.paid",
  "account.updated",
  "account.application.deauthorized",
]);

type Admin = ReturnType<typeof getSupabaseAdminClient>;

type SupabaseWrite = PromiseLike<{
  error: { message: string } | null;
}>;

async function requireSupabaseWrite(
  operation: SupabaseWrite,
  context: string,
): Promise<void> {
  const { error } = await operation;
  if (error) throw new Error(`${context}: ${error.message}`);
}

function nowIso(): string {
  return new Date().toISOString();
}

function secondsToIso(seconds: number | null | undefined): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return null;
  return new Date(seconds * 1000).toISOString();
}

// Resolve the subscription id from an Invoice across API versions (Basil moved
// it under invoice.parent.subscription_details.subscription).
function resolveInvoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const fromParent = invoice.parent?.subscription_details?.subscription;
  if (typeof fromParent === "string" && fromParent) return fromParent;
  if (fromParent && typeof fromParent === "object" && typeof fromParent.id === "string") {
    return fromParent.id;
  }
  const legacyField = (invoice as { subscription?: string | { id: string } | null })
    .subscription;
  if (typeof legacyField === "string" && legacyField) return legacyField;
  if (legacyField && typeof legacyField === "object" && typeof legacyField.id === "string") {
    return legacyField.id;
  }
  return null;
}

// --- two-phase idempotency on processed_stripe_events -----------------------
async function claimStripeEvent(
  admin: Admin,
  eventId: string,
): Promise<"process" | "duplicate"> {
  // ON CONFLICT DO NOTHING via ignoreDuplicates: rows are returned ONLY when we
  // actually inserted (won the claim). A conflict returns [] -> read the status.
  const { data: claimed, error } = await admin
    .from("processed_stripe_events")
    .upsert(
      { stripe_event_id: eventId, status: "processing", claimed_at: nowIso() },
      { onConflict: "stripe_event_id", ignoreDuplicates: true },
    )
    .select("stripe_event_id");
  if (error) throw new Error(error.message);
  if (claimed && claimed.length > 0) return "process";

  const { data: existing } = await admin
    .from("processed_stripe_events")
    .select("status")
    .eq("stripe_event_id", eventId)
    .maybeSingle();
  // Short-circuit ONLY on "done"; a stuck "processing" means a prior attempt
  // died mid-flight, so reprocess (handlers are idempotent).
  return existing?.status === "done" ? "duplicate" : "process";
}

async function markStripeEventDone(admin: Admin, eventId: string): Promise<void> {
  const { error } = await admin
    .from("processed_stripe_events")
    .update({
      status: "done",
      processed_at: nowIso(),
      // Limpa o rastro de tentativas anteriores: o evento concluiu.
      last_error: null,
      failed_at: null,
    })
    .eq("stripe_event_id", eventId);
  if (error) throw new Error(error.message);
}

// A failure here is the money path breaking: between orders.status='paid'
// and the enrollment insert there is a window in which the buyer has paid and has no
// access. Before, the only record was a console.error, and the row stayed in
// 'processing' forever — indistinguishable from an event killed by a deploy.
// There was one stuck for 16 days in production and nothing pointed to it.
//
// This does not prevent the failure; it makes it queryable (view
// stripe_events_needing_attention) and, because of that, alertable.
async function markStripeEventFailed(
  admin: Admin,
  eventId: string,
  error: unknown,
): Promise<number> {
  const message = error instanceof Error ? error.message : String(error);
  let attempts = 1;

  try {
    const { data: current } = await admin
      .from("processed_stripe_events")
      .select("attempts")
      .eq("stripe_event_id", eventId)
      .maybeSingle();
    attempts = (current?.attempts ?? 0) + 1;

    await admin
      .from("processed_stripe_events")
      .update({
        status: "failed",
        last_error: message.slice(0, 2000),
        failed_at: nowIso(),
        attempts,
      })
      .eq("stripe_event_id", eventId);
  } catch {
    // Recording the failure must never mask the original failure: the webhook has to
    // return 500 so Stripe redelivers, no matter what happens here.
  }
  return attempts;
}

// --- access email after a paid sale -----------------------------------------
// A buyer who closes the tab after paying used to get only the Stripe receipt:
// no course link, no sign-in instructions. This queues ONE purchase email with
// the course title, a plain link to the course and the account to sign in with.
//
// Once per sale, two locks deep: callers queue it right after inserting the
// sale's payout_ledger row — the row that already gates fulfilment, so a
// replayed or redelivered event returns before reaching the send — and the
// ledger id travels as Resend's Idempotency-Key, so even a double queue sends
// once. No migration, no new flag. At-most-once by design: a lost email costs
// a support ticket, a duplicate reads as spam.
//
// It never touches the enrollment. It runs after the response (the notifyOps
// pattern), so Stripe gets its 2xx without waiting on mail, and any failure —
// lookup or send — is logged and alerted, never thrown.
type AccessEmailSale = {
  userId: string;
  courseId: string;
  courseTitle: string;
  /** payout_ledger id: the order id, or the invoice id for a subscription. */
  ledgerId: string;
  locale: Locale;
  /** The sale came through guest checkout (metadata.checkout_origin). */
  fromGuestCheckout?: boolean;
  /** Subscription: price and interval of each renewal, so the email can confirm them. */
  renewal?: PurchaseRenewalTerms;
  /** The immediate-access checkbox was ticked at purchase (Stripe metadata). */
  withdrawalConsent?: boolean;
};

// The one place a lost access email becomes visible. Ids only: never the
// buyer's address, which would leave the building with the alert.
function reportLostAccessEmail(
  { userId, courseId }: Pick<AccessEmailSale, "userId" | "courseId">,
  error: unknown,
): void {
  console.error("Purchase access email failed", { courseId, userId }, error);
  notifyOps({
    event: "stripe.webhook.access_email_failed",
    severity: "warn",
    summary:
      "A paid sale's access email did not go out. The buyer only has the Stripe receipt; expect a support message.",
    context: { courseId, userId },
  });
}

// Runs the task once the response is out; after() keeps the instance alive
// until it lands. after() throws outside a request scope (tests, scripts):
// run inline there.
function afterResponse(task: () => Promise<void>): void {
  try {
    after(task);
  } catch {
    void task();
  }
}

// The list price and the interval of the subscription item: this is what each
// renewal charges (a coupon only applies to the first invoice). Without a readable
// recurring price the email is sent without the paragraph, instead of stating a wrong amount.
function subscriptionRenewalTerms(
  item: Stripe.SubscriptionItem | undefined,
  currency: string,
): PurchaseRenewalTerms | undefined {
  const unitAmount = item?.price?.unit_amount;
  // The Stripe type accepts any text here: only month and year become a phrase.
  const rawInterval = item?.price?.recurring?.interval;
  const interval = rawInterval === "month" ? "month" : rawInterval === "year" ? "year" : null;
  if (typeof unitAmount !== "number" || unitAmount <= 0) return undefined;
  if (!interval) return undefined;
  // "Every 3 months" does not fit the phrase "every month": without it, the email is not wrong.
  if ((item?.price?.recurring?.interval_count ?? 1) !== 1) return undefined;
  return { amountMinor: fromStripeAmount(unitAmount, currency), currency, interval };
}

function queuePurchaseAccessEmail(admin: Admin, sale: AccessEmailSale): void {
  afterResponse(async () => {
    try {
      const { data, error } = await admin.auth.admin.getUserById(sale.userId);
      const buyer = data?.user;
      const email = buyer?.email;
      if (error || !buyer || !email) throw new Error("Buyer account has no email to send access to.");
      await sendPurchaseAccessEmail({
        email,
        courseTitle: sale.courseTitle,
        // Same classroom path checkout's success_url lands on.
        courseUrl: `${getAppUrl()}/learn/courses/${encodeURIComponent(sale.courseId)}`,
        locale: sale.locale,
        idempotencyKey: sale.ledgerId,
        renewal: sale.renewal,
        withdrawalConsent: sale.withdrawalConsent,
        // Guest checkout buyers (no password yet) enter from this same e-mail.
        signIn: await guestSignInForPurchase(admin, buyer, sale.courseId, sale.fromGuestCheckout),
      });
    } catch (error) {
      reportLostAccessEmail(sale, error);
    }
  });
}

// --- "new sale" email to the creator ----------------------------------------
// Queued at the same point, behind the same gate, as the buyer's email: once
// per paid sale, never on renewals or redeliveries. Its Idempotency-Key gets a
// suffix because Resend rejects one key reused for a different email. It says
// "a new student" and carries no buyer data. A failure is logged and alerted
// under its own event, so it cannot throttle away a lost buyer email.
type CreatorSale = {
  ownerId: string;
  courseId: string;
  courseTitle: string;
  /** Gross sale amount, stored as value x 100. */
  amountMinor: number;
  currency: string;
  ledgerId: string;
};

function queueCreatorSaleEmail(admin: Admin, sale: CreatorSale): void {
  // A $0 order (100% coupon) grants access but is not a sale to announce.
  if (sale.amountMinor <= 0) return;
  afterResponse(async () => {
    try {
      const { data, error } = await admin.auth.admin.getUserById(sale.ownerId);
      const email = data?.user?.email;
      if (error || !email) throw new Error("Course owner has no email to notify.");
      await sendCreatorSaleEmail({
        email,
        courseTitle: sale.courseTitle,
        amountMinor: sale.amountMinor,
        currency: sale.currency,
        salesUrl: `${getAppUrl()}/teach/sales`,
        idempotencyKey: `${sale.ledgerId}:creator-sale`,
      });
    } catch (error) {
      console.error("Creator sale email failed", { courseId: sale.courseId, ownerId: sale.ownerId }, error);
      notifyOps({
        event: "stripe.webhook.creator_sale_email_failed",
        severity: "warn",
        summary:
          "A creator was not emailed about a new sale. The sale and the student's access are fine; it still shows on their sales page.",
        context: { courseId: sale.courseId, ownerId: sale.ownerId },
      });
    }
  });
}

// --- one-time checkout fulfilment -------------------------------------------
// Redeems the coupon and marks the order paid in a single transaction, with the order
// locked. The return value is the fresh status: 'settled' just became paid; 'paid'
// was already paid with this payment; 'refunded' already gave the money back; 'closed'
// was closed (expired/failed) before the payment arrived.
type PaidOrderOutcome = "settled" | "paid" | "refunded" | "closed";

async function settlePaidCourseOrder(
  admin: Admin,
  args: {
    orderId: string;
    sessionId: string;
    paymentIntentId: string;
    connectedAccountId: string | null;
    receiptUrl: string | null;
  },
): Promise<PaidOrderOutcome> {
  const { data, error } = await admin.rpc("settle_paid_course_order", {
    p_order_id: args.orderId,
    p_session_id: args.sessionId,
    p_payment_intent_id: args.paymentIntentId,
    p_connected_account_id: args.connectedAccountId,
    p_receipt_url: args.receiptUrl,
  });
  if (error) throw new Error(`Settle checkout order: ${error.message}`);
  if (data !== "settled" && data !== "paid" && data !== "refunded" && data !== "closed") {
    throw new Error("Settle checkout order returned an unknown outcome.");
  }
  return data;
}

async function finalizeCourseCouponReservation(
  admin: Admin,
  orderId: string,
): Promise<void> {
  const { error } = await admin.rpc(
    "finalize_course_coupon_reservation",
    { p_order_id: orderId },
  );
  if (error) throw new Error(error.message);
}

async function releaseCourseCouponReservation(
  admin: Admin,
  orderId: string,
): Promise<void> {
  const { error } = await admin.rpc(
    "release_course_coupon_reservation",
    { p_order_id: orderId },
  );
  if (error) throw new Error(error.message);
}

/**
 * Subscription-mode sessions carry no orderId — the order row only exists once
 * the first invoice pays — so markOrderStatus returns immediately and the
 * reservation this checkout took would stay 'reserved' forever. Since
 * reserve_course_coupon counts reserved rows against max_redemptions, ten
 * abandoned subscription checkouts would kill a 10-use coupon that nobody ever
 * redeemed. The reservation id travels on the session metadata for exactly this
 * reason; the RPC is a no-op unless the row is still 'reserved', so a
 * redelivered event cannot undo a redemption.
 */
async function releaseAbandonedSubscriptionCoupon(
  admin: Admin,
  session: Stripe.Checkout.Session,
  eventAccountId: string | null,
): Promise<void> {
  if (session.mode !== "subscription") return;
  const meta = session.metadata ?? {};
  const reservationId = meta.couponReservationId;
  if (typeof reservationId !== "string" || !reservationId) return;
  const courseId = meta.courseId ?? null;
  const foreignAccount =
    (await courseEventOwner(admin, eventAccountId, courseId, meta.teacherId ?? null)) !== "ours";
  if (!await couponReservationBelongsToSale(
    admin, reservationId, courseId, meta.userId ?? null, eventAccountId, foreignAccount,
  )) {
    return;
  }
  await releaseCourseCouponReservation(admin, reservationId);
}

// With their own keys the teacher writes the metadata: the reservation is only touched if
// it belongs to this course and this buyer (and the course is on the event's account). A reservation that
// does not exist is skipped silently; a mismatch leaves it alone and alerts ops.
async function couponReservationBelongsToSale(
  admin: Admin,
  reservationId: string,
  courseId: string | null,
  userId: string | null,
  eventAccountId: string | null,
  foreignAccount = false,
): Promise<boolean> {
  const { data: reservation, error } = await admin
    .from("course_coupon_reservations")
    .select("coupon_id,user_id")
    .eq("order_id", reservationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  // Without a reservation (deleted coupon) the RPC would have nothing to do.
  if (!reservation) return false;
  const { data: coupon, error: couponError } = await admin
    .from("course_coupons")
    .select("course_id")
    .eq("id", reservation.coupon_id)
    .maybeSingle();
  if (couponError) throw new Error(couponError.message);
  if (!foreignAccount && coupon?.course_id === courseId && reservation.user_id === userId) return true;
  reportForeignCouponReservation(reservationId, eventAccountId);
  return false;
}

function reportForeignCouponReservation(reservationId: string, eventAccountId: string | null): void {
  notifyOps({
    event: "stripe.webhook.foreign_coupon_reservation",
    severity: "critical",
    summary:
      "A Stripe event named a coupon reservation that does not belong to its sale. The reservation was not touched.",
    context: { reservationId, eventAccountId },
  });
}

/**
 * One-time storefront activation fee. A PLATFORM charge, so there is no
 * connected account and nothing to fulfil beyond stamping the column the SQL
 * publish gate reads (public.publish_teacher_course).
 *
 * Idempotent by the `is(..., null)` filter: a redelivered or replayed event
 * cannot move the recorded payment date, and Supabase reports zero matched rows
 * as success rather than an error.
 */
async function handleActivationFeePaid(
  admin: Admin,
  session: Stripe.Checkout.Session,
): Promise<void> {
  if (session.payment_status !== "paid") return;

  const uid = session.metadata?.uid;
  if (!uid) {
    throw new Error("Activation fee checkout session is missing uid metadata.");
  }

  const paymentIntentId = typeof session.payment_intent === "string"
    ? session.payment_intent : session.payment_intent?.id;
  if (!paymentIntentId) throw new Error("Activation fee session is missing its payment identity.");
  if (!await hasRetainedActivationPayment(getStripeClient(), paymentIntentId, uid)) return;

  const ts = nowIso();
  await requireSupabaseWrite(
    admin
      .from("users")
      .update({ activation_fee_paid_at: ts, updated_at: ts })
      .eq("uid", uid)
      .is("activation_fee_paid_at", null),
    "Stamp storefront activation fee",
  );

  const { error: auditError } = await admin.rpc("log_audit_event", {
    p_action: "STOREFRONT_ACTIVATION_FEE_PAID",
    p_actor_id: uid,
    p_actor_email: "",
    p_target_type: "user",
    p_target_id: uid,
    p_summary: `Storefront activation fee paid by ${uid}`,
    p_metadata: {
      checkoutSessionId: session.id,
      paymentIntentId,
      amountTotal: session.amount_total,
      currency: session.currency,
    },
  });
  if (auditError) throw new Error(auditError.message);
}

function sessionBelongsToOrder(
  order: {
    checkout_session_id: string | null;
    payout_model: string | null;
    teacher_stripe_connected_account_id: string | null;
  },
  sessionId: string,
  connectedAccountId: string | null,
): boolean {
  const accountMatches = order.payout_model === "direct_charge"
    ? Boolean(order.teacher_stripe_connected_account_id)
      && connectedAccountId === order.teacher_stripe_connected_account_id
    : ["separate_charges_and_transfers", "destination_charge"].includes(order.payout_model ?? "")
      && connectedAccountId === null;
  return Boolean(order.checkout_session_id)
    && order.checkout_session_id === sessionId
    && accountMatches;
}

async function handleCheckoutCompleted(
  admin: Admin,
  session: Stripe.Checkout.Session,
  connectedAccountId: string | null,
): Promise<void> {
  if (session.payment_status !== "paid") return;

  const metadata = session.metadata ?? {};
  const { data: metadataOrder, error: orderError } = metadata.orderId
    ? await admin.from("orders").select("*").eq("id", metadata.orderId).maybeSingle()
    : { data: null, error: null };
  if (orderError) throw new Error("Could not verify the saved checkout order.");
  let order = metadataOrder;
  // On the connected account the teacher can edit the session metadata. The session
  // recorded on the order rules: if found through it, process that order and alert ops.
  let metadataTampered = false;
  if (connectedAccountId && order?.checkout_session_id !== session.id) {
    const { data: sessionOrder, error: sessionOrderError } = await admin
      .from("orders")
      .select("*")
      .eq("checkout_session_id", session.id)
      .maybeSingle();
    if (sessionOrderError) throw new Error("Could not verify the saved checkout order.");
    if (sessionOrder) {
      order = sessionOrder;
      metadataTampered = true;
      notifyOps({
        event: "stripe.webhook.checkout_metadata_mismatch",
        severity: "critical",
        summary:
          "A paid checkout's orderId metadata did not name its saved order. The sale was fulfilled from the order saved with the session.",
        context: { orderId: sessionOrder.id, checkoutSessionId: session.id, eventAccountId: connectedAccountId },
      });
    }
  }
  // With their own keys the teacher also sells outside the platform (their own link or
  // checkout). The order is created before the session, so without an order of ours the
  // event is not ours: 2xx, nothing written. A platform event without an order keeps failing.
  if (!order && connectedAccountId) {
    console.info(`[stripe webhook] Checkout ${session.id} has no SkillsetMind order; ignored.`);
    return;
  }
  if (!order || (!metadataTampered && (!metadata.courseId || !metadata.userId))) {
    throw new Error("Missing required Checkout metadata.");
  }

  const orderId = order.id;
  const courseId = order.course_id;
  const userId = order.user_id;
  // Before, equality with the metadata guaranteed both; through the recorded session, the
  // order itself has to carry the course and the buyer.
  if (typeof courseId !== "string" || !courseId || typeof userId !== "string" || !userId) {
    throw new Error("Saved checkout order is missing its course or buyer.");
  }
  const amountMinor = Number(order.amount_minor);
  // The server attaches this session before returning its URL. Metadata is a
  // reference to that saved sale, never authority to replace its buyer or course.
  if (
    !sessionBelongsToOrder(order, session.id, connectedAccountId)
    || typeof order.currency !== "string"
    || session.currency?.toUpperCase() !== order.currency.toUpperCase()
    || !Number.isSafeInteger(amountMinor) || amountMinor < 0
    || session.amount_total !== toStripeAmount(amountMinor, order.currency)
    || (!metadataTampered && (
      metadata.courseId !== courseId || metadata.userId !== userId
      || (metadata.teacherId !== undefined && metadata.teacherId !== order.teacher_id)
      || (metadata.connectedAccountId !== undefined
        && metadata.connectedAccountId !== order.teacher_stripe_connected_account_id)
    ))
  ) {
    throw new Error("Checkout does not match its saved order.");
  }

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id || session.id;

  // Best-effort receipt url off the PaymentIntent's latest charge. Never blocks.
  let receiptUrl: string | null = null;
  // Stripe's REAL processing fee, when the balance transaction is readable.
  // Our estimate is a US-shaped guess (2.9% / 5.4% + $0.30); a Brazilian or
  // Caribbean teacher pays local rates, and this number is what their wallet
  // displays as "you earned". Null = fall back to the estimate.
  let actualStripeFeeMinor: number | null = null;
  const receiptIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id || null;
  if (receiptIntentId) {
    try {
      // Direct charges: the PaymentIntent belongs to the connected account, so
      // the lookup must carry the account header or it 404s.
      const intent = await getStripeClient().paymentIntents.retrieve(
        receiptIntentId,
        // Expanding the balance transaction here costs no extra round-trip: we
        // are already retrieving this PaymentIntent for the receipt url.
        { expand: ["latest_charge.balance_transaction"] },
        connectedAccountId ? { stripeAccount: connectedAccountId } : undefined,
      );
      const latestCharge = intent.latest_charge;
      if (latestCharge && typeof latestCharge !== "string") {
        receiptUrl = latestCharge.receipt_url ?? null;
        const balanceTransaction = latestCharge.balance_transaction;
        const rawFee = stripeFeeMinorFromBalanceTransaction(
          typeof balanceTransaction === "string" ? null : balanceTransaction,
          latestCharge.currency,
          latestCharge.amount,
        );
        if (rawFee !== null) {
          actualStripeFeeMinor = fromStripeAmount(rawFee, latestCharge.currency);
        }
      }
    } catch {
      // ponytail: receipt lookup is best-effort; never blocks fulfilment.
    }
  }

  // The coupon and the paid status change together, on the fresh row, before any
  // payment or enrollment write.
  const outcome = await settlePaidCourseOrder(admin, {
    orderId,
    sessionId: session.id,
    paymentIntentId,
    connectedAccountId,
    receiptUrl,
  });
  if (outcome === "closed") {
    // Containment, not recovery: the coupon of this order has already been released and the lock
    // may belong to another attempt. Nothing is granted; the event fails until someone
    // reconcile the payment by hand.
    notifyOps({
      event: "stripe.webhook.paid_after_close",
      severity: "critical",
      summary:
        "A one-time checkout was paid after its order was closed (expired/failed). Nothing was granted; the event keeps retrying until the payment is reconciled by hand.",
      context: { orderId, checkoutSessionId: session.id },
    });
    throw new Error("Paid checkout arrived after its order was closed.");
  }

  // Re-arm guard: the ledger row is created exactly once per order (LAST,
  // below). If it already exists this order was fully fulfilled — a redelivery
  // / async event / replay must NOT re-run fulfilment.
  const { data: existingLedger } = await admin
    .from("payout_ledger")
    .select("id")
    .eq("id", orderId)
    .maybeSingle();
  if (existingLedger) {
    // Fulfilment is complete, but a failed lock cleanup still needs its retry.
    await requireSupabaseWrite(
      admin.from("checkout_locks").delete().eq("lock_key", `${userId}__${courseId}`).eq("order_id", orderId),
      "Release settled checkout lock",
    );
    return;
  }
  // Refunded: the money has already come back. No access and no new record.
  if (outcome === "refunded") return;

  const { data: course } = await admin
    .from("courses")
    .select("*")
    .eq("id", courseId)
    .maybeSingle();
  if (!course) throw new Error(`Course ${courseId} not found.`);

  const grossAmountMinor = Number(order.amount_minor || 0);
  // ?? not || so an explicitly snapshotted 0-bps fee survives.
  const platformFeeBps = Number(order.platform_fee_bps ?? DEFAULT_PLATFORM_FEE_BPS);
  // Same formula the checkout charged: percent + the fixed part snapshotted on
  // the order (0 on orders from before the fixed fee), capped below the sale.
  const skillsetFeeMinor = platformFeeForSale(
    grossAmountMinor,
    platformFeeBps,
    Number(order.platform_fee_fixed_minor ?? 0),
  );
  const stripeFeeMinor =
    actualStripeFeeMinor ??
    stripeProcessingFeeMinor(grossAmountMinor, order.currency);
  // Under direct charges Stripe already deducted both our application fee and
  // its own processing fee from the teacher's settlement. This net is therefore
  // a RECORD of what the teacher actually received, not an amount we owe them.
  const netAmountMinor = Math.max(
    0,
    grossAmountMinor - skillsetFeeMinor - stripeFeeMinor,
  );
  const ts = nowIso();

  // payment (id = PaymentIntent), merge-safe.
  await requireSupabaseWrite(
    admin.from("payments").upsert(
      {
        id: paymentIntentId,
        order_id: orderId,
        user_id: userId,
        course_id: courseId,
        amount_minor: order.amount_minor,
        currency: order.currency,
        provider: "stripe",
        provider_payment_id: paymentIntentId,
        status: "succeeded",
        ...(receiptUrl ? { receipt_url: receiptUrl } : {}),
        updated_at: ts,
      },
      { onConflict: "id" },
    ),
    "Persist checkout payment",
  );

  // The UPSERT serializes with creator revocation and preserves progress.
  await requireSupabaseWrite(
    admin.rpc("fulfill_paid_course_access", { p_user_id: userId, p_course_id: courseId, p_source: "payment" }),
    "Fulfill checkout enrollment",
  );
  // Earnings record LAST (the re-arm gate). Written `settled` with no release
  // date: the teacher was already paid by Stripe at capture. Legacy
  // amount_minor/platform_fee_minor are mirrored (gross / skillset fee) so the
  // table's CHECK holds.
  await requireSupabaseWrite(
    admin.from("payout_ledger").insert({
      id: orderId,
      teacher_id: course.owner_id,
      teacher_stripe_connected_account_id:
        connectedAccountId ||
        order.teacher_stripe_connected_account_id ||
        course.stripe_connected_account_id ||
        null,
      course_id: courseId,
      order_id: orderId,
      payment_id: paymentIntentId,
      payment_id_is_payment_intent: true,
      kind: "course_one_time",
      amount_minor: grossAmountMinor,
      platform_fee_minor: skillsetFeeMinor,
      gross_amount_minor: grossAmountMinor,
      skillset_fee_minor: skillsetFeeMinor,
      stripe_fee_minor: stripeFeeMinor,
      net_amount_minor: netAmountMinor,
      currency: order.currency,
      platform_fee_bps: platformFeeBps,
      status: "settled",
      release_at: null,
      created_at: ts,
      updated_at: ts,
    }),
    "Create checkout earnings record",
  );
  // Enrollment and the once-per-order gate are both written: safe to tell the
  // buyer, and a replay can no longer reach this line.
  queuePurchaseAccessEmail(admin, {
    userId,
    courseId,
    courseTitle: course.title,
    ledgerId: orderId,
    locale: normalizeLocale(session.locale),
    fromGuestCheckout: session.metadata?.checkout_origin === "guest",
    withdrawalConsent: session.metadata?.withdrawalConsent === WITHDRAWAL_CONSENT_ACCEPTED,
  });
  queueCreatorSaleEmail(admin, {
    ownerId: course.owner_id,
    courseId,
    courseTitle: course.title,
    amountMinor: grossAmountMinor,
    currency: order.currency,
    ledgerId: orderId,
  });

  // Release the in-flight checkout lock now that the purchase settled — only if
  // it still belongs to THIS order (a sibling attempt's lock must survive). [B3]
  const lockKey = `${userId}__${courseId}`;
  const { data: lock } = await admin
    .from("checkout_locks")
    .select("order_id")
    .eq("lock_key", lockKey)
    .maybeSingle();
  if (lock && shouldReleaseCheckoutLock(lock.order_id, orderId)) {
    await requireSupabaseWrite(
      admin.from("checkout_locks").delete().eq("lock_key", lockKey).eq("order_id", orderId),
      "Release settled checkout lock",
    );
  }
}

// --- course-subscription invoice fulfilment ---------------------------------
async function handleCourseSubscriptionInvoicePaid(
  admin: Admin,
  invoice: Stripe.Invoice,
  eventAccountId: string | null,
): Promise<void> {
  const subscriptionId = resolveInvoiceSubscriptionId(invoice);
  if (!subscriptionId) return;

  const stripe = getStripeClient();
  // Direct charges: the subscription lives on the teacher's connected account
  // and is invisible to a platform-scoped retrieve. event.account is the only
  // source of that id here — meta.connectedAccountId sits inside the object we
  // cannot read yet.
  const subscription = await stripe.subscriptions.retrieve(
    subscriptionId,
    undefined,
    eventAccountId ? { stripeAccount: eventAccountId } : undefined,
  );
  const meta = subscription.metadata ?? {};
  const resolved = await resolveCourseSubscriptionSale(
    admin, eventAccountId, subscriptionId, meta, subscription.application,
  );
  if (!resolved) return;

  const { courseId, userId, teacherId } = resolved.sale;
  if (!courseId || !userId || !teacherId) {
    throw new Error("course_subscription invoice is missing required metadata.");
  }

  const { data: course, error: courseError } = await admin
    .from("courses")
    .select("*")
    .eq("id", courseId)
    .maybeSingle();
  // A read error must retry, never pass for "no such course".
  if (courseError) throw new Error(courseError.message);
  if (!course && eventAccountId && !resolved.fromSavedRow) {
    skipNotOurCourse("unknown_course", subscriptionId, eventAccountId);
    return;
  }
  if (!course) throw new Error(`Course ${courseId} not found for subscription invoice.`);
  const { data: owner, error: ownerError } = await admin
    .from("users")
    .select("current_plan_id,stripe_connected_account_id")
    .eq("uid", teacherId)
    .maybeSingle();
  // A transient read error must retry, never drop a real renewal as "foreign".
  if (ownerError) throw new Error(ownerError.message);

  if (isForeignCourseAccount(eventAccountId, teacherId, course, owner)) {
    reportForeignCourseSubscription(subscriptionId, eventAccountId);
    return;
  }

  // ?? / isFinite, not || — legacy metadata "0" (old 0-bps Plus subscriptions)
  // is a valid snapshotted fee and must not coerce to the default.
  const metaBps = Number(meta.platformFeeBps || NaN); // "" / undefined -> NaN, "0" -> 0
  // Fallback chain, used only when the invoice does not state the fee itself.
  const derivedFeeBps = owner
    ? canonicalPlatformFeeBpsForPlan(owner.current_plan_id)
    : Number.isFinite(metaBps) && metaBps >= 0
      ? metaBps
      : DEFAULT_PLATFORM_FEE_BPS;
  // event.account first: it is where the money actually moved, so it outranks
  // any snapshotted id that may be stale.
  const connectedAccountId =
    eventAccountId ||
    (typeof meta.connectedAccountId === "string" && meta.connectedAccountId) ||
    course.stripe_connected_account_id ||
    owner?.stripe_connected_account_id ||
    null;

  const currencyUpper = String(invoice.currency || "USD").toUpperCase();
  // Stripe's smallest unit, not ours. A ¥1,000 renewal arrives as 1000; storing
  // it raw would show the teacher ¥10 in the ledger and book our commission
  // 100x too low on every renewal.
  const grossAmountMinor = fromStripeAmount(
    Number(invoice.amount_paid || 0),
    currencyUpper,
  );
  // Stripe freezes application_fee_percent when the subscription is created and
  // keeps charging that percent on every renewal. Recomputing the fee from the
  // teacher's CURRENT plan would book a number Stripe never took: a teacher who
  // upgrades Free (10%) -> Starter (4.9%) is still charged 10% by Stripe until
  // the subscription is updated, and the ledger would claim 4.9% while 10% left the
  // charge. The subscription states the percent actually in force, so trust it;
  // the plan/metadata chain only covers subscriptions with no percent set.
  //
  // A null percent with a "0" snapshot is a fee of 0 — not a cue to re-derive
  // it from a plan the teacher may have left since.
  //
  // Better than any of that: the invoice states the fee Stripe took. Renewals
  // carry the exact percent + fixed amount set on invoice.created, and that is
  // what the ledger books whenever it is present.
  const frozenPercent = subscription.application_fee_percent;
  const platformFeeBps =
    typeof frozenPercent === "number" && frozenPercent >= 0
      ? Math.round(frozenPercent * 100)
      : metaBps === 0
        ? 0
        : derivedFeeBps;
  const invoiceFee = (invoice as { application_fee_amount?: number | null }).application_fee_amount;
  const skillsetFeeMinor =
    typeof invoiceFee === "number" && invoiceFee >= 0
      ? fromStripeAmount(invoiceFee, currencyUpper)
      : Math.floor((grossAmountMinor * platformFeeBps) / 10000);
  const stripeFeeMinor =
    grossAmountMinor > 0 ? stripeProcessingFeeMinor(grossAmountMinor, currencyUpper) : 0;
  // Record of what the teacher actually received: Stripe already took our
  // application fee and its own processing fee out of the direct charge.
  const netAmountMinor = Math.max(
    0,
    grossAmountMinor - skillsetFeeMinor - stripeFeeMinor,
  );

  // Resolve the REAL PaymentIntent so the ledger join key matches the refund
  // clawback (charge.payment_intent). Throw when a payout-bearing ledger would
  // otherwise store a degraded (invoice-id) key — forces Stripe redelivery.
  let resolvedPaymentIntentId = resolveInvoicePaymentIntentId(invoice);
  if (!resolvedPaymentIntentId && invoice.id) {
    const ledgerWillBeWritten = grossAmountMinor > 0 && Boolean(connectedAccountId);
    try {
      // Direct charges: the invoice lives on the connected account.
      const expanded = await stripe.invoices.retrieve(
        invoice.id,
        { expand: ["payments"] },
        connectedAccountId ? { stripeAccount: connectedAccountId } : undefined,
      );
      resolvedPaymentIntentId = resolveInvoicePaymentIntentId(expanded);
    } catch (error) {
      if (ledgerWillBeWritten) throw error;
      // ponytail: no ledger will be written (gross 0 / no account) -> degraded
      // key strands no clawback; proceed.
    }
  }
  const paymentId = resolvedPaymentIntentId ?? invoice.id ?? subscriptionId;

  const item = subscription.items.data[0];
  const periodEndIso = secondsToIso(
    (item as { current_period_end?: number })?.current_period_end ??
      (subscription as unknown as { current_period_end?: number }).current_period_end,
  );
  const stripeCustomerId =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer?.id ?? null;
  const ts = nowIso();

  if (!invoice.id) {
    throw new Error("course_subscription invoice is missing its Stripe id.");
  }

  const saleRecords = buildCourseSubscriptionSaleRecords({
    invoiceId: invoice.id,
    paymentId,
    paymentIntentId: resolvedPaymentIntentId,
    subscriptionId,
    userId,
    teacherId,
    connectedAccountId,
    courseId,
    courseSlug: course.slug || courseId,
    courseTitle: course.title,
    grossAmountMinor,
    currency: currencyUpper,
    platformFeeBps,
    platformFeeMinor: skillsetFeeMinor,
    createdAt: secondsToIso(invoice.created) ?? ts,
    paidAt: secondsToIso(invoice.status_transitions?.paid_at) ?? ts,
    updatedAt: ts,
  });

  // Every renewal is a first-class sale. Insert-only upserts make redelivery
  // safe and avoid changing an invoice that was subsequently refunded.
  const { error: orderError } = await admin
    .from("orders")
    .upsert(saleRecords.order, { onConflict: "id", ignoreDuplicates: true });
  if (orderError) throw new Error(orderError.message);

  const { error: paymentRecordError } = await admin
    .from("payments")
    .upsert(saleRecords.payment, { onConflict: "id", ignoreDuplicates: true });
  if (paymentRecordError) throw new Error(paymentRecordError.message);

  // Record this invoice's earnings — keyed by invoice id (one per invoice,
  // idempotent against retries). Skip if it exists, gross 0, or no connected
  // account. Nothing is held: Stripe already settled the teacher.
  // ponytail: a $0 first invoice (100% coupon) writes no ledger row, so it
  // gets no access email; gate on a dedicated flag if that case shows up.
  let firstSale = false;
  if (invoice.id && grossAmountMinor > 0 && connectedAccountId) {
    const { data: existingLedger } = await admin
      .from("payout_ledger")
      .select("id")
      .eq("id", invoice.id)
      .maybeSingle();
    if (!existingLedger) {
      const { error: ledgerInsertError } = await admin.from("payout_ledger").insert({
        id: invoice.id,
        teacher_id: teacherId,
        teacher_stripe_connected_account_id: connectedAccountId,
        course_id: courseId,
        order_id: invoice.id,
        invoice_id: invoice.id,
        subscription_id: subscriptionId,
        payment_id: paymentId,
        payment_id_is_payment_intent: Boolean(resolvedPaymentIntentId),
        kind: "course_subscription",
        amount_minor: grossAmountMinor,
        platform_fee_minor: skillsetFeeMinor,
        gross_amount_minor: grossAmountMinor,
        skillset_fee_minor: skillsetFeeMinor,
        stripe_fee_minor: stripeFeeMinor,
        net_amount_minor: netAmountMinor,
        currency: currencyUpper,
        platform_fee_bps: platformFeeBps,
        status: "settled",
        release_at: null,
        created_at: ts,
        updated_at: ts,
      });
      if (ledgerInsertError) throw new Error(ledgerInsertError.message);
      // This run wrote the invoice's gate row. Only the subscription's first
      // invoice is a purchase; renewals must not re-send access.
      firstSale = invoice.billing_reason === "subscription_create";
    }
  }

  // An old paid invoice can arrive after cancellation/refund. Book the sale
  // above, but only the subscription's CURRENT entitlement may restore access.
  // The RPC serializes with creator revocation and preserves progress.
  const entitled = subscription.status === "active" || subscription.status === "trialing";
  if (entitled) {
    try {
      await requireSupabaseWrite(
        admin.rpc("fulfill_paid_course_access", { p_user_id: userId, p_course_id: courseId, p_source: "subscription", p_subscription_id: subscriptionId }),
        "Fulfill subscription enrollment",
      );
    } catch (error) {
      // The gate row above is already written, so Stripe's retry grants the
      // course but never reaches the email again. Make that loss visible.
      if (firstSale) reportLostAccessEmail({ userId, courseId }, error);
      throw error;
    }
    if (firstSale) {
      queuePurchaseAccessEmail(admin, {
        userId,
        courseId,
        courseTitle: course.title,
        ledgerId: invoice.id,
        // Written by checkout on the subscription; older ones fall back to English.
        locale: normalizeLocale(typeof meta.locale === "string" ? meta.locale : null),
        fromGuestCheckout: meta.checkout_origin === "guest",
        renewal: subscriptionRenewalTerms(item, currencyUpper),
        withdrawalConsent: meta.withdrawalConsent === WITHDRAWAL_CONSENT_ACCEPTED,
      });
      queueCreatorSaleEmail(admin, {
        ownerId: course.owner_id,
        courseId,
        courseTitle: course.title,
        amountMinor: grossAmountMinor,
        currency: currencyUpper,
        ledgerId: invoice.id,
      });
    }
  }

  // Mirror the subscription for the learner's cancel UI + lifecycle handler.
  await requireSupabaseWrite(
    admin.from("course_subscriptions").upsert(
      {
        id: subscriptionId,
        user_id: userId,
        course_id: courseId,
        course_slug: courseId,
        teacher_id: teacherId,
        stripe_subscription_id: subscriptionId,
        stripe_customer_id: stripeCustomerId,
        status: subscription.status,
        interval: courseSubscriptionInterval(course.payment_type),
        current_period_end: periodEndIso,
        cancel_at_period_end: Boolean(subscription.cancel_at_period_end),
        latest_invoice_id: invoice.id,
        updated_at: ts,
      },
      { onConflict: "id" },
    ),
    "Persist paid course subscription",
  );

  // Burn the coupon on the FIRST paid invoice only. The Stripe coupon is
  // duration:"once", so renewals carry the same metadata but no discount —
  // finalizing on every invoice would count one buyer against the redemption
  // cap forever. The RPC is idempotent, the billing_reason gate is the intent.
  // The course was checked against event.account above; the reservation must
  // also be this course's and this buyer's.
  if (
    invoice.billing_reason === "subscription_create"
    && typeof meta.couponReservationId === "string"
    && meta.couponReservationId
    && await couponReservationBelongsToSale(admin, meta.couponReservationId, courseId, userId, eventAccountId)
  ) {
    await finalizeCourseCouponReservation(admin, meta.couponReservationId);
  }
}

// --- course-subscription lifecycle ------------------------------------------
// Full-Dashboard creators hold their own API keys, so course-subscription
// metadata on a connected account is creator-controlled. It counts only when the
// course belongs to the named teacher AND the event came from that teacher's
// account (the course's saved one or the owner's current one). Platform-level
// events (no account) are ours and always trusted.
function isForeignCourseAccount(
  eventAccountId: string | null,
  teacherId: string | null,
  course: { owner_id?: unknown; stripe_connected_account_id?: unknown } | null,
  owner: { stripe_connected_account_id?: unknown } | null,
): boolean {
  if (!eventAccountId) return false;
  return !course || !teacherId || course.owner_id !== teacherId
    || (eventAccountId !== course.stripe_connected_account_id
      && eventAccountId !== owner?.stripe_connected_account_id);
}

// "unknown_course": a connected-account object naming no course of ours (the
// teacher's own subscription). Acknowledged with a log, no ops alert.
type CourseEventOwner = "ours" | "foreign" | "unknown_course";

// Reads the course and its owner for isForeignCourseAccount. A read error
// throws: a transient failure must never turn our event into a foreign one.
async function courseEventOwner(
  admin: Admin,
  eventAccountId: string | null,
  courseId: string | null,
  teacherId: string | null,
): Promise<CourseEventOwner> {
  if (!eventAccountId) return "ours";
  const { data: course, error: courseError } = courseId
    ? await admin.from("courses").select("owner_id,stripe_connected_account_id").eq("id", courseId).maybeSingle()
    : { data: null, error: null };
  if (courseError) throw new Error(courseError.message);
  if (!course) return "unknown_course";
  const { data: owner, error: ownerError } = teacherId
    ? await admin.from("users").select("stripe_connected_account_id").eq("uid", teacherId).maybeSingle()
    : { data: null, error: null };
  if (ownerError) throw new Error(ownerError.message);
  return isForeignCourseAccount(eventAccountId, teacherId, course, owner) ? "foreign" : "ours";
}

type CourseSubscriptionSale = { courseId: string | null; userId: string | null; teacherId: string | null };

// Our own record of the subscription (written by invoice.paid or the lifecycle
// handler once the subscription was verified). The teacher cannot edit it.
async function savedCourseSubscription(
  admin: Admin,
  subscriptionId: string,
): Promise<{ courseId: string; userId: string } | null> {
  const { data, error } = await admin
    .from("course_subscriptions")
    .select("course_id,user_id")
    .eq("id", subscriptionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.course_id) return null;
  return { courseId: data.course_id, userId: data.user_id };
}

function reportCourseSubscriptionMetadataMismatch(subscriptionId: string, eventAccountId: string | null): void {
  notifyOps({
    event: "stripe.course_subscription.metadata_mismatch",
    severity: "critical",
    summary:
      "A course subscription's metadata no longer matches the sale saved for it. It was handled with the saved course and student.",
    context: { subscriptionId, eventAccountId },
    // Per connected account: one teacher can neither flood this alert (many
    // subscriptions) nor mute another teacher's.
    throttleKey: `stripe.course_subscription.metadata_mismatch:${eventAccountId ?? subscriptionId}`,
  });
}

type SubscriptionApplication = Stripe.Subscription["application"] | undefined;

// With STRIPE_CONNECT_APPLICATION_ID set, a subscription Stripe says another
// application (or the teacher's own keys, null) created is not ours. Unset: false.
function createdByOtherApplication(application: SubscriptionApplication): boolean {
  const ours = connectApplicationId();
  if (!ours) return false;
  const id = typeof application === "string" ? application : application?.id ?? null;
  return id !== ours;
}

// One rule for course-subscription events. On a connected account the saved
// row decides course and student, and the teacher is that course's owner; the
// metadata is only compared. With no row yet (the first events of a new
// subscription) or on the platform, the metadata decides, as before — and on a
// connected account the subscription must also come from our application.
// null = not a course subscription of ours.
async function resolveCourseSubscriptionSale(
  admin: Admin,
  eventAccountId: string | null,
  subscriptionId: string,
  meta: Stripe.Metadata,
  application: SubscriptionApplication,
): Promise<{ sale: CourseSubscriptionSale; fromSavedRow: boolean } | null> {
  const fromMetadata = {
    courseId: meta.courseId || null,
    userId: meta.userId || null,
    teacherId: meta.teacherId || null,
  };
  const saved = eventAccountId ? await savedCourseSubscription(admin, subscriptionId) : null;
  if (!saved) {
    if (meta.purpose !== "course_subscription") return null;
    if (eventAccountId && createdByOtherApplication(application)) {
      console.info(`[stripe webhook] Course subscription ${subscriptionId} was not created by SkillsetMind; ignored.`);
      // null = the teacher's own keys (expected). Another application id
      // may be a wrong STRIPE_CONNECT_APPLICATION_ID (e.g. the test one in
      // production): every new learner would pay without access. This needs an alarm.
      const applicationId = typeof application === "string" ? application : application?.id ?? null;
      if (applicationId) {
        notifyOps({
          event: "stripe.course_subscription.unknown_application",
          severity: "critical",
          summary:
            "A new course subscription came from another Connect application and was ignored. If this repeats, check STRIPE_CONNECT_APPLICATION_ID.",
          context: { subscriptionId, eventAccountId, applicationId },
          throttleKey: `stripe.course_subscription.unknown_application:${eventAccountId}`,
        });
      }
      return null;
    }
    return { sale: fromMetadata, fromSavedRow: false };
  }
  const { data: course, error } = await admin
    .from("courses")
    .select("owner_id")
    .eq("id", saved.courseId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const sale = { ...saved, teacherId: course?.owner_id ?? null };
  if (
    meta.purpose !== "course_subscription"
    || fromMetadata.courseId !== sale.courseId
    || fromMetadata.userId !== sale.userId
    || fromMetadata.teacherId !== sale.teacherId
  ) {
    reportCourseSubscriptionMetadataMismatch(subscriptionId, eventAccountId);
  }
  return { sale, fromSavedRow: true };
}

function skipNotOurCourse(
  ownership: Exclude<CourseEventOwner, "ours">,
  subscriptionId: string,
  eventAccountId: string | null,
): void {
  if (ownership === "foreign") {
    reportForeignCourseSubscription(subscriptionId, eventAccountId);
    return;
  }
  console.info(`[stripe webhook] Course subscription ${subscriptionId} names no SkillsetMind course; ignored.`);
}

function reportForeignCourseSubscription(subscriptionId: string, eventAccountId: string | null): void {
  notifyOps({
    event: "stripe.course_subscription.foreign_account",
    severity: "critical",
    summary:
      "A course subscription event came from an account that does not own the course. Nothing was granted or recorded.",
    context: { subscriptionId, eventAccountId },
  });
}

async function handleCourseSubscriptionLifecycle(
  admin: Admin,
  subscription: Stripe.Subscription,
  eventAccountId: string | null,
): Promise<boolean> {
  const resolved = await resolveCourseSubscriptionSale(
    admin, eventAccountId, subscription.id, subscription.metadata ?? {}, subscription.application,
  );
  if (!resolved) return false;

  const { courseId, userId, teacherId } = resolved.sale;
  if (!courseId || !userId) return true; // ours; swallow so plan handler isn't called

  const ownership = await courseEventOwner(admin, eventAccountId, courseId, teacherId);
  if (ownership !== "ours") {
    skipNotOurCourse(ownership, subscription.id, eventAccountId);
    return true; // swallow: never upsert a creator-forged row, never run the plan handler
  }

  const status = subscription.status;
  const entitled = status === "active" || status === "trialing";
  const revoke =
    status === "canceled" ||
    status === "unpaid" ||
    status === "incomplete_expired" ||
    status === "paused";

  const item = subscription.items.data[0];
  const interval = item?.price?.recurring?.interval ?? null;
  const periodEndIso = secondsToIso(
    (item as { current_period_end?: number })?.current_period_end ??
      (subscription as unknown as { current_period_end?: number }).current_period_end,
  );
  const stripeCustomerId =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer?.id ?? null;
  const ts = nowIso();

  await requireSupabaseWrite(
    admin.from("course_subscriptions").upsert(
      {
        id: subscription.id,
        user_id: userId,
        course_id: courseId,
        course_slug: courseId,
        ...(teacherId ? { teacher_id: teacherId } : {}),
        stripe_subscription_id: subscription.id,
        stripe_customer_id: stripeCustomerId,
        status,
        interval,
        current_period_end: periodEndIso,
        cancel_at_period_end: Boolean(subscription.cancel_at_period_end),
        past_due: status === "past_due" || status === "unpaid",
        updated_at: ts,
      },
      { onConflict: "id" },
    ),
    "Persist course subscription lifecycle",
  );

  const enrollmentId = `${userId}__${courseId}`;
  const { data: enrollment, error: enrollmentError } = await admin
    .from("enrollments")
    .select("status, progress_percent")
    .eq("id", enrollmentId)
    .maybeSingle();
  if (enrollmentError) throw new Error(enrollmentError.message);
  if (!enrollment) return true; // invoice.paid creates it; lifecycle never creates

  const enrollmentStatus = String(enrollment.status ?? "");
  // 'completed' revokes the same as 'active'. While the condition was only
  // `=== "active"`, canceling the subscription of an already completed course took
  // nothing away — and 'completed' is written by the LEARNER THEMSELVES: `record_lesson_progress`
  // does `case when v_progress >= 100 then 'completed'` and is granted to
  // `authenticated`. Since the policy `course_lesson_content_select` accepts
  // 'completed' exactly like 'active', the path was: subscribe for a month, mark
  // all lessons as seen, cancel — and keep the course forever.
  const holdsAccess =
    enrollmentStatus === "active" || enrollmentStatus === "completed";

  if (revoke && holdsAccess) {
    await requireSupabaseWrite(
      admin
        .from("enrollments")
        .update({ status: "revoked", updated_at: ts })
        .eq("id", enrollmentId)
        .eq("source", "subscription")
        .eq("subscription_id", subscription.id),
      "Revoke course subscription enrollment",
    );
  } else if (entitled && enrollmentStatus === "revoked") {
    // Goes back to 'completed' when the learner had already finished, instead of
    // downgrading to 'active': someone who resubscribes should not lose the completion.
    const restoredStatus =
      Number(enrollment.progress_percent ?? 0) >= 100 ? "completed" : "active";

    await requireSupabaseWrite(
      admin
        .from("enrollments")
        .update({
          status: restoredStatus,
          source: "subscription",
          subscription_id: subscription.id,
          updated_at: ts,
        })
        .eq("id", enrollmentId)
        .eq("source", "subscription")
        .eq("subscription_id", subscription.id),
      "Restore course subscription enrollment",
    );
  }
  return true;
}

// Clearing activation_fee_paid_at re-arms the SQL gate: the creator's storefront
// closes again on the next course touch. Shared by the refund and the lost
// chargeback paths — both are a total loss of the fee, and the fee is the door.
// The audit action is a parameter on purpose: a chargeback logged as a refund is
// a lie in the record everyone reads when the money is disputed later.
async function revokeStorefrontActivation(
  admin: Admin,
  entry: {
    uid: string;
    action: string;
    summary: string;
    // Json, not Record<string, unknown>: the generated RPC signature types
    // p_metadata as Json, and a widened Record does not satisfy it.
    metadata: Json;
  },
): Promise<void> {
  const revokedAt = nowIso();
  await requireSupabaseWrite(
    admin
      .from("users")
      .update({ activation_fee_paid_at: null, updated_at: revokedAt })
      .eq("uid", entry.uid),
    "Revoke storefront activation",
  );
  const { error: auditError } = await admin.rpc("log_audit_event", {
    p_action: entry.action,
    p_actor_id: entry.uid,
    p_actor_email: "",
    p_target_type: "user",
    p_target_id: entry.uid,
    p_summary: entry.summary,
    p_metadata: entry.metadata,
  });
  if (auditError) throw new Error(auditError.message);
}

async function orderExists(admin: Admin, orderId: string): Promise<boolean> {
  const { data, error } = await admin.from("orders").select("id").eq("id", orderId).maybeSingle();
  if (error) throw new Error(error.message);
  return Boolean(data);
}

// --- charge.refunded ---------------------------------------------------------
// Under direct charges a refund debits the TEACHER's own Stripe balance, and
// Stripe returns the proportional application fee to them automatically when
// the refund is issued with `refund_application_fee`. There is no platform-held
// money to claw back and no transfer to reverse — this handler only records the
// refund and revokes access.
async function handleChargeRefunded(
  admin: Admin,
  charge: Stripe.Charge,
  connectedAccountId: string | null,
): Promise<void> {
  const paymentIntentId =
    typeof charge.payment_intent === "string"
      ? charge.payment_intent
      : charge.payment_intent?.id;
  if (!paymentIntentId) return;

  // The activation fee is a PLATFORM charge with no payments row: without this
  // branch the lookup below finds nothing, falls through to the ledger path,
  // finds no course_subscription ledger and returns — leaving the creator with
  // a storefront they were refunded for. Stripe copies the PaymentIntent
  // metadata onto the charge (see payments/activation/checkout/route.ts), so
  // {uid, purpose} is already here: no extra API call.
  // A LOST DISPUTE on the fee does not fire charge.refunded; that path lives in
  // handleDisputeClosed, which reads the same metadata off the PaymentIntent.
  if (charge.metadata?.purpose === ACTIVATION_FEE_CHECKOUT_PURPOSE) {
    // Platform charge only: on a connected account this metadata is creator-made
    // and must never revoke someone else's storefront.
    if (connectedAccountId) return;
    const activationUid = charge.metadata?.uid;
    // Partial refund does not revoke: they still paid for the storefront.
    if (activationUid && charge.refunded === true) {
      await revokeStorefrontActivation(admin, {
        uid: activationUid,
        action: "STOREFRONT_ACTIVATION_FEE_REFUNDED",
        summary: `Storefront activation revoked after refund for ${activationUid}`,
        metadata: {
          chargeId: charge.id,
          paymentIntentId,
          amountRefunded: charge.amount_refunded,
          currency: charge.currency,
        },
      });
    }
    return;
  }

  const { data: payment, error: paymentError } = await admin
    .from("payments")
    .select("*")
    .eq("id", paymentIntentId)
    .maybeSingle();
  if (paymentError) throw new Error(paymentError.message);

  const isFullRefund = charge.refunded === true;
  const refundedStatus = isFullRefund ? "refunded" : "partially_refunded";
  const ts = nowIso();
  // Stripe's smallest unit, not ours. This value is stored as
  // refunded_amount_minor and later SUBTRACTED from order.amount_minor (which is
  // in our units) to cap the next partial refund — so on a zero-decimal currency
  // an unconverted total makes a ¥500 refund look like ¥5 and lets the cap pass
  // a second refund that over-refunds the order.
  const refundedAmountMinor = fromStripeAmount(
    Number(charge.amount_refunded || 0),
    String(charge.currency || "USD"),
  );

  if (!payment) {
    // Subscription invoice charge refunded from the Dashboard: no payments doc.
    // Find the subscription earnings record (paymentId == PI, kind
    // subscription) and mark it refunded.
    const { data: ledgers, error: ledgersError } = await admin
      .from("payout_ledger")
      .select("id,status,kind,subscription_id")
      .eq("payment_id", paymentIntentId)
      .limit(5);
    if (ledgersError) throw new Error(ledgersError.message);
    const ledger = (ledgers ?? []).find((l) => l.kind === "course_subscription");

    // A ONE-TIME purchase also lands here while the `payments` row has not yet
    // been written — and it never has `kind === "course_subscription"`, so the
    // silent `return` below was its path: 200 to Stripe, nothing
    // written to orders/enrollments/payout_ledger, no retry, and the
    // fulfilment (which keeps running) delivered the course to someone who had just been
    // refunded.
    //
    // Stripe copies the PaymentIntent metadata to the Charge (it is what the activation
    // fee branch, above, already depends on), so a present `orderId`
    // precisely identifies the course purchase. Here the SAME reasoning applies
    // that line ~1041 already applies in the branch below: throw so Stripe
    // resends after the fulfilment finishes, instead of losing the refund.
    // On a connected account the "orderId" may be the teacher's own: it only counts
    // if the order exists here.
    if (
      !ledger
      && typeof charge.metadata?.orderId === "string"
      && (!connectedAccountId || await orderExists(admin, charge.metadata.orderId))
    ) {
      throw new Error(
        `Refund for order ${charge.metadata.orderId} arrived before its payment row; retry this refund.`,
      );
    }

    if (!ledger) {
      const stripe = getStripeClient();
      const options = connectedAccountId ? { stripeAccount: connectedAccountId } : undefined;
      // Invoice refunds can precede invoice.paid; distinguish our course from unrelated charges before acknowledging it.
      for await (const invoicePayment of stripe.invoicePayments.list({
        payment: { type: "payment_intent", payment_intent: paymentIntentId },
        expand: ["data.invoice"],
      }, options)) {
        const invoice = typeof invoicePayment.invoice === "string"
          ? await stripe.invoices.retrieve(invoicePayment.invoice, undefined, options)
          : invoicePayment.invoice;
        if (invoice.deleted) {
          throw new Error("Refund invoice was deleted; cannot verify its course subscription.");
        }
        const subscriptionId = resolveInvoiceSubscriptionId(invoice);
        if (!subscriptionId) continue;
        // Our saved row first, as in invoice.paid: with it the subscription is
        // ours whatever its metadata says, and its sale records are coming.
        if (connectedAccountId && await savedCourseSubscription(admin, subscriptionId)) {
          throw new Error("Course subscription refund arrived before its sale records; retry this refund.");
        }
        // Prefer the immutable invoice snapshot; mutable subscription metadata is only a legacy fallback.
        const metadata = invoice.parent?.subscription_details?.metadata
          ?? (await stripe.subscriptions.retrieve(subscriptionId, undefined, options)).metadata;
        if (metadata?.purpose !== "course_subscription") continue;
        // Not created by our application: invoice.paid never books it, so there
        // is nothing to wait for. Read only when the application id is set.
        if (connectedAccountId && connectApplicationId()) {
          const { application } = await stripe.subscriptions.retrieve(subscriptionId, undefined, options);
          if (createdByOtherApplication(application)) continue;
        }
        // Sale records never come for a course that does not exist here.
        if (
          connectedAccountId
          && (await courseEventOwner(admin, connectedAccountId, metadata.courseId || null, metadata.teacherId || null))
            === "unknown_course"
        ) {
          continue;
        }
        if (!metadata.courseId || !metadata.userId || !metadata.teacherId) {
          throw new Error("Refunded course subscription is missing required metadata.");
        }
        throw new Error("Course subscription refund arrived before its sale records; retry this refund.");
      }
      return;
    }
    await requireSupabaseWrite(
      admin
        .from("payout_ledger")
        .update({
          status: ledgerRefundStatus(isFullRefund),
          refunded_amount_minor: refundedAmountMinor,
          refunded_at: ts,
          updated_at: ts,
        })
        .eq("id", ledger.id),
      "Update subscription refund ledger",
    );
    if (
      shouldCancelCourseSubscriptionForRefund({
        isFullRefund,
        ledgerKind: ledger.kind,
        subscriptionId: ledger.subscription_id,
      })
    ) {
      await ensureCourseSubscriptionCanceled(
        getStripeClient(),
        String(ledger.subscription_id),
        connectedAccountId,
      );
    }
    return;
  }

  const orderId = String(payment.order_id || "");
  if (!orderId) throw new Error(`Payment ${paymentIntentId} is missing orderId.`);

  const { data: order } = await admin
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .maybeSingle();
  if (!order) throw new Error(`Order ${orderId} not found for refunded payment.`);

  const { data: ledger, error: ledgerError } = await admin
    .from("payout_ledger")
    .select("status,kind,subscription_id")
    .eq("id", orderId)
    .maybeSingle();
  if (ledgerError) throw new Error(ledgerError.message);
  // Fulfilment writes the earnings row LAST (the re-arm gate), so "no row" means
  // the purchase is still being fulfilled, not that this order has no earnings.
  // Without this guard the update below matches zero rows -- which Supabase does
  // NOT report as an error -- we answer Stripe 200, and fulfilment then writes a
  // `settled` row for an order that was already refunded. Throw so Stripe retries
  // once fulfilment has finished.
  if (!ledger) {
    throw new Error(
      `Earnings record for order ${orderId} is not written yet; retry this refund.`,
    );
  }
  const nextLedgerStatus = ledgerRefundStatus(isFullRefund);

  await requireSupabaseWrite(
    admin
      .from("payments")
      .update({
        status: refundedStatus,
        refunded_amount_minor: refundedAmountMinor,
        refunded_at: ts,
        updated_at: ts,
      })
      .eq("id", paymentIntentId),
    "Update refunded payment",
  );

  await requireSupabaseWrite(
    admin
      .from("orders")
      .update({
        status: refundedStatus,
        refunded_amount_minor: refundedAmountMinor,
        updated_at: ts,
      })
      .eq("id", orderId),
    "Update refunded order",
  );

  await requireSupabaseWrite(
    admin
      .from("payout_ledger")
      .update({
        status: nextLedgerStatus,
        refunded_amount_minor: refundedAmountMinor,
        refunded_at: ts,
        updated_at: ts,
      })
      .eq("id", orderId),
    "Update refunded earnings record",
  );

  if (
    shouldCancelCourseSubscriptionForRefund({
      isFullRefund,
      ledgerKind: ledger?.kind,
      subscriptionId: ledger?.subscription_id,
    })
  ) {
    await ensureCourseSubscriptionCanceled(
      getStripeClient(),
      String(ledger?.subscription_id),
      connectedAccountId,
    );
  }

  if (
    shouldMarkEnrollmentRefundedAfterChargeRefund({
      isFullRefund,
      ledgerKind: ledger?.kind,
    })
    && order.user_id
    && order.course_id
  ) {
    await requireSupabaseWrite(
      admin
        .from("enrollments")
        .update({ status: "refunded", updated_at: ts })
        .eq("id", `${order.user_id}__${order.course_id}`),
      "Refund course enrollment",
    );
  }
}

// The enrollment trigger removes the certificate in the same transaction as the
// refunded status. Failures reach requireSupabaseWrite and keep the event redeliverable;
// there is no second best-effort write that could leave the certificate valid.

// --- card disputes (chargebacks) --------------------------------------------
// Under direct charges a dispute debits the TEACHER's own Stripe balance —
// the platform never held the funds. These handlers only record the contested
// state on the earnings ledger so creator reports stay truthful.
type DisputeLedger = {
  id: string;
  status: string;
  kind: string | null;
  order_id: string | null;
  subscription_id: string | null;
};

async function resolveLedgerForDispute(
  admin: Admin,
  dispute: Stripe.Dispute,
): Promise<DisputeLedger | null> {
  const paymentIntentId =
    typeof dispute.payment_intent === "string"
      ? dispute.payment_intent
      : dispute.payment_intent?.id;
  if (!paymentIntentId) return null;
  const { data, error } = await admin
    .from("payout_ledger")
    // kind + order_id are only needed by the lost branch below, but the row is
    // already being fetched — a second round trip to widen it would be waste.
    .select("id,status,kind,order_id,subscription_id")
    .eq("payment_id", paymentIntentId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as DisputeLedger | null) ?? null;
}

async function handleDisputeCreated(admin: Admin, dispute: Stripe.Dispute): Promise<void> {
  const ledger = await resolveLedgerForDispute(admin, dispute);
  if (!ledger) return;
  const next = nextLedgerStatusOnDispute({
    event: "created",
    currentStatus: ledger.status,
  });
  if (!next) return;
  await requireSupabaseWrite(
    admin
      .from("payout_ledger")
      .update({ status: next, updated_at: nowIso() })
      .eq("id", ledger.id),
    "Mark earnings disputed",
  );
  // No clawback: under direct charges the disputed funds are debited from the
  // TEACHER's Stripe balance by Stripe itself — the platform never held them,
  // so there is nothing here to reverse. This handler only records the state so
  // creator reports show the sale as contested.
}

// The activation fee is a PLATFORM charge and has no payout_ledger row, so the
// ledger lookup in handleDisputeClosed returns null and the event would be
// dropped — leaving a creator who charged the fee back with an open storefront.
// Since the gate went live that fee IS the access control, so that is free
// access to the platform, paid for by us.
//
// A Dispute carries no metadata of its own; the PaymentIntent does, because
// payments/activation/checkout mirrors {uid, purpose} onto it for exactly this.
// Returns true when it handled the dispute, false when it was an ordinary sale.
async function revokeActivationAfterLostDispute(
  admin: Admin,
  dispute: Stripe.Dispute,
): Promise<boolean> {
  const paymentIntentId =
    typeof dispute.payment_intent === "string"
      ? dispute.payment_intent
      : dispute.payment_intent?.id;
  if (!paymentIntentId) return false;

  const intent = await getStripeClient().paymentIntents.retrieve(paymentIntentId);
  if (intent.metadata?.purpose !== ACTIVATION_FEE_CHECKOUT_PURPOSE) return false;

  const uid = intent.metadata?.uid;
  // Fail closed, like handleActivationFeePaid: an activation charge without a
  // uid means the stamp cannot be traced back, and silently dropping it hands
  // out permanent access.
  if (!uid) {
    throw new Error(
      `Activation fee dispute ${dispute.id} is missing uid metadata.`,
    );
  }

  await revokeStorefrontActivation(admin, {
    uid,
    action: "STOREFRONT_ACTIVATION_FEE_CHARGEBACK",
    summary: `Storefront activation revoked after lost chargeback for ${uid}`,
    metadata: {
      disputeId: dispute.id,
      paymentIntentId,
      amount: dispute.amount,
      currency: dispute.currency,
      reason: dispute.reason,
    },
  });
  return true;
}

async function handleDisputeClosed(
  admin: Admin,
  dispute: Stripe.Dispute,
  connectedAccountId: string | null,
): Promise<void> {
  const event =
    dispute.status === "won" ? "won" : dispute.status === "lost" ? "lost" : null;
  if (!event) return; // warning_closed etc.: no money movement to settle

  // Only platform charges can be the activation fee, so a connected-account
  // dispute (every course sale) never pays for the PaymentIntent fetch.
  if (event === "lost" && !connectedAccountId) {
    if (await revokeActivationAfterLostDispute(admin, dispute)) return;
  }

  const ledger = await resolveLedgerForDispute(admin, dispute);
  if (!ledger) return;
  const next = nextLedgerStatusOnDispute({
    event,
    currentStatus: ledger.status,
  });
  if (next) {
    await requireSupabaseWrite(
      admin
        .from("payout_ledger")
        .update({ status: next, updated_at: nowIso() })
        .eq("id", ledger.id),
      "Resolve payout dispute",
    );
  }

  // A LOST chargeback is a full loss of funds — same money outcome as a refund,
  // so it has to have the same access outcome. handleChargeRefunded revokes the
  // enrollment; a dispute never fires charge.refunded, so without this the buyer
  // keeps the course for free. Deliberately OUTSIDE the `next` guard above:
  // nextLedgerStatusOnDispute only resolves "lost" when the ledger already sits
  // at "disputed", so a missed dispute.created would otherwise swallow the
  // revocation too. The update is idempotent, so a redelivery is harmless.
  if (
    event === "lost"
    && shouldMarkEnrollmentRefundedAfterChargeRefund({
      isFullRefund: true,
      ledgerKind: ledger.kind,
    })
    && ledger.order_id
  ) {
    // payout_ledger has no user_id; the student is only reachable through the
    // order. Subscription ledgers are excluded by the rule above precisely
    // because their order_id is an invoice id with no matching order row.
    const { data: order, error: orderError } = await admin
      .from("orders")
      .select("user_id, course_id")
      .eq("id", ledger.order_id)
      .maybeSingle();
    if (orderError) throw new Error(orderError.message);
    if (order?.user_id && order?.course_id) {
      await requireSupabaseWrite(
        admin
          .from("enrollments")
          .update({ status: "refunded", updated_at: nowIso() })
          .eq("id", `${order.user_id}__${order.course_id}`),
        "Revoke enrollment after lost chargeback",
      );
    }
  }
  // Stripe keeps subscriptions running after disputes unless optional account
  // settings cancel them. A lost payment must stop billing regardless of those
  // settings; the subscription lifecycle event revokes its course access.
  if (event === "lost" && ledger.kind === "course_subscription") {
    if (!ledger.subscription_id) throw new Error("Disputed subscription has no subscription identity.");
    await ensureCourseSubscriptionCanceled(
      getStripeClient(), ledger.subscription_id, connectedAccountId,
    );
  }
}

// Notes why the card was refused on an order still waiting for payment. The
// account is part of the match: the metadata alone comes from an account whose
// owner can edit it. A paid order is never touched.
async function recordDecline(admin: Admin, intent: Stripe.PaymentIntent, connectedAccountId: string | null): Promise<void> {
  const orderId = intent.metadata?.orderId;
  if (!orderId || !connectedAccountId) return;
  await requireSupabaseWrite(
    admin
      .from("orders")
      .update({ last_decline_code: declineCodeToStore(intent.last_payment_error), last_decline_at: nowIso() })
      .eq("id", orderId)
      .eq("teacher_stripe_connected_account_id", connectedAccountId)
      .eq("status", "pending"),
    "Record card decline",
  );
}

// --- terminal order status (expired / failed) with lock release + B2 guard --
async function markOrderStatus(
  admin: Admin,
  session: Stripe.Checkout.Session,
  connectedAccountId: string | null,
  status: "failed" | "cancelled",
): Promise<void> {
  const orderId = session.metadata?.orderId;
  if (!orderId) return;

  const { data: order, error: orderError } = await admin
    .from("orders")
    .select("status,user_id,course_id,checkout_session_id,payout_model,teacher_stripe_connected_account_id")
    .eq("id", orderId)
    .maybeSingle();
  if (orderError) throw new Error(orderError.message);

  // The order is always created before the Checkout session opens, so an absent
  // order means a bogus id — nothing to mark. ponytail: no partial insert (it
  // would violate NOT NULL on amount_minor/currency/user_id anyway).
  if (!order) return;

  // Retry if the session is not attached yet; metadata alone cannot authorize cleanup.
  if (!sessionBelongsToOrder(order, session.id, connectedAccountId)) {
    throw new Error("Terminal checkout event does not match its saved order.");
  }

  // The read above only fails early. The RPC decides, with the order locked:
  // paid/refunded never goes down [B2], an order with an already redeemed coupon is
  // settling and stays as it is, and a reserved coupon, the lock of THIS order [B3] and the
  // status change together or not at all.
  await requireSupabaseWrite(
    admin.rpc("close_unpaid_course_order", {
      p_order_id: orderId,
      p_session_id: session.id,
      p_status: status,
      p_connected_account_id: connectedAccountId,
    }),
    "Close unpaid checkout order",
  );
}

// --- plan subscription sync (currentPlanId + commission) --------------------
async function uidFromCustomer(
  admin: Admin,
  customer: string | Stripe.Customer | Stripe.DeletedCustomer,
): Promise<string | null> {
  const customerId = typeof customer === "string" ? customer : customer.id;
  if (!customerId) return null;
  const { data, error } = await admin
    .from("users")
    .select("uid")
    .eq("stripe_customer_id", customerId)
    .limit(1)
    .maybeSingle();
  // Discarding `error` here would turn a transient lookup failure into "no such
  // user": the caller returns early on null, the event is marked processed, and
  // that subscription never syncs again. Throw so Stripe retries.
  if (error) throw new Error(error.message);
  return data?.uid ?? null;
}

async function syncSubscriptionFromStripe(
  admin: Admin,
  subscription: Stripe.Subscription,
): Promise<void> {
  const uid =
    (subscription.metadata?.uid as string | undefined) ??
    (await uidFromCustomer(admin, subscription.customer));
  if (!uid) return;

  const item = subscription.items.data[0];
  const priceId = item?.price?.id ?? null;
  // Legacy Prices too: a $19 Starter subscription is still Starter.
  const match = priceId ? planAndCycleByStripePriceId(priceId) : undefined;
  if (!match || !priceId) return;
  // Enterprise is granted only by hand (ENTERPRISE_GRANT_METADATA). A switch to
  // an Enterprise Price any other way — a portal still listing it — keeps the
  // row in sync but grants no plan, and ops are told to revert it.
  const enterpriseGranted =
    subscription.metadata?.[ENTERPRISE_GRANT_METADATA.key] === ENTERPRISE_GRANT_METADATA.value;
  const planId = match.plan.id === "plus" && !enterpriseGranted ? null : match.plan.id;
  if (!planId && isPlanEntitledStatus(subscription.status)) {
    notifyOps({
      event: "stripe.plan.enterprise_not_granted",
      severity: "critical",
      summary:
        "A plan subscription moved to an Enterprise Price without the admin grant. No plan was granted; revert it in Stripe.",
      context: { subscriptionId: subscription.id, uid },
    });
  }
  const cycle = match.cycle;

  const periodStart = secondsToIso(
    (item as { current_period_start?: number })?.current_period_start ??
      (subscription as unknown as { current_period_start?: number }).current_period_start,
  );
  const periodEnd = secondsToIso(
    (item as { current_period_end?: number })?.current_period_end ??
      (subscription as unknown as { current_period_end?: number }).current_period_end,
  );
  const ts = nowIso();

  await requireSupabaseWrite(
    admin.from("subscriptions").upsert(
      {
        id: subscription.id,
        user_id: uid,
        plan_id: planId,
        cycle,
        stripe_customer_id:
          typeof subscription.customer === "string"
            ? subscription.customer
            : subscription.customer.id,
        stripe_subscription_id: subscription.id,
        stripe_price_id: priceId,
        status: subscription.status,
        past_due: subscription.status === "past_due" || subscription.status === "unpaid",
        current_period_start: periodStart,
        current_period_end: periodEnd,
        cancel_at_period_end: Boolean(subscription.cancel_at_period_end),
        trial_end: secondsToIso(subscription.trial_end),
        updated_at: ts,
      },
      { onConflict: "id" },
    ),
    "Persist plan subscription",
  );

  if (subscription.trial_start != null) {
    await recordPlanTrial(admin, uid, subscription);
  }

  // Entitlement must reflect ALL of this user's live subscriptions, not just the
  // one in this event. Stripe checkout never replaces an existing subscription,
  // so an upgraded creator holds two rows: cancelling the old cheap one fires
  // subscription.deleted for it, and writing `entitled ? planId : "free"` from
  // that single event would drop a paying Pro customer to free (and an
  // `updated` event on the cheaper sub would overwrite the higher plan). The
  // upsert above already made this row current, so resolve from the table and
  // keep the best live tier, by the order of `plans` (free < basic < starter <
  // pro < plus). Not by fee: Basic charges what free does and would never win.
  // Unknown plan ids rank -1 and lose. `trialing` counts: during the trial the
  // plan works in full, lower commission and limits included.
  const { data: liveSubscriptions, error: liveSubscriptionsError } = await admin
    .from("subscriptions")
    .select("plan_id")
    .eq("user_id", uid)
    .in("status", [...PLAN_ENTITLED_STATUSES]);
  if (liveSubscriptionsError) throw new Error(liveSubscriptionsError.message);

  // A house account (plan_grants, written only by SQL) keeps its granted plan
  // with no subscription; a paid plan above the grant still wins.
  const { data: grant, error: grantError } = await admin
    .from("plan_grants")
    .select("plan_id")
    .eq("uid", uid)
    .maybeSingle();
  if (grantError) throw new Error(grantError.message);

  const tier = (id: string) => plans.findIndex((plan) => plan.id === id);
  const effectivePlanId = (liveSubscriptions ?? []).reduce<string>((best, row) => {
    const candidate = row.plan_id as string | null;
    if (!candidate) return best;
    return tier(candidate) > tier(best) ? candidate : best;
  }, grant?.plan_id ?? "free");

  await requireSupabaseWrite(
    admin
      .from("users")
      .update({ current_plan_id: effectivePlanId, updated_at: ts })
      .eq("uid", uid),
    "Update subscriber plan",
  );
}

// --- fixed per-sale fee on student-subscription renewals ----------------------
// Stripe takes only a percent on a subscription, so a renewal's fee (plan
// percent + the fixed ~US$0.30) is written on the invoice itself while it is
// still a draft: Stripe holds automatic-collection invoices about an hour after
// our 2xx to invoice.created (up to 72 h if we fail), and an invoice-level
// application_fee_amount overrides the subscription's percent. The FIRST
// invoice is paid synchronously at checkout and never waits; it carries the
// percent-equivalent set there. The rate is the teacher's plan NOW: a renewal
// is a new sale, and new sales use the current plan.
async function handleCourseSubscriptionInvoiceCreated(
  admin: Admin,
  invoice: Stripe.Invoice,
  eventAccountId: string,
): Promise<void> {
  if (invoice.status !== "draft" || invoice.billing_reason === "subscription_create") return;
  const amountDue = Number(invoice.amount_due || 0);
  if (amountDue <= 0) return;
  const subscriptionId = resolveInvoiceSubscriptionId(invoice);
  if (!subscriptionId) return;

  const subscription = await getStripeClient().subscriptions.retrieve(
    subscriptionId,
    undefined,
    { stripeAccount: eventAccountId },
  );
  const resolved = await resolveCourseSubscriptionSale(
    admin, eventAccountId, subscription.id, subscription.metadata ?? {}, subscription.application,
  );
  const teacherId = resolved?.sale.teacherId;
  if (!resolved || !teacherId) return;
  // Same ownership check as invoice.paid: the fee follows the course owner's
  // plan, so the course must belong to that teacher and to this account.
  const ownership = await courseEventOwner(admin, eventAccountId, resolved.sale.courseId, teacherId);
  if (ownership !== "ours") {
    skipNotOurCourse(ownership, subscription.id, eventAccountId);
    return;
  }

  const { data: owner, error } = await admin
    .from("users")
    .select("current_plan_id")
    .eq("uid", teacherId)
    .maybeSingle();
  if (error) throw new Error(error.message);

  const currency = String(invoice.currency || "usd");
  const fee = platformFeeForSale(
    amountDue,
    canonicalPlatformFeeBpsForPlan(owner?.current_plan_id),
    toStripeAmount(platformFixedFeeMinor(currency, owner?.current_plan_id), currency),
  );
  if (fee <= 0) {
    // Only a 0% plan clears the subscription's percent: a tiny renewal on a
    // paid-commission plan also floors to 0, and must keep its percent.
    if (canonicalPlatformFeeBpsForPlan(owner?.current_plan_id) === 0) {
      await clearInheritedRenewalFee(subscription, invoice, eventAccountId);
    }
    return;
  }
  try {
    await getStripeClient().invoices.update(
      invoice.id!,
      { application_fee_amount: fee },
      { stripeAccount: eventAccountId },
    );
  } catch (error) {
    // A redelivery can land after Stripe finalized the invoice (the snapshot
    // above still says draft). Retrying cannot help, and a 500 would loop for
    // three days: log it and let the renewal keep the subscription's percent.
    if ((error as { code?: string }).code !== "invoice_not_editable") {
      const current = await getStripeClient().invoices.retrieve(
        invoice.id!,
        undefined,
        { stripeAccount: eventAccountId },
      );
      if (current.status === "draft") throw error;
    }
    console.warn(
      `[stripe webhook] invoice.created: ${invoice.id} is no longer editable; the renewal keeps the subscription's percent.`,
    );
  }
}

// A 0% plan (Pro, Enterprise) adds nothing to a renewal. But a student
// subscription sold while the teacher was on a paid-commission plan still
// carries that plan's percent: clear it on the subscription (this and every
// later renewal, and invoice.paid then books the plan's 0) and zero this draft.
// Never a retry loop — a refusal would hold the renewal up to 72 h — so a
// failure is logged and sent to ops, who can run scripts/plan-repricing.mjs.
async function clearInheritedRenewalFee(
  subscription: Stripe.Subscription,
  invoice: Stripe.Invoice,
  eventAccountId: string,
): Promise<void> {
  if (!(Number(subscription.application_fee_percent) > 0)) return;
  const stripe = getStripeClient();
  try {
    await stripe.subscriptions.update(
      subscription.id,
      { application_fee_percent: "" },
      { stripeAccount: eventAccountId },
    );
    await stripe.invoices.update(
      invoice.id!,
      { application_fee_amount: 0 },
      { stripeAccount: eventAccountId },
    );
  } catch (error) {
    console.warn(`[stripe webhook] invoice.created: could not clear the inherited fee on ${subscription.id}.`, error);
    notifyOps({
      event: "stripe.webhook.zero_plan_fee_not_cleared",
      severity: "warn",
      summary:
        "A 0% plan teacher's student renewal kept the old plan's fee. Run scripts/plan-repricing.mjs for this account.",
      context: { subscriptionId: subscription.id, invoiceId: invoice.id ?? null },
    });
  }
}

// One trial per creator account, ever: the first subscription that starts a
// trial claims the account's row. ignoreDuplicates — a later event (a plan
// change during the trial, a renewal, a second subscription) never rewrites it,
// so the checkout keeps refusing a second trial.
async function recordPlanTrial(
  admin: Admin,
  uid: string,
  subscription: Stripe.Subscription,
): Promise<void> {
  await requireSupabaseWrite(
    admin.from("creator_plan_trials").upsert(
      {
        user_id: uid,
        stripe_subscription_id: subscription.id,
        trial_end: secondsToIso(subscription.trial_end),
      },
      { onConflict: "user_id", ignoreDuplicates: true },
    ),
    "Record plan trial",
  );
}

async function previewPlanTrialPayment(subscriptionId: string): Promise<Stripe.Invoice> {
  let invoice: Stripe.Invoice;
  try {
    invoice = await getStripeClient().invoices.createPreview({ subscription: subscriptionId });
  } catch {
    throw new Error("Could not preview the plan trial payment.");
  }
  if (!Number.isSafeInteger(invoice.amount_due) || invoice.amount_due < 0
    || !/^[a-z]{3}$/.test(invoice.currency)) {
    throw new Error("Invalid plan trial payment preview.");
  }
  return invoice;
}

// The delivery RPC freezes the first payload and bounds uncertain retries.
async function handlePlanTrialWillEnd(
  admin: Admin,
  subscription: Stripe.Subscription,
): Promise<void> {
  // Cancelled during the trial, or already converted: nothing will be charged.
  if (
    subscription.status !== "trialing"
    || subscription.cancel_at_period_end
    || subscription.trial_end == null
  ) {
    return;
  }
  const uid =
    (subscription.metadata?.uid as string | undefined) ??
    (await uidFromCustomer(admin, subscription.customer));
  if (!uid) return;
  const price = subscription.items.data[0]?.price;
  const match = price?.id ? planAndCycleByStripePriceId(price.id) : undefined;
  if (!match || !price) return;

  await recordPlanTrial(admin, uid, subscription);
  const { data: trial, error: trialError } = await admin
    .from("creator_plan_trials")
    .select("reminder_sent_at")
    .eq("stripe_subscription_id", subscription.id)
    .maybeSingle();
  if (trialError) throw new Error("Could not read the trial reminder delivery marker.");
  if (!trial || trial.reminder_sent_at) return;

  await deliverPlanTrialEmail(admin, `trial_will_end:${subscription.id}`, async () => {
    const invoice = await previewPlanTrialPayment(subscription.id);
    const { data, error } = await admin.auth.admin.getUserById(uid);
    const email = data?.user?.email;
    if (error || !email) throw new Error("Subscriber account has no email for the trial reminder.");
    return buildPlanTrialEmailPayload({
      email,
      locale: normalizeLocale(subscription.metadata?.locale),
      trialEnd: new Date(subscription.trial_end! * 1000),
      amountMinor: invoice.amount_due,
      currency: invoice.currency,
      billingUrl: `${getAppUrl()}/account/billing?tab=subscriptions`,
    });
  });
  await requireSupabaseWrite(
    admin
      .from("creator_plan_trials")
      .update({ reminder_sent_at: nowIso() })
      .eq("stripe_subscription_id", subscription.id),
    "Confirm trial reminder delivery",
  );
}

// checkout.session.completed for a plan checkout that opened a trial: one
// acknowledgement with the auto-renewal terms and how to cancel (California's
// ARL; Stripe sends no receipt for the $0 trial invoice). Idempotent: the
// event claim stops processed events; the delivery row freezes the payload
// and prevents automatic replay after an uncertain send outlives deduplication.
async function handlePlanCheckoutCompleted(
  admin: Admin,
  session: Stripe.Checkout.Session,
): Promise<void> {
  const subscriptionId =
    typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
  if (!subscriptionId) return;
  const subscription = await getStripeClient().subscriptions.retrieve(subscriptionId);
  if (
    subscription.status !== "trialing"
    || subscription.cancel_at_period_end
    || subscription.trial_end == null
  ) {
    return;
  }
  const uid = (subscription.metadata?.uid as string | undefined) ?? session.metadata?.uid;
  const price = subscription.items.data[0]?.price;
  const match = price?.id ? planAndCycleByStripePriceId(price.id) : undefined;
  if (!uid || !match || !price) return;

  await deliverPlanTrialEmail(admin, `trial_started:${subscription.id}`, async () => {
    const invoice = await previewPlanTrialPayment(subscription.id);
    const { data, error } = await admin.auth.admin.getUserById(uid);
    const email = data?.user?.email;
    if (error || !email) throw new Error("Subscriber account has no email for the trial acknowledgement.");
    return buildPlanTrialEmailPayload({
      email,
      locale: normalizeLocale(subscription.metadata?.locale),
      trialDays: PLAN_TRIAL_DAYS,
      trialEnd: new Date(subscription.trial_end! * 1000),
      amountMinor: invoice.amount_due,
      currency: invoice.currency,
      billingUrl: `${getAppUrl()}/account/billing?tab=subscriptions`,
    });
  });
}

async function handleInvoicePaymentFailed(
  admin: Admin,
  invoice: Stripe.Invoice,
  eventAccountId: string | null,
): Promise<void> {
  const subscriptionId = resolveInvoiceSubscriptionId(invoice);
  if (!subscriptionId) return;
  const ts = nowIso();

  let subscription: Stripe.Subscription | null = null;
  try {
    // Course subscriptions live on the connected account (direct charges);
    // plan subscriptions live on the platform, where event.account is null.
    subscription = await getStripeClient().subscriptions.retrieve(
      subscriptionId,
      undefined,
      eventAccountId ? { stripeAccount: eventAccountId } : undefined,
    );
  } catch (retrieveError) {
    // A deleted subscription (404) is terminal: fall through and let the plan
    // update no-op. Anything else -- network blip, Stripe 5xx, rate limit --
    // must NOT be swallowed. Without the object we cannot tell a course
    // subscription from a plan one, so we would update the plan table with a
    // course subscription id, match zero rows (which Supabase does not report as
    // an error), answer 200, and lose the past_due flag permanently.
    const code = (retrieveError as { code?: string } | null)?.code;
    if (code !== "resource_missing") throw retrieveError;
  }

  // On a connected account the saved row decides, not the editable metadata:
  // the update is keyed by our row, so a subscription without one changes nothing.
  if (eventAccountId || subscription?.metadata?.purpose === "course_subscription") {
    await requireSupabaseWrite(
      admin
        .from("course_subscriptions")
        .update({ past_due: true, updated_at: ts })
        .eq("id", subscriptionId),
      "Mark course subscription past due",
    );
    return;
  }

  // Plan subscriptions only ever live on the platform; a connected-account
  // event here is a teacher's own Stripe subscription and has no plan row.
  if (eventAccountId) return;

  // A zero-row update is a silent success in PostgREST, so past_due would be
  // lost for good. Retry only while the subscription still exists in Stripe: a
  // deleted one 404s above and leaves `subscription` null, and retrying that
  // would loop until Stripe gives up.
  const { data: updatedPlan, error: planError } = await admin
    .from("subscriptions")
    .update({ past_due: true, updated_at: ts })
    .eq("id", subscriptionId)
    .select("id, user_id")
    .maybeSingle();
  if (planError) {
    throw new Error(`Mark plan subscription past due: ${planError.message}`);
  }
  if (!updatedPlan && subscription) {
    throw new Error(
      `Mark plan subscription past due: no row for ${subscriptionId} yet`,
    );
  }
  if (updatedPlan && subscription) warnPlanPaymentFailed(admin, invoice, subscription, updatedPlan.user_id);
}

// First refusal of a plan charge: the creator has a week before new sales stop
// (creator_has_current_plan), so they and operations hear about it now. Stripe's
// later retries of the same invoice stay quiet.
function warnPlanPaymentFailed(
  admin: Admin,
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
  uid: string,
): void {
  // Only a plan that was running gets the 7 days: a first payment refused at
  // checkout stays `incomplete` and never opened sales.
  if ((invoice.attempt_count ?? 1) > 1 || subscription.status !== "past_due") return;
  notifyOps({
    event: "stripe.plan.payment_failed",
    severity: "warn",
    summary: "A creator's plan charge was refused. Their sales stay open for 7 days, then close until it is paid.",
    context: { subscriptionId: subscription.id, uid },
    throttleKey: `stripe.plan.payment_failed:${subscription.id}`,
  });
  afterResponse(async () => {
    try {
      const { data, error } = await admin.auth.admin.getUserById(uid);
      const email = data?.user?.email;
      if (error || !email) throw new Error("Creator account has no email for the payment warning.");
      await sendResendEmail({
        to: email,
        ...buildPlanPaymentFailedEmail({
          locale: normalizeLocale(subscription.metadata?.locale),
          amountMinor: invoice.amount_due,
          currency: invoice.currency,
          // The tab with the button to Stripe's page, where the card is changed.
          billingUrl: `${getAppUrl()}/account/billing?tab=payment-methods`,
        }),
        idempotencyKey: `plan-payment-failed:${invoice.id}`,
      });
    } catch (error) {
      console.error("Plan payment warning failed", { subscriptionId: subscription.id }, error);
      notifyOps({
        event: "stripe.plan.payment_failed_email_lost",
        severity: "critical",
        summary: "The creator was not told that their plan charge was refused. Contact them before their sales close.",
        context: { subscriptionId: subscription.id, uid },
      });
    }
  });
}

async function handleConnectedAccountUpdated(
  admin: Admin,
  account: Stripe.Account,
): Promise<void> {
  const ts = nowIso();
  const ready = Boolean(account.charges_enabled && account.payouts_enabled);

  await requireSupabaseWrite(
    admin
      .from("users")
      .update({
        stripe_connect_status: ready ? "ready" : "onboarding_required",
        stripe_connect_charges_enabled: Boolean(account.charges_enabled),
        stripe_connect_payouts_enabled: Boolean(account.payouts_enabled),
        // Backfills accounts created before the column existed. Omitted, never
        // nulled, when Stripe leaves it out of the payload.
        ...(account.country ? { stripe_connect_country: account.country.toUpperCase() } : {}),
        stripe_connect_updated_at: ts,
        updated_at: ts,
      })
      .eq("stripe_connected_account_id", account.id)
      // A late account.updated does not undo the disconnection. Reconnecting creates a
      // new account (status "created") or goes through the refresh, which reads Stripe.
      .or("stripe_connect_status.is.null,stripe_connect_status.neq.disconnected"),
    "Sync connected account readiness",
  );
}

// The teacher disconnected the platform in their own Stripe dashboard: nothing more
// is charged or paid out through here. The account id stays (refunds and history use it).
// Idempotent; an unknown account matches zero rows and the event still returns 2xx.
async function handleConnectedAccountDeauthorized(
  admin: Admin,
  accountId: string | null,
): Promise<void> {
  if (!accountId) return;
  const ts = nowIso();
  const { data: teachers, error } = await admin
    .from("users")
    .update({
      stripe_connect_status: "disconnected",
      stripe_connect_charges_enabled: false,
      stripe_connect_payouts_enabled: false,
      stripe_connect_updated_at: ts,
      updated_at: ts,
    })
    .eq("stripe_connected_account_id", accountId)
    .select("uid");
  if (error) throw new Error(`Mark connected account deauthorized: ${error.message}`);
  // Learner subscriptions on that account remain on their Stripe: someone needs to look.
  for (const teacher of teachers ?? []) {
    notifyOps({
      event: "stripe.connect.deauthorized",
      severity: "warn",
      summary:
        "A teacher disconnected SkillsetMind from their Stripe account. They can no longer sell here; check their active student subscriptions.",
      context: { uid: teacher.uid },
    });
  }
}

function constructStripeWebhookEvent(
  rawBody: string,
  signature: string,
  webhookSecrets: string[],
): Stripe.Event | null {
  const stripe = getStripeClient();

  for (const secret of webhookSecrets) {
    try {
      return stripe.webhooks.constructEvent(rawBody, signature, secret);
    } catch {
      // Stripe assigns a distinct signing secret to each webhook endpoint.
    }
  }

  return null;
}

export async function POST(request: Request) {
  const secret = sanitizeStripeSecret(process.env.STRIPE_SECRET_KEY);
  const stripeMode = secret.ok
    ? /^(?:sk|rk)_(live|test)_.+$/.exec(secret.key)?.[1]
    : undefined;
  const webhookSecrets = [
    process.env.STRIPE_WEBHOOK_SECRET,
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
  ].filter((secret): secret is string => Boolean(secret));
  if (!isStripeConfigured() || !stripeMode || webhookSecrets.length === 0) {
    return NextResponse.json(
      { error: "Stripe webhook is not configured.", code: "payments_not_configured" },
      { status: 503 },
    );
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing Stripe signature." }, { status: 400 });
  }

  const rawBody = await request.text();
  const event = constructStripeWebhookEvent(rawBody, signature, webhookSecrets);
  if (!event) {
    // A signature that does not verify is either a misconfigured secret or
    // someone forging payment events. Both need a human today, not whenever
    // the logs are next read.
    notifyOps({
      event: "stripe.webhook.bad_signature",
      severity: "critical",
      summary:
        "A Stripe webhook arrived with a signature that did not verify. Either the signing secret is wrong or someone is forging payment events.",
    });
    return NextResponse.json({ error: "Invalid Stripe webhook signature." }, { status: 400 });
  }

  // A live payment must remain retryable when the server has a test key.
  if (event.livemode && stripeMode === "test" && HANDLED_STRIPE_EVENT_TYPES.has(event.type)) {
    return NextResponse.json(
      { error: "Live Stripe events require a live API key.", code: "payments_not_configured" },
      { status: 503 },
    );
  }

  // Production Connect endpoints can also receive test events; ignore those
  // before claiming anything. Match the server key, not NODE_ENV.
  if (event.livemode !== (stripeMode === "live") || !HANDLED_STRIPE_EVENT_TYPES.has(event.type)) {
    return NextResponse.json({ received: true, ignored: true });
  }

  const admin = getSupabaseAdminClient();
  try {
    const claim = await claimStripeEvent(admin, event.id);
    if (claim === "duplicate") {
      return NextResponse.json({ received: true, duplicate: true });
    }

    // Connect events carry the connected account that owns the object. Sale
    // events now originate there (direct charges), so every downstream Stripe
    // read/write must be made against this account. Null for platform-level
    // events such as account.updated and platform billing.
    const eventAccountId = event.account ?? null;

    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object;
        if (session.metadata?.purpose === ACTIVATION_FEE_CHECKOUT_PURPOSE) {
          // Platform fee, not a course sale. Must be discriminated BEFORE
          // handleCheckoutCompleted: that handler requires orderId/courseId/
          // userId metadata and throws without them, which would 500 the webhook
          // and leave Stripe retrying the event forever.
          // The fee is a PLATFORM charge. Full-Dashboard creators hold their own
          // API keys, so the same metadata on a connected account is creator-made.
          if (!eventAccountId) await handleActivationFeePaid(admin, session);
        } else if (session.mode !== "subscription") {
          await handleCheckoutCompleted(admin, session, eventAccountId);
        } else if (
          !eventAccountId
          && session.metadata?.purpose === PLAN_SUBSCRIPTION_CHECKOUT_PURPOSE
        ) {
          // Only the trial acknowledgement email: the plan itself is synced by
          // customer.subscription.*.
          await handlePlanCheckoutCompleted(admin, session);
        }
        // subscription-mode sessions are owned by customer.subscription.* / invoice.paid
        break;
      }
      case "checkout.session.async_payment_failed":
        await markOrderStatus(admin, event.data.object, eventAccountId, "failed");
        await releaseAbandonedSubscriptionCoupon(admin, event.data.object, eventAccountId);
        break;
      case "checkout.session.expired":
        await markOrderStatus(admin, event.data.object, eventAccountId, "cancelled");
        await releaseAbandonedSubscriptionCoupon(admin, event.data.object, eventAccountId);
        break;
      case "payment_intent.payment_failed":
        // A declined card can be retried in the same session; only terminal session events release it.
        await recordDecline(admin, event.data.object, eventAccountId);
        break;
      case "charge.refunded":
        await handleChargeRefunded(admin, event.data.object, eventAccountId);
        break;
      case "refund.failed": {
        // The bank returned the money after charge.refunded had already recorded
        // the refund: the buyer may have neither the money nor the access.
        // ponytail: a person settles it (pay another way or reopen the access);
        // automate if it ever happens more than rarely.
        const refund = event.data.object;
        notifyOps({
          event: "stripe.webhook.refund_failed",
          throttleKey: refund.id,
          severity: "critical",
          summary: eventAccountId
            ? "A refund failed: the buyer did not get the money, which is back in the creator's Stripe balance. The sale is already recorded as refunded and the access may be closed. If it is a SkillsetMind sale, return the money another way or reopen the access."
            : "A refund SkillsetMind made to a creator failed: they did not get the money. Return it another way.",
          context: {
            refundId: refund.id,
            orderId: refund.metadata?.orderId ?? null,
            paymentIntentId: typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id ?? null,
            connectedAccountId: eventAccountId,
            reason: refund.failure_reason ?? null,
          },
        });
        break;
      }
      case "charge.dispute.created":
        await handleDisputeCreated(admin, event.data.object);
        notifyOps({
          event: "stripe.webhook.dispute_created",
          throttleKey: event.data.object.id,
          severity: "warn",
          summary: eventAccountId
            ? "A buyer disputed a charge on a creator's Stripe account. The creator has to answer in their own Stripe dashboard before the deadline or the money is lost."
            : "A creator disputed a charge from SkillsetMind. Answer it in the SkillsetMind Stripe dashboard before the deadline or the money is lost.",
          context: { disputeId: event.data.object.id, connectedAccountId: eventAccountId, reason: event.data.object.reason },
        });
        break;
      case "charge.dispute.closed":
        await handleDisputeClosed(admin, event.data.object, eventAccountId);
        break;
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        // Delivery order is not guaranteed. An older active snapshot must not
        // resurrect a subscription that Stripe has already canceled.
        const subscriptionObject = await getStripeClient().subscriptions.retrieve(
          event.data.object.id,
          undefined,
          eventAccountId ? { stripeAccount: eventAccountId } : undefined,
        );
        const handledAsCourse = await handleCourseSubscriptionLifecycle(
          admin,
          subscriptionObject,
          eventAccountId,
        );
        // Plan subscriptions are sold only on the platform account. On a
        // connected account anything that is not a course subscription is the
        // teacher's own, and never touches a plan or a trial.
        if (!handledAsCourse && !eventAccountId) {
          await syncSubscriptionFromStripe(admin, subscriptionObject);
        }
        break;
      }
      case "customer.subscription.trial_will_end": {
        // Plan subscriptions live on the platform (no event.account). Course
        // subscriptions on connected accounts never carry a trial.
        if (!eventAccountId) {
          await handlePlanTrialWillEnd(
            admin,
            await getStripeClient().subscriptions.retrieve(event.data.object.id),
          );
        }
        break;
      }
      case "invoice.created":
        // Student subscriptions live on connected accounts; plan invoices on
        // the platform (no event.account) keep their price as it is.
        if (eventAccountId) {
          await handleCourseSubscriptionInvoiceCreated(admin, event.data.object, eventAccountId);
        }
        break;
      case "invoice.payment_failed":
        await handleInvoicePaymentFailed(
          admin,
          event.data.object,
          eventAccountId,
        );
        break;
      case "invoice.paid":
        await handleCourseSubscriptionInvoicePaid(
          admin,
          event.data.object,
          eventAccountId,
        );
        // Plan invoices live on the platform; a connected account is the teacher's money.
        if (!eventAccountId) await refundChargeOfCancelledPlan(admin, event.data.object);
        break;
      case "account.updated":
        await handleConnectedAccountUpdated(admin, event.data.object);
        break;
      case "account.application.deauthorized":
        await handleConnectedAccountDeauthorized(admin, eventAccountId);
        break;
    }

    // Promote the marker to "done" ONLY after every handler ran without throwing.
    await markStripeEventDone(admin, event.id);
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Stripe webhook handling failed", error);
    // Leaves a queryable trace before returning 500. Stripe redelivers for
    // ~3 days; after that the event exists only here.
    const attempts = await markStripeEventFailed(admin, event.id, error);
    // Now, not at the next hourly check: a buyer may have paid and be waiting.
    // A first failure is often two events out of order, which the next delivery
    // settles; the second one is a real problem.
    notifyOps({
      event: "stripe.webhook.failed",
      severity: attempts > 1 ? "critical" : "warn",
      summary: "A Stripe event could not be processed. Stripe tries again by itself; if it keeps failing, someone may have paid without getting access.",
      context: { eventType: event.type, eventId: event.id, attempts },
      throttleKey: `stripe.webhook.failed:${event.type}:${attempts > 1}`,
    });
    return NextResponse.json({ error: "Webhook handling failed." }, { status: 500 });
  }
}
