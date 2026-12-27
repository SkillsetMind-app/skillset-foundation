import { describe, expect, it } from "vitest";

import { plans } from "@/data/plans";
import { supportedStripeCurrencies } from "@/lib/payments/currencies";
import {
  canonicalPlatformFeeBpsForPlan,
  platformFeeForSale,
  platformFixedFeeMinor,
  subscriptionFeePercent,
  isRefundableEnrollmentSource,
  ledgerRefundStatus,
  nextLedgerStatusOnDispute,
  shouldCancelCourseSubscriptionForRefund,
  shouldMarkEnrollmentRefundedAfterChargeRefund,
  shouldReactivateEnrollment,
  stripeFeeMinorFromBalanceTransaction,
  stripeProcessingFeeMinor,
} from "@/lib/payments/rules";

describe("commission ladder alignment", () => {
  it("charges exactly the commission each plan displays (plans.ts vs rules.ts)", () => {
    for (const plan of plans) {
      // 4.9 * 100 is 490.00000000000006 in floating point.
      expect(canonicalPlatformFeeBpsForPlan(plan.id)).toBe(
        Math.round(plan.commissionPercent * 100),
      );
    }
  });

  it("falls back to the Free rate for unknown plans", () => {
    expect(canonicalPlatformFeeBpsForPlan("unknown")).toBe(1000);
    expect(canonicalPlatformFeeBpsForPlan(null)).toBe(1000);
    expect(canonicalPlatformFeeBpsForPlan(undefined)).toBe(1000);
  });
});

describe("fixed per-sale fee (~US$0.30)", () => {
  it("has a local amount for every currency we sell in", () => {
    expect(platformFixedFeeMinor("USD")).toBe(30);
    expect(platformFixedFeeMinor("usd")).toBe(30);
    for (const currency of supportedStripeCurrencies) {
      expect(platformFixedFeeMinor(currency), currency).toBeGreaterThan(0);
    }
    // Unknown currency: the USD amount, never 0.
    expect(platformFixedFeeMinor("XXX")).toBe(30);
  });

  it("is zero on the 0% plans (Pro, Enterprise) and charged on every other plan", () => {
    expect(platformFixedFeeMinor("USD", "pro")).toBe(0);
    expect(platformFixedFeeMinor("BRL", "pro")).toBe(0);
    expect(platformFixedFeeMinor("USD", "plus")).toBe(0);
    for (const planId of ["free", "basic", "starter", null, undefined, "unknown"]) {
      expect(platformFixedFeeMinor("USD", planId), String(planId)).toBe(30);
    }
  });

  it("adds the fixed part to the floored percent and stays below the sale", () => {
    expect(platformFeeForSale(10_000, 490, 30)).toBe(490 + 30);
    expect(platformFeeForSale(999, 290, 30)).toBe(28 + 30);
    // A sale smaller than the fee: one unit below the charge, so Stripe accepts it.
    expect(platformFeeForSale(20, 1000, 30)).toBe(19);
    expect(platformFeeForSale(1, 1000, 30)).toBe(0);
    expect(platformFeeForSale(0, 1000, 30)).toBe(0);
  });

  it("spreads the fixed part over a subscription price as Stripe's two-decimal percent", () => {
    // $20/month on Starter: 4.9% + $0.30/$20 (1.5%) = 6.4%.
    expect(subscriptionFeePercent(2_000, 490, 30)).toBe(6.4);
    // $7/month on Pro: 2.9% + 4.2857...% -> floored to 7.18.
    expect(subscriptionFeePercent(700, 290, 30)).toBe(7.18);
    expect(subscriptionFeePercent(0, 290, 30)).toBe(0);
  });
});

describe("earnings ledger under direct charges", () => {
  // The platform never holds the money: Stripe debits refunds and lost disputes
  // straight from the teacher's own balance. These helpers only RECORD outcomes.
  it("records a refund without any hold/release state", () => {
    expect(ledgerRefundStatus(true)).toBe("refunded");
    expect(ledgerRefundStatus(false)).toBe("partially_refunded");
  });

  it("freezes settled earnings when a dispute opens", () => {
    expect(
      nextLedgerStatusOnDispute({ event: "created", currentStatus: "settled" }),
    ).toBe("disputed");
  });

  it("restores earnings when the teacher wins, marks refunded when they lose", () => {
    expect(
      nextLedgerStatusOnDispute({ event: "won", currentStatus: "disputed" }),
    ).toBe("settled");
    expect(
      nextLedgerStatusOnDispute({ event: "lost", currentStatus: "disputed" }),
    ).toBe("refunded");
  });

  it("no-ops on terminal or unrelated states", () => {
    expect(
      nextLedgerStatusOnDispute({ event: "created", currentStatus: "refunded" }),
    ).toBeNull();
    expect(
      nextLedgerStatusOnDispute({ event: "won", currentStatus: "settled" }),
    ).toBeNull();
  });
});

describe("shouldReactivateEnrollment", () => {
  it("reactivates a refunded enrollment on repurchase (the charged-but-no-access bug)", () => {
    expect(shouldReactivateEnrollment("refunded")).toBe(true);
    expect(shouldReactivateEnrollment("revoked")).toBe(true);
    expect(shouldReactivateEnrollment("expired")).toBe(true);
  });

  it("never resets an already active/completed enrollment (webhook redelivery)", () => {
    expect(shouldReactivateEnrollment("active")).toBe(false);
    expect(shouldReactivateEnrollment("completed")).toBe(false);
  });
});



describe("subscription refund policy", () => {
  it("allows both one-time and subscription enrollments into the refund flow", () => {
    expect(isRefundableEnrollmentSource("payment")).toBe(true);
    expect(isRefundableEnrollmentSource("subscription")).toBe(true);
    expect(isRefundableEnrollmentSource("free")).toBe(false);
  });

  it("does not revoke the whole enrollment when one recurring invoice is refunded", () => {
    expect(
      shouldMarkEnrollmentRefundedAfterChargeRefund({
        isFullRefund: true,
        ledgerKind: "course_subscription",
      }),
    ).toBe(false);
    expect(
      shouldMarkEnrollmentRefundedAfterChargeRefund({
        isFullRefund: true,
        ledgerKind: "course_one_time",
      }),
    ).toBe(true);
  });

  it("cancels recurring billing only for a full subscription-invoice refund", () => {
    expect(
      shouldCancelCourseSubscriptionForRefund({
        isFullRefund: true,
        ledgerKind: "course_subscription",
        subscriptionId: "sub_123",
      }),
    ).toBe(true);
    expect(
      shouldCancelCourseSubscriptionForRefund({
        isFullRefund: false,
        ledgerKind: "course_subscription",
        subscriptionId: "sub_123",
      }),
    ).toBe(false);
    expect(
      shouldCancelCourseSubscriptionForRefund({
        isFullRefund: true,
        ledgerKind: "course_one_time",
        subscriptionId: null,
      }),
    ).toBe(false);
  });
});

// Ported from the deleted src/domain/payment-split.test.tsx. That module encoded
// the revoked separate-charges model and its copy of this function had no
// production callers; THIS copy is the one the Stripe webhook imports, and it
// was untested. Same cases, now pointed at the live implementation.
describe("stripeProcessingFeeMinor", () => {
  it("charges the domestic rate on USD", () => {
    // 2.90% + 30c
    expect(stripeProcessingFeeMinor(10000, "USD")).toBe(320);
  });

  it("charges the international + conversion rate on everything else", () => {
    // 5.40% + 30c
    expect(stripeProcessingFeeMinor(10000, "EUR")).toBe(570);
  });

  it("is case-insensitive about the currency code", () => {
    expect(stripeProcessingFeeMinor(10000, "usd")).toBe(
      stripeProcessingFeeMinor(10000, "USD"),
    );
  });

  it("treats a missing currency as international, never as domestic", () => {
    // The order row can carry a null currency; guessing USD there would
    // under-reserve the fee on a foreign charge.
    expect(stripeProcessingFeeMinor(10000, null)).toBe(570);
    expect(stripeProcessingFeeMinor(10000)).toBe(570);
  });

  it("still applies the fixed fee to a zero-amount charge", () => {
    expect(stripeProcessingFeeMinor(0, "USD")).toBe(30);
  });
});

// The estimate above is a US-shaped guess and its result is RENDERED to the
// teacher as "you earned" (teacher-wallet-panel.tsx). When Stripe hands us the
// balance transaction we prefer the fee it actually took; these cases pin the
// two ways that preference could silently corrupt the number instead.
describe("stripeFeeMinorFromBalanceTransaction", () => {
  it("returns null when there is no balance transaction to read", () => {
    // Null = "use the estimate", not "the fee was zero".
    expect(stripeFeeMinorFromBalanceTransaction(null, "USD")).toBeNull();
    expect(stripeFeeMinorFromBalanceTransaction(undefined, "USD")).toBeNull();
  });

  it("returns the fee net of our own application fee", () => {
    // On a direct charge, balance_transaction.fee is EVERYTHING Stripe took —
    // its processing fee AND our commission. Our commission is computed
    // separately from platform_fee_bps, so counting it here would debit the
    // teacher twice in the record they read.
    expect(
      stripeFeeMinorFromBalanceTransaction(
        {
          currency: "USD",
          fee: 1320,
          fee_details: [
            { type: "stripe_fee", amount: 320 },
            { type: "application_fee", amount: 1000 },
          ],
        },
        "USD",
      ),
    ).toBe(320);
  });

  it("handles a charge with no application fee", () => {
    expect(
      stripeFeeMinorFromBalanceTransaction(
        { currency: "USD", fee: 320, fee_details: [] },
        "USD",
      ),
    ).toBe(320);
    expect(
      stripeFeeMinorFromBalanceTransaction({ currency: "USD", fee: 320 }, "USD"),
    ).toBe(320);
  });

  it("brings the fee back to the currency of the sale at the rate Stripe used", () => {
    // 199.00 INR settled as 1.65 GBP, 0.26 GBP of it in fees.
    expect(stripeFeeMinorFromBalanceTransaction({ currency: "gbp", amount: 165, fee: 26 }, "INR", 19_900)).toBe(3_136);
    // Our own commission is not Stripe's fee, whatever the currency.
    expect(stripeFeeMinorFromBalanceTransaction(
      { currency: "gbp", amount: 165, fee: 42, fee_details: [{ type: "application_fee", amount: 16 }] }, "INR", 19_900,
    )).toBe(3_136);
  });

  it("refuses a balance transaction in a different settlement currency without both amounts", () => {
    // A balance transaction is denominated in the ACCOUNT's settlement
    // currency. Subtracting a BRL fee from a USD gross would be worse than the
    // estimate we already had.
    expect(
      stripeFeeMinorFromBalanceTransaction(
        { currency: "BRL", fee: 320 },
        "USD",
      ),
    ).toBeNull();
    expect(
      stripeFeeMinorFromBalanceTransaction({ fee: 320 }, "USD"),
    ).toBeNull();
  });

  it("matches the currency case-insensitively", () => {
    expect(
      stripeFeeMinorFromBalanceTransaction({ currency: "usd", fee: 320 }, "USD"),
    ).toBe(320);
  });

  it("returns null when the fee is missing or unusable", () => {
    expect(
      stripeFeeMinorFromBalanceTransaction({ currency: "USD" }, "USD"),
    ).toBeNull();
    expect(
      stripeFeeMinorFromBalanceTransaction(
        { currency: "USD", fee: null },
        "USD",
      ),
    ).toBeNull();
  });

  it("never returns a negative fee", () => {
    // Defensive: a fee smaller than the application-fee detail would otherwise
    // produce a negative that INFLATES the teacher's net.
    expect(
      stripeFeeMinorFromBalanceTransaction(
        {
          currency: "USD",
          fee: 100,
          fee_details: [{ type: "application_fee", amount: 1000 }],
        },
        "USD",
      ),
    ).toBe(0);
  });
});
