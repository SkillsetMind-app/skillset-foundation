// @vitest-environment node
import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(), insert: vi.fn(), payments: vi.fn(), refund: vi.fn(), notify: vi.fn(),
}));
vi.mock("@/lib/ops/alert", () => ({ notifyOps: mocks.notify }));
vi.mock("@/lib/payments/server/stripe", () => ({
  getStripeClient: () => ({ invoicePayments: { list: mocks.payments }, refunds: { create: mocks.refund } }),
}));

import { refundChargeOfCancelledPlan } from "./cancelled-plan-refund";

const filters: unknown[][] = [];
const query = {
  select: () => query,
  eq: (...args: unknown[]) => { filters.push(["eq", ...args]); return query; },
  contains: (...args: unknown[]) => { filters.push(["contains", ...args]); return query; },
  limit: () => query,
  maybeSingle: mocks.lookup,
  insert: mocks.insert,
};
const admin = { from: () => query } as unknown as Parameters<typeof refundChargeOfCancelledPlan>[0];
const invoice = (over: Partial<Stripe.Invoice> = {}) => ({ id: "in_1", amount_paid: 8900, currency: "usd", ...over }) as Stripe.Invoice;
const paidWith = (...intents: Array<string | null>) => mocks.payments.mockImplementation(async function* () {
  for (const id of intents) yield { payment: id ? { type: "payment_intent", payment_intent: id } : { type: "charge" } };
});
const refusal = (type: string, code?: string) => Object.assign(new Error("private detail"), { type, code });

beforeEach(() => {
  vi.resetAllMocks();
  filters.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.lookup.mockResolvedValue({ data: { actor_id: "admin-1", target_id: "user-1" }, error: null });
  mocks.insert.mockResolvedValue({ error: null });
  mocks.refund.mockResolvedValue({ id: "re_1", status: "succeeded" });
  paidWith("pi_1");
});
afterEach(() => { vi.restoreAllMocks(); });

describe("refund of a charge that outlived its cancelled plan", () => {
  it("sends everything back once and records it under who cancelled", async () => {
    await refundChargeOfCancelledPlan(admin, invoice());
    expect(filters).toEqual([
      ["eq", "action", "user.plan_cancelled"],
      ["contains", "metadata", { openInvoiceIds: ["in_1"] }],
    ]);
    const [params, options] = mocks.refund.mock.calls[0];
    expect(mocks.refund).toHaveBeenCalledOnce();
    expect(params.payment_intent).toBe("pi_1");
    // No amount: Stripe returns all of it, to the card that paid.
    expect(params).not.toHaveProperty("amount");
    expect(options).toEqual({ idempotencyKey: "cancelled_plan_refund_pi_1" });
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      action: "user.plan_charge_refunded", actor_id: "admin-1", target_id: "user-1",
      metadata: { invoiceId: "in_1", refundIds: ["re_1"] },
    }));
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("leaves every other paid invoice alone", async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null });
    await refundChargeOfCancelledPlan(admin, invoice());
    expect(mocks.payments).not.toHaveBeenCalled();
    expect(mocks.refund).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("does not even look when nothing was paid", async () => {
    await refundChargeOfCancelledPlan(admin, invoice({ amount_paid: 0 }));
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.refund).not.toHaveBeenCalled();
  });

  it("fails, for Stripe to deliver again, when it cannot read the record or reach Stripe", async () => {
    mocks.lookup.mockResolvedValueOnce({ data: null, error: { message: "timeout" } });
    await expect(refundChargeOfCancelledPlan(admin, invoice())).rejects.toThrow("timeout");
    expect(mocks.refund).not.toHaveBeenCalled();

    mocks.refund.mockRejectedValueOnce(refusal("StripeConnectionError"));
    await expect(refundChargeOfCancelledPlan(admin, invoice())).rejects.toThrow();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("is done when someone had already refunded it by hand", async () => {
    mocks.refund.mockRejectedValue(refusal("StripeInvalidRequestError", "charge_already_refunded"));
    await refundChargeOfCancelledPlan(admin, invoice());
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it.each([
    ["Stripe refuses", () => mocks.refund.mockRejectedValue(refusal("StripeInvalidRequestError", "charge_disputed"))],
    ["the key may not refund", () => mocks.refund.mockRejectedValue(refusal("StripePermissionError"))],
    ["the refund itself fails", () => mocks.refund.mockResolvedValue({ id: "re_1", status: "failed" })],
    ["there is no card payment to refund", () => paidWith(null)],
  ])("calls a person when %s, without looping", async (_name, arrange) => {
    arrange();
    await refundChargeOfCancelledPlan(admin, invoice());
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      event: "plan.cancelled.refund_failed", severity: "critical", context: { invoiceId: "in_1" },
    }));
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});
