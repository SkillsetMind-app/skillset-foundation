import { getDictionary, translate } from "@/lib/i18n/dictionaries";
import { getServerLocale } from "@/lib/i18n/server";
import { NextResponse } from "next/server";
import type Stripe from "stripe";

import type { CourseCoupon } from "@/domain/course-commerce";
import { normalizeCouponCode } from "@/domain/course-commerce";
import { redeemCourseCoupon } from "@/domain/coupon-redemption";
import { buildInstallmentPlan } from "@/domain/installments";
import { isCoursePubliclySellable } from "@/domain/teacher-course";
import { isPublicFeatureEnabled } from "@/lib/feature-flags";
import { courseSubscriptionDisclosure } from "@/lib/payments/course-subscription-disclosure";
import { toStripeAmount } from "@/lib/payments/currencies";
import { requiresWithdrawalConsent, WITHDRAWAL_CONSENT_ACCEPTED } from "@/lib/payments/withdrawal-consent";
import {
  canonicalPlatformFeeBpsForPlan,
  platformFeeForSale,
  platformFixedFeeMinor,
  subscriptionFeePercent,
} from "@/lib/payments/rules";
import {
  PaymentError,
  paymentErrorResponse,
} from "@/lib/payments/server/auth";
import { getAppUrl } from "@/lib/payments/server/app-url";
import {
  getStripeAccountCountry,
  getStripeClient,
} from "@/lib/payments/server/stripe";
import {
  courseSubscriptionInterval,
  getCourseRow,
  getUserRow,
  getOrCreateAccountPercentOffCoupon,
  getOrCreateCourseSubscriptionPrice,
  loadCourseProductOffers,
  normalizeCoursePrice,
} from "@/lib/payments/server/stripe-helpers";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

const COURSE_SUBSCRIPTION_CHECKOUT_BLOCKING_STATUSES = [
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
  "paused",
];

export type CourseCheckoutBody = {
  courseId?: unknown;
  couponCode?: unknown;
  offerId?: unknown;
  offerCode?: unknown;
  priceId?: unknown;
  /** true: the immediate-access checkbox was ticked (EU, EEA and UK). */
  withdrawalConsent?: unknown;
};

export type CourseCheckoutOptions = {
  /** Where Stripe sends the buyer after paying. Default: the classroom. */
  successUrl?: string;
  /** Prefills the Stripe page. Default: the buyer's profile email. */
  customerEmail?: string;
  /**
   * Which checkout opened the session, recorded as metadata.checkout_origin
   * (and on the subscription) for the webhook. Default: none (signed-in).
   */
  checkoutOrigin?: "guest";
  /**
   * false: a live checkout already open for this buyer and course is never
   * handed back (409 instead). The guest route sets it for a browser that did
   * not open that checkout, so typing someone's e-mail never returns their
   * Stripe page. Default: handed back (signed-in buyer, double click).
   */
  reuseOpenCheckout?: boolean;
  /**
   * The buyer's country (hosting platform header). The EU, EEA and UK require
   * the immediate-access checkbox; with no known country, nothing is required.
   */
  buyerCountry?: string | null;
};

/** Gives back a lock this request took and never used. Best effort: it also runs out by itself. */
async function releaseCheckoutLock(admin: ReturnType<typeof getSupabaseAdminClient>, lockKey: string, orderId: string): Promise<void> {
  const { error } = await admin.from("checkout_locks").delete().eq("lock_key", lockKey).eq("order_id", orderId);
  if (error) console.error("[checkout/lock-release]", error.message);
}

// Opens a Stripe Checkout Session for a paid course. Shared by the signed-in
// route (/api/payments/checkout) and the guest route
// (/api/payments/guest-checkout): both resolve the buyer's user id first, and
// everything from here on (price, offer, coupon, fee, lock, order row,
// metadata) is the same for both.
//
// Two flows: a recurring `subscription` checkout for subscription courses, and
// the one-time `payment` flow guarded by the B3 checkout lock
// (claim_checkout_lock RPC) so a double-click never opens two charges. Free
// enrollment is a separate rpc (create_free_course_enrollment), called directly
// by the client — not this function.
//
// CHARGE MODEL: DIRECT CHARGES. Every session is created with
// `{ stripeAccount: <teacher's connected account> }`, so the charge is created
// ON the teacher's account: the teacher is the merchant of record, the money
// never lands in a platform balance, and Stripe deducts our cut automatically
// via `application_fee_amount`. The platform therefore holds no third-party
// funds and runs no payout release — see docs/ARCHITECTURE.md (Payments and webhooks).
export async function createCourseCheckoutSession(
  userId: string,
  body: CourseCheckoutBody,
  options: CourseCheckoutOptions = {},
): Promise<NextResponse> {
  let releasableCouponReservation: {
    admin: ReturnType<typeof getSupabaseAdminClient>;
    orderId: string;
  } | null = null;

  try {
    const locale = await getServerLocale();
    const admin = getSupabaseAdminClient();
    const courseId = String(body.courseId ?? "").trim();
    const couponCodeRaw = String(body.couponCode ?? "").trim();
    const offerId = String(body.offerId ?? "").trim();
    const offerCode = String(body.offerCode ?? "").trim().toUpperCase();
    const priceId = String(body.priceId ?? "").trim();

    if (!courseId || courseId.length > 160) {
      throw new PaymentError("A valid courseId is required.");
    }
    if (offerId.length > 160 || priceId.length > 160) {
      throw new PaymentError("The selected offer is invalid.");
    }
    if (offerCode.length > 24 || (offerCode && !/^[A-Z0-9-]+$/.test(offerCode))) {
      throw new PaymentError("The selected offer code is invalid.");
    }

    // EU, EEA and UK: access starts right away, so the purchase only goes ahead
    // with the express request for immediate access and the acknowledgment that the 14-day
    // withdrawal right ends there. The consent goes in the payment
    // metadata (the proof stays with the sale) and is confirmed in the purchase email.
    // ponytail: a purchase already open (up to 31 min) is returned as is. If it
    // was born without the consent (unknown country) and the same buyer comes back from a
    // country that requires it, its metadata does not get the consent. Rare; if it shows up,
    // refuse the reuse when the consent came and the open session does not have it.
    const withdrawalConsentGiven = body.withdrawalConsent === true;
    if (requiresWithdrawalConsent(options.buyerCountry) && !withdrawalConsentGiven) {
      throw new PaymentError(
        "Confirm that you want access now to continue.",
        400,
        "withdrawal_consent_required",
      );
    }
    const withdrawalConsentMetadata: Record<string, string> = withdrawalConsentGiven
      ? {
          withdrawalConsent: WITHDRAWAL_CONSENT_ACCEPTED,
          withdrawalConsentAt: new Date().toISOString(),
          ...(options.buyerCountry ? { withdrawalConsentCountry: options.buyerCountry } : {}),
        }
      : {};

    const limitPerHour = async (key: string, limit: number) => {
      const { error: rateError } = await admin.rpc("enforce_rate_limit", {
        p_key: key,
        p_limit: limit,
        p_window_ms: 60 * 60 * 1000,
      });
      if (rateError) {
        if (rateError.message?.includes("RATE_LIMIT")) {
          throw new PaymentError(
            "Too many attempts. Please wait before trying again.",
            429,
          );
        }
        throw new Error(rateError.message);
      }
    };
    // Guests get their own count: anyone can type a buyer's address, and must
    // not use up the attempts of the buyer who is signed in.
    await limitPerHour(options.checkoutOrigin === "guest" ? `checkout_guest_${userId}` : `checkout_${userId}`, 10);

    const course = await getCourseRow(courseId);
    if (!course) {
      throw new PaymentError("Course not found.", 404);
    }

    // Professional verification is the soft gate: creators can build while
    // pending, but only a directly published product can take payment.
    if (!isCoursePubliclySellable(course.status)) {
      throw new PaymentError(
        "This course is not available for purchase right now.",
      );
    }

    // A teacher buying their own course would pay themselves (minus fee) and
    // pollute their own enrollment/progress analytics.
    if (course.owner_id === userId) {
      throw new PaymentError("You can't purchase your own course.");
    }

    // A suspended creator, or one whose activation was refunded while the
    // platform requires it, stops selling now, not when they next edit the
    // course. The service role cannot read account controls, so a server-only
    // predicate answers.
    const { data: ownerCanSell, error: sellerError } = await admin.rpc("course_owner_can_sell", {
      p_owner_uid: course.owner_id,
    });
    if (sellerError) throw new Error(sellerError.message);
    if (ownerCanSell !== true) {
      throw new PaymentError(
        "This course is not available for purchase right now.",
      );
    }

    // Dual-read: optional offer/price packages, else legacy course columns.
    const offers = await loadCourseProductOffers(courseId);
    const priced = normalizeCoursePrice(course, offers, {
      ...(offerId ? { offerId } : {}),
      ...(offerCode ? { publicCode: offerCode } : {}),
      ...(priceId ? { priceId } : {}),
    });
    let amountMinor = priced.amountMinor;
    const currency = priced.currency;
    let appliedCouponId: string | null = null;
    let appliedCouponCode: string | null = null;
    let discountMinor = 0;
    let appliedCouponPercentOff = 0;

    const subscriptionInterval = courseSubscriptionInterval(
      priced.paymentType ?? course.payment_type,
    );

    // Hotmart-parity: redeem an active course coupon at checkout.
    if (couponCodeRaw) {
      const code = normalizeCouponCode(couponCodeRaw);
      const { data: couponRow, error: couponError } = await admin
        .from("course_coupons")
        .select("*")
        .eq("course_id", courseId)
        .eq("code", code)
        .maybeSingle();
      if (couponError) {
        throw new Error(couponError.message);
      }
      const coupon: CourseCoupon | null = couponRow
        ? {
            id: couponRow.id,
            courseId: couponRow.course_id,
            ownerId: couponRow.owner_id,
            code: couponRow.code,
            percentOff: couponRow.percent_off,
            maxRedemptions: couponRow.max_redemptions,
            redeemedCount: couponRow.redeemed_count,
            expiresAt: couponRow.expires_at ?? undefined,
            active: couponRow.active,
            createdAt: couponRow.created_at,
            updatedAt: couponRow.updated_at,
          }
        : null;
      const redemption = redeemCourseCoupon({
        amountMinor,
        coupon,
      });
      if (!redemption.ok) {
        throw new PaymentError(redemption.reason);
      }
      // One-time: the discount IS the charge amount.
      // Subscription: the recurring Price is minted from the LIST amount and
      // the discount rides on the session as a Stripe coupon. Discounting
      // amountMinor here too would bake the cut into the Price *and* stack the
      // coupon on the first invoice — a double discount, forever.
      if (!subscriptionInterval) {
        amountMinor = redemption.amountMinorAfter;
      }
      appliedCouponId = coupon?.id ?? null;
      appliedCouponCode = redemption.code;
      discountMinor = redemption.discountMinor;
      appliedCouponPercentOff = coupon?.percentOff ?? 0;
    }

    const enrollmentId = `${userId}__${courseId}`;
    const { data: existingEnrollment, error: enrollmentError } = await admin
      .from("enrollments")
      .select("status")
      .eq("id", enrollmentId)
      .maybeSingle();
    if (enrollmentError) {
      throw new Error(enrollmentError.message);
    }
    if (
      existingEnrollment &&
      ["active", "completed"].includes(String(existingEnrollment.status))
    ) {
      throw new PaymentError(
        "This course is already attached to your learning workspace.",
        409,
      );
    }

    if (subscriptionInterval) {
      const { data: existingSubscription, error: subscriptionError } = await admin
        .from("course_subscriptions")
        .select("id,status")
        .eq("user_id", userId)
        .eq("course_id", courseId)
        .in("status", COURSE_SUBSCRIPTION_CHECKOUT_BLOCKING_STATUSES)
        .limit(1)
        .maybeSingle();
      if (subscriptionError) throw new Error(subscriptionError.message);
      if (existingSubscription) {
        throw new PaymentError(
          "You already have a subscription for this course.",
          409,
        );
      }
    }

    const buyer = await getUserRow(userId);
    const userEmail = options.customerEmail ?? buyer?.email ?? undefined;
    const appUrl = getAppUrl();
    const stripe = getStripeClient();
    // Coming back from Stripe must not swap the offer for the course's default one.
    const cancelParams = new URLSearchParams({ checkout: "cancelled" });
    if (priced.offerId) cancelParams.set("offerId", priced.offerId);
    if (priced.priceId) cancelParams.set("priceId", priced.priceId);
    const cancelUrl = `${appUrl}/courses/${encodeURIComponent(courseId)}/checkout?${cancelParams}`;

    const owner = await getUserRow(course.owner_id);
    const platformFeeBps = canonicalPlatformFeeBpsForPlan(owner?.current_plan_id);
    // The fixed part of the fee (~US$0.30), in the stored unit of this currency.
    // Zero on a 0% plan (Pro): SkillsetMind takes nothing from that sale.
    const platformFeeFixedMinor = platformFixedFeeMinor(currency, owner?.current_plan_id);
    // Course fields are caches; only the owner's protected Connect profile
    // can authorize the account that receives a new payment.
    const connectedAccountId = owner?.stripe_connected_account_id ?? null;

    if (!connectedAccountId) {
      throw new PaymentError(
        "This teacher has not connected Stripe payouts yet.",
      );
    }

    if (
      !owner?.stripe_connect_charges_enabled ||
      !owner.stripe_connect_payouts_enabled
    ) {
      throw new PaymentError(
        "This teacher must finish Stripe onboarding before paid checkout opens.",
      );
    }

    // --- Course subscription checkout (recurring) --------------------------
    if (subscriptionInterval) {
      const checkoutSessionExpiresInSec = 31 * 60;
      const lockTtlMs = (checkoutSessionExpiresInSec + 4 * 60) * 1000;
      const checkoutAttemptId = crypto.randomUUID();
      const lockKey = `${userId}__${courseId}`;
      const { data: lockRows, error: lockError } = await admin.rpc(
        "claim_checkout_lock",
        {
          p_user_id: userId,
          p_course_id: courseId,
          p_order_id: checkoutAttemptId,
          p_now: new Date().toISOString(),
          p_session_ttl_ms: lockTtlMs,
          p_claim_grace_ms: lockTtlMs,
        },
      );
      if (lockError) throw new Error(lockError.message);

      const lock = lockRows?.[0];
      if (lock?.action === "reuse" && lock.checkout_url) {
        if (options.reuseOpenCheckout === false) {
          throw new PaymentError("A subscription checkout for this course is already open.", 409);
        }
        // Same guard as the one-time path below. The lock is per buyer+course,
        // so without this a request for a DIFFERENT offer is handed the first
        // offer's URL and the buyer checks out expecting the offer they picked.
        // A subscription has no order row yet, so the open session's own
        // metadata is where its offer identity lives.
        const { data: existingLock, error: existingLockError } = await admin
          .from("checkout_locks")
          .select("checkout_session_id")
          .eq("lock_key", lockKey)
          .maybeSingle();
        if (existingLockError) throw new Error(existingLockError.message);

        const openSession = existingLock?.checkout_session_id
          ? await stripe.checkout.sessions.retrieve(
              existingLock.checkout_session_id,
              undefined,
              { stripeAccount: connectedAccountId },
            )
          : null;
        const openMetadata = openSession?.metadata ?? null;
        if (
          !openMetadata
          || (openMetadata.offerId ?? null) !== (priced.offerId ?? null)
          || (openMetadata.priceId ?? null) !== (priced.priceId ?? null)
        ) {
          throw new PaymentError(
            "Another offer already has an active checkout. Close it or wait for it to expire before switching offers.",
            409,
          );
        }

        return NextResponse.json({ url: lock.checkout_url });
      }
      if (lock?.action === "wait") {
        throw new PaymentError(
          "A subscription checkout for this course is already starting. Please try again in a moment.",
          409,
        );
      }
      if (!lock || !["claim", "proceed"].includes(String(lock.action))) {
        throw new Error("Checkout lock returned an invalid action.");
      }

      // Hold the redemption before Stripe sees it. Same reservation table the
      // one-time path uses; there is no order row for a subscription, so the
      // attempt id is the order key. The webhook finalizes it on the first
      // paid invoice, and the catch below releases it if Stripe never gets there.
      if (appliedCouponId) {
        const { error: reservationError } = await admin.rpc(
          "reserve_course_coupon",
          {
            p_coupon_id: appliedCouponId,
            p_order_id: checkoutAttemptId,
            p_user_id: userId,
            p_expires_at: new Date(
              Date.now() + 7 * 24 * 60 * 60 * 1000,
            ).toISOString(),
          },
        );
        if (reservationError) {
          // Nothing opened yet: without this the buyer could not even try again
          // without the coupon until the lock ran out.
          await releaseCheckoutLock(admin, lockKey, checkoutAttemptId);
          const message = String(reservationError.message ?? "");
          if (message.includes("COUPON_LIMIT_REACHED")) {
            throw new PaymentError("This coupon has reached its redemption limit.");
          }
          if (message.includes("COUPON_EXPIRED")) {
            throw new PaymentError("This coupon has expired.");
          }
          throw new PaymentError("This coupon is no longer available.");
        }
        releasableCouponReservation = { admin, orderId: checkoutAttemptId };
      }

      const subscriptionDiscountCouponId =
        appliedCouponId && appliedCouponPercentOff > 0
          ? await getOrCreateAccountPercentOffCoupon(
              stripe,
              appliedCouponPercentOff,
              connectedAccountId,
            )
          : null;

      const couponMetadata: Record<string, string> = appliedCouponId
        ? {
            couponId: appliedCouponId,
            couponCode: appliedCouponCode ?? "",
            couponReservationId: checkoutAttemptId,
            discountMinor: String(discountMinor),
          }
        : {};

      let stripeCreateStarted = false;
      let subscriptionSession: Stripe.Checkout.Session | null = null;
      try {
        // Direct charges: the recurring Price must be owned by the teacher's
        // account. A `priced.stripePriceId` configured against the platform is
        // not addressable here, so the account-scoped helper is authoritative.
        const subscriptionPriceId = await getOrCreateCourseSubscriptionPrice(
          stripe,
          course,
          courseId,
          amountMinor,
          currency,
          subscriptionInterval,
          connectedAccountId,
        );
        // amountMinor is the list price here (a coupon rides on the session),
        // so the fixed fee is spread over what the Price actually charges.
        const subscriptionFeePercentValue = subscriptionFeePercent(
          toStripeAmount(amountMinor, currency),
          platformFeeBps,
          toStripeAmount(platformFeeFixedMinor, currency),
        );

        stripeCreateStarted = true;
        subscriptionSession = await stripe.checkout.sessions.create(
          {
            mode: "subscription",
            // Do not select an unvalidated currency option from a cached Price.
            currency,
            locale,
            // No platform Customer: under direct charges the Customer belongs to
            // the connected account, so Stripe creates/reuses it there from the
            // buyer's email. Passing our platform customer id would 404.
            customer_email: userEmail,
            client_reference_id: userId,
            line_items: [{ price: subscriptionPriceId, quantity: 1 }],
            // The renewal terms on Stripe's own page, above the
            // button that collects the card: the same sentence as the purchase card
            // (automatic renewal notice, US ROSCA).
            custom_text: {
              submit: {
                message: courseSubscriptionDisclosure({
                  t: (key) => translate(getDictionary(locale), key),
                  locale,
                  amountMinor,
                  currency,
                  interval: subscriptionInterval,
                }),
              },
            },
            // duration: "once" — first invoice only. See the helper.
            ...(subscriptionDiscountCouponId
              ? { discounts: [{ coupon: subscriptionDiscountCouponId }] }
              : {}),
            // Carry the full fulfilment context on the SUBSCRIPTION so every
            // future invoice.paid / lifecycle event resolves course, buyer,
            // teacher, connected account and fee without a DB lookup.
            subscription_data: {
              // Our cut of the FIRST invoice: percent + fixed fee as a share
              // of the price (Stripe takes only a percent on subscriptions).
              // Each renewal is then set to the exact amount by the webhook on
              // invoice.created. Omitted if it ever came to 0: Stripe rejects a
              // zero fee in some calls, and no field means no fee.
              ...(subscriptionFeePercentValue > 0
                ? { application_fee_percent: subscriptionFeePercentValue }
                : {}),
              metadata: {
                purpose: "course_subscription",
                courseId,
                courseSlug: courseId,
                userId,
                teacherId: course.owner_id,
                connectedAccountId,
                platformFeeBps: String(platformFeeBps),
                platformFeeFixedMinor: String(platformFeeFixedMinor),
                currency: currency.toUpperCase(),
                // The purchase email is sent from invoice.paid, which never
                // sees this session's locale.
                locale,
                ...(priced.offerId ? { offerId: priced.offerId } : {}),
                ...(priced.priceId ? { priceId: priced.priceId } : {}),
                // The webhook only ever sees the subscription, so the
                // reservation id has to live here to be finalizable.
                ...couponMetadata,
                ...withdrawalConsentMetadata,
                ...(options.checkoutOrigin ? { checkout_origin: options.checkoutOrigin } : {}),
              },
            },
            metadata: {
              purpose: "course_subscription",
              courseId,
              courseSlug: courseId,
              userId,
              teacherId: course.owner_id,
              connectedAccountId,
              platformFeeBps: String(platformFeeBps),
              platformFeeFixedMinor: String(platformFeeFixedMinor),
              ...(priced.offerId ? { offerId: priced.offerId } : {}),
              ...(priced.priceId ? { priceId: priced.priceId } : {}),
              ...couponMetadata,
              ...withdrawalConsentMetadata,
              ...(options.checkoutOrigin ? { checkout_origin: options.checkoutOrigin } : {}),
            },
            expires_at: Math.floor(Date.now() / 1000) + checkoutSessionExpiresInSec,
            success_url: options.successUrl
              ?? `${appUrl}/learn/courses/${encodeURIComponent(courseId)}?checkout=success`,
            cancel_url: cancelUrl,
          },
          {
            idempotencyKey: `course_sub_checkout_${checkoutAttemptId}`,
            stripeAccount: connectedAccountId,
          },
        );

        if (!subscriptionSession.url) {
          throw new Error("Stripe did not return a Checkout URL.");
        }

        const { data: publishedLock, error: publishLockError } = await admin
          .from("checkout_locks")
          .update({
            checkout_url: subscriptionSession.url,
            order_id: checkoutAttemptId,
            checkout_session_id: subscriptionSession.id,
            updated_at: new Date().toISOString(),
          })
          .eq("lock_key", lockKey)
          .eq("order_id", checkoutAttemptId)
          .select("lock_key")
          .maybeSingle();
        if (publishLockError) throw new Error(publishLockError.message);
        if (!publishedLock) {
          throw new Error("Checkout lock disappeared before the session was published.");
        }

        return NextResponse.json({ url: subscriptionSession.url });
      } catch (error) {
        let lockCanBeReleased = !stripeCreateStarted;
        if (subscriptionSession?.id) {
          try {
            // Session lives on the connected account — expiring it without the
            // account header 404s and would strand the lock.
            await stripe.checkout.sessions.expire(
              subscriptionSession.id,
              {},
              { stripeAccount: connectedAccountId },
            );
            lockCanBeReleased = true;
          } catch (expireError) {
            lockCanBeReleased = false;
            console.error("[checkout/subscription-expire]", expireError);
          }
        }
        if (lockCanBeReleased) {
          const { error: releaseLockError } = await admin
            .from("checkout_locks")
            .delete()
            .eq("lock_key", lockKey)
            .eq("order_id", checkoutAttemptId);
          if (releaseLockError) {
            console.error("[checkout/subscription-lock-release]", releaseLockError.message);
          }
        } else {
          // Same reason the lock stays: the session may still be payable, so
          // the redemption stays held. Null here means "skip the release".
          releasableCouponReservation = null;
        }
        throw error;
      }
    }

    // --- One-time checkout with the B3 in-flight lock ----------------------
    // The lock (claim_checkout_lock RPC) is claimed AFTER all validation so a
    // rejected request never holds it. The session below expires in 31 min; the
    // lock's session TTL sits a few minutes past it so a takeover never races a
    // still-payable session.
    const checkoutSessionExpiresInSec = 31 * 60;
    const nowIso = new Date().toISOString();
    const orderId = crypto.randomUUID();
    const lockKey = `${userId}__${courseId}`;

    const claimLock = async () => {
      const { data: lockRows, error: lockError } = await admin.rpc(
        "claim_checkout_lock",
        {
          p_user_id: userId,
          p_course_id: courseId,
          p_order_id: orderId,
          p_now: nowIso,
          p_session_ttl_ms: (checkoutSessionExpiresInSec + 4 * 60) * 1000, // 35 min
          p_claim_grace_ms: 2 * 60 * 1000,
        },
      );
      if (lockError) {
        throw new Error(lockError.message);
      }
      return lockRows?.[0];
    };
    let lock = await claimLock();

    if (lock?.action === "reuse" && lock.checkout_url) {
      // A sibling request already has a live session — hand back the SAME url.
      const { data: existingLock, error: existingLockError } = await admin
        .from("checkout_locks")
        .select("order_id")
        .eq("lock_key", lockKey)
        .maybeSingle();
      if (existingLockError) throw new Error(existingLockError.message);

      const { data: existingOrder, error: existingOrderError } = existingLock?.order_id
        ? await admin
            .from("orders")
            .select("offer_id,price_id,coupon_code,amount_minor,checkout_session_id,teacher_stripe_connected_account_id")
            .eq("id", existingLock.order_id)
            .maybeSingle()
        : { data: null, error: null };
      if (existingOrderError) throw new Error(existingOrderError.message);
      const sameSale = existingOrder
        && (existingOrder.offer_id ?? null) === (priced.offerId ?? null)
        && (existingOrder.price_id ?? null) === (priced.priceId ?? null)
        // Without these two, a coupon typed after going back from Stripe was
        // dropped in silence and the full-price page came back.
        && (existingOrder.coupon_code ?? null) === (appliedCouponCode ?? null)
        && existingOrder.amount_minor === amountMinor
        // An older checkout retains the merchant it was created for, even after
        // the owner reconnects or a previously corrupted course cache is fixed.
        && existingOrder.teacher_stripe_connected_account_id === connectedAccountId;
      if (sameSale && options.reuseOpenCheckout !== false) {
        return NextResponse.json({ url: lock.checkout_url });
      }

      // The buyer changed the offer or the coupon, or came back in another
      // browser (the address of the open page is never handed over there).
      // They used to wait up to 35 minutes; now the old page is closed first and
      // a new one opens. Stripe refuses to expire a session that was paid or is
      // being paid, so there are never two payable pages for the same purchase.
      const stillOpen = new PaymentError("A checkout for this course is already open.", 409);
      const openSessionId = existingOrder?.checkout_session_id;
      const openAccount = existingOrder?.teacher_stripe_connected_account_id;
      if (!existingLock?.order_id || !openSessionId || !openAccount) throw stillOpen;
      // From another browser, whoever types the address could keep closing the
      // buyer's page: twice an hour is enough for someone who changed phones.
      if (options.reuseOpenCheckout === false) await limitPerHour(`checkout_replace_${userId}`, 2);
      try {
        await stripe.checkout.sessions.expire(openSessionId, {}, { stripeAccount: openAccount });
      } catch (expireError) {
        // Already expired, with its webhook still on the way: as good as closed.
        const session = await stripe.checkout.sessions
          .retrieve(openSessionId, undefined, { stripeAccount: openAccount })
          .catch(() => null);
        if (session?.status !== "expired") {
          console.error("[checkout/replace-open]", expireError instanceof Error ? expireError.name : "unknown");
          throw stillOpen;
        }
      }
      // The same function the webhook of the expired session calls: coupon,
      // lock and order close together, now. Waiting for the webhook would leave
      // a single-use coupon held by the page just closed, and refuse it here.
      const { data: closed, error: closeError } = await admin.rpc("close_unpaid_course_order", {
        p_order_id: existingLock.order_id,
        p_session_id: openSessionId,
        p_status: "cancelled",
        p_connected_account_id: openAccount,
      });
      if (closeError) throw new Error(closeError.message);
      if (closed !== "closed") throw stillOpen;
      lock = await claimLock();
      if (lock?.action === "reuse") throw stillOpen;
    }
    if (lock?.action === "wait") {
      throw new PaymentError(
        "A checkout for this course is already starting. Please try again in a moment.",
        409,
      );
    }
    if (!lock || !["claim", "proceed"].includes(String(lock.action))) {
      throw new Error("Checkout lock returned an invalid action.");
    }

    if (appliedCouponId) {
      const { error: reservationError } = await admin.rpc(
        "reserve_course_coupon",
        {
          p_coupon_id: appliedCouponId,
          p_order_id: orderId,
          p_user_id: userId,
          p_expires_at: new Date(
            Date.now() + 7 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        },
      );
      if (reservationError) {
        await releaseCheckoutLock(admin, lockKey, orderId);
        const message = String(reservationError.message ?? "");
        if (message.includes("COUPON_LIMIT_REACHED")) {
          throw new PaymentError("This coupon has reached its redemption limit.");
        }
        if (message.includes("COUPON_EXPIRED")) {
          throw new PaymentError("This coupon has expired.");
        }
        throw new PaymentError("This coupon is no longer available.");
      }
      releasableCouponReservation = { admin, orderId };
    }

    const { error: orderError } = await admin.from("orders").insert({
      id: orderId,
      user_id: userId,
      teacher_id: course.owner_id,
      teacher_stripe_connected_account_id: connectedAccountId,
      course_id: courseId,
      course_slug: courseId,
      course_title: course.title,
      amount_minor: amountMinor,
      currency: currency.toUpperCase(),
      platform_fee_bps: platformFeeBps,
      platform_fee_fixed_minor: platformFeeFixedMinor,
      offer_id: priced.offerId ?? null,
      price_id: priced.priceId ?? null,
      coupon_code: appliedCouponCode,
      discount_minor: discountMinor,
      payout_model: "direct_charge",
      status: "pending",
      provider: "stripe",
      checkout_session_id: null,
      payment_intent_id: null,
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (orderError) {
      throw new Error(orderError.message);
    }

    // Same flag the builder uses to show the toggle. With it off the creator
    // can no longer see the setting, so checkout must not act on it either.
    // The saved value is left alone: turning the flag back on restores it.
    const installmentsEnabled = Boolean(course.installments_enabled)
      && isPublicFeatureEnabled("payments.cardInstallments");
    // The teacher's account, not ours: direct charges make THEM the merchant of
    // record, so Stripe judges installment eligibility against their country.
    const stripeAccountCountry = installmentsEnabled
      && currency.toUpperCase() === "MXN"
      ? await getStripeAccountCountry(stripe, connectedAccountId)
      : null;
    const installmentPlan = buildInstallmentPlan({
      amountMinor,
      installmentsEnabled,
      installmentsMax: course.installments_max,
      currency,
      stripeAccountCountry,
    });
    // Stripe card installments require a Mexico platform account and MXN. Card
    // issuer and amount eligibility remain Stripe's responsibility at Checkout.
    const enableStripeCardInstallments =
      installmentPlan.enabled && installmentPlan.stripeCardInstallmentsEligible;

    // Everything below this line is in STRIPE's smallest unit, which is not
    // 1/100 for every currency (¥1,000 is 1000, not 100000). Our stored
    // amountMinor is always value x 100, so it converts once here and the fee
    // math runs on the converted value — otherwise the cap below could compute
    // a fee equal to the charge after rounding.
    const stripeUnitAmount = toStripeAmount(amountMinor, currency);

    // Platform cut on this charge: the plan percent (floored, so rounding never
    // favours us over the teacher) plus the fixed fee, capped below the charge
    // so Stripe can never reject the session for a fee as large as the sale.
    const applicationFeeMinor = platformFeeForSale(
      stripeUnitAmount,
      platformFeeBps,
      toStripeAmount(platformFeeFixedMinor, currency),
    );

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: "payment",
      customer_email: userEmail,
      client_reference_id: userId,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency,
            unit_amount: stripeUnitAmount,
            product_data: {
              name: course.title,
              description: course.summary?.slice(0, 900),
              images: course.cover_image_url ? [course.cover_image_url] : undefined,
              metadata: { courseId, ownerId: course.owner_id },
            },
          },
        },
      ],
      metadata: {
        orderId,
        courseId,
        courseSlug: courseId,
        userId,
        ...(priced.offerId ? { offerId: priced.offerId } : {}),
        ...(priced.priceId ? { priceId: priced.priceId } : {}),
        ...(installmentPlan.enabled
          ? {
              installmentsEnabled: "1",
              installmentsMax: String(installmentPlan.maxCount),
            }
          : {}),
        ...(appliedCouponCode
          ? {
              couponCode: appliedCouponCode,
              discountMinor: String(discountMinor),
            }
          : {}),
        teacherId: course.owner_id,
        connectedAccountId,
        platformFeeBps: String(platformFeeBps),
        platformFeeFixedMinor: String(platformFeeFixedMinor),
        ...withdrawalConsentMetadata,
        ...(options.checkoutOrigin ? { checkout_origin: options.checkoutOrigin } : {}),
      },
      payment_intent_data: {
        // Our cut, deducted by Stripe from a charge that settles directly in the
        // teacher's balance. Computed on the amount actually charged (post
        // coupon), so a discount reduces our fee proportionally rather than
        // eating the teacher's share. A zero fee (a sale too small to carry
        // one) is omitted rather than sent: Stripe rejects 0 here.
        ...(applicationFeeMinor > 0
          ? { application_fee_amount: applicationFeeMinor }
          : {}),
        metadata: {
          orderId,
          courseId,
          courseSlug: courseId,
          userId,
          teacherId: course.owner_id,
          platformFeeBps: String(platformFeeBps),
          ...(priced.offerId ? { offerId: priced.offerId } : {}),
          ...(priced.priceId ? { priceId: priced.priceId } : {}),
          ...(appliedCouponCode ? { couponCode: appliedCouponCode } : {}),
          ...(installmentPlan.enabled
            ? { installmentsMax: String(installmentPlan.maxCount) }
            : {}),
          ...withdrawalConsentMetadata,
        },
        ...(enableStripeCardInstallments
          ? {
              payment_method_options: {
                card: {
                  installments: { enabled: true },
                },
              },
            }
          : {}),
      },
      expires_at: Math.floor(Date.now() / 1000) + checkoutSessionExpiresInSec,
      success_url: options.successUrl
        ?? `${appUrl}/learn/courses/${encodeURIComponent(courseId)}?checkout=success`,
      cancel_url: cancelUrl,
    };

    // Same rollback contract as the subscription branch above: a failure after
    // the lock is claimed must not strand it. Without this the buyer is locked
    // out of their own retry until the claim grace expires.
    let stripeCreateStarted = false;
    let session: Stripe.Checkout.Session | null = null;
    try {
      stripeCreateStarted = true;
      session = await stripe.checkout.sessions.create({ ...sessionParams, locale }, {
        idempotencyKey: `checkout_${orderId}`,
        stripeAccount: connectedAccountId,
      });

      // A zero-row update here is a silent success in PostgREST: the buyer would
      // get a payable session whose order never learned its session id, and
      // fulfillment later finds nothing to settle. Nothing has been charged yet
      // at this point, so failing closed is free — the catch below expires the
      // session and frees the lock.
      const { data: updatedOrder, error: orderSessionError } = await admin
        .from("orders")
        .update({ checkout_session_id: session.id, updated_at: new Date().toISOString() })
        .eq("id", orderId)
        .select("id")
        .maybeSingle();
      if (orderSessionError) {
        throw new Error(orderSessionError.message);
      }
      if (!updatedOrder) {
        throw new Error("Order disappeared before the checkout session was attached.");
      }

      if (!session.url) {
        throw new Error("Stripe did not return a Checkout URL.");
      }

      // Publish the live session on the lock so a concurrent sibling reuses THIS
      // url instead of opening a second charge. [B3]
      const { data: publishedLock, error: publishLockError } = await admin
        .from("checkout_locks")
        .update({
          checkout_url: session.url,
          order_id: orderId,
          checkout_session_id: session.id,
          updated_at: new Date().toISOString(),
        })
        .eq("lock_key", lockKey)
        // The claim can be taken over after its grace period while Stripe is
        // still answering this request. Never let the late request overwrite
        // the newer owner's live session.
        .eq("order_id", orderId)
        .select("lock_key")
        .maybeSingle();
      if (publishLockError) {
        throw new Error(publishLockError.message);
      }
      if (!publishedLock) {
        throw new Error("Checkout lock disappeared before the session was published.");
      }

      return NextResponse.json({ url: session.url });
    } catch (error) {
      let lockCanBeReleased = !stripeCreateStarted;
      if (session?.id) {
        try {
          // Session lives on the connected account — expiring it without the
          // account header 404s and would strand the lock.
          await stripe.checkout.sessions.expire(
            session.id,
            {},
            { stripeAccount: connectedAccountId },
          );
          lockCanBeReleased = true;
        } catch (expireError) {
          lockCanBeReleased = false;
          console.error("[checkout/one-time-expire]", expireError);
        }
      }
      if (lockCanBeReleased) {
        const { error: releaseLockError } = await admin
          .from("checkout_locks")
          .delete()
          .eq("lock_key", lockKey)
          .eq("order_id", orderId);
        if (releaseLockError) {
          console.error("[checkout/one-time-lock-release]", releaseLockError.message);
        }
      } else {
        // The session may still be payable, so the coupon redemption stays
        // held. Null here means "skip the release in the outer catch".
        releasableCouponReservation = null;
      }
      throw error;
    }
  } catch (error) {
    if (releasableCouponReservation) {
      const { error: releaseError } = await releasableCouponReservation.admin
        .rpc("release_course_coupon_reservation", {
          p_order_id: releasableCouponReservation.orderId,
        });
      if (releaseError) {
        console.error("[checkout/coupon-release]", releaseError.message);
      }
    }
    return paymentErrorResponse(error);
  }
}
