import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enforceRateLimit: vi.fn(),
  requireUserId: vi.fn(),
  getAdmin: vi.fn(),
  getStripe: vi.fn(),
  refundCreate: vi.fn(),
  intentRetrieve: vi.fn(),
  certificateResult: vi.fn(),
  ordersSelect: vi.fn(),
  ordersUpdate: vi.fn(),
  enrollment: {} as Record<string, unknown>,
}));

vi.mock("@/lib/payments/server/auth", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/payments/server/auth")
  >();
  return {
    ...actual,
    enforceRateLimit: mocks.enforceRateLimit,
    requireUserId: mocks.requireUserId,
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: mocks.getAdmin,
}));

// Partial mock: paymentErrorResponse does `instanceof StripeConfigError`, so
// the real class has to survive.
vi.mock("@/lib/payments/server/stripe", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/payments/server/stripe")
  >();
  return { ...actual, getStripeClient: mocks.getStripe };
});

import { POST } from "@/app/api/payments/refunds/request/route";

function post() {
  return POST(
    new Request("http://localhost/api/payments/refunds/request", {
      method: "POST",
      body: JSON.stringify({ enrollmentId: "enr_1" }),
    }),
  );
}

describe("self-serve refund request", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUserId.mockResolvedValue("user_1");
    mocks.getStripe.mockReturnValue({
      refunds: { create: mocks.refundCreate },
      paymentIntents: { retrieve: mocks.intentRetrieve },
    });
    // No certificate on file is the default: the guard should let the request
    // through and reach the orders lookup.
    mocks.certificateResult.mockResolvedValue({ data: null, error: null });
    mocks.ordersSelect.mockImplementation(() => {
      throw new Error("reached the orders lookup");
    });
    mocks.enrollment = {
      user_id: "user_1",
      course_id: "course_1",
      source: "payment",
      status: "active",
      progress_percent: 0,
      max_progress_percent: 0,
    };

    mocks.getAdmin.mockReturnValue({
      from: vi.fn((table: string) => {
        if (table === "enrollments") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: mocks.enrollment }),
              }),
            }),
          };
        }
        if (table === "certificates") {
          return {
            select: () => ({
              eq: () => ({ maybeSingle: mocks.certificateResult }),
            }),
          };
        }
        return { select: mocks.ordersSelect, update: mocks.ordersUpdate };
      }),
    });
  });

  it("refuses the refund when the certificate lookup fails", async () => {
    // A read failure is indistinguishable from "no certificate". Swallowing it
    // let an already-certified enrollment be refunded — money out on a path
    // the policy blocks.
    mocks.certificateResult.mockResolvedValue({
      data: null,
      error: { message: "connection terminated" },
    });

    const response = await post();

    expect(response.status).toBe(500);
    expect(mocks.refundCreate).not.toHaveBeenCalled();
    // The guard must stop the request before anything downstream runs.
    expect(mocks.ordersSelect).not.toHaveBeenCalled();
  });

  it("blocks a refund once a certificate has been issued", async () => {
    mocks.certificateResult.mockResolvedValue({
      data: { status: "issued" },
      error: null,
    });

    const response = await post();

    expect(response.status).toBe(400);
    expect(mocks.refundCreate).not.toHaveBeenCalled();
  });

  it("keeps the progress cap after the learner un-marks lessons", async () => {
    // Un-marking lowers progress_percent; the peak stays. Consume the course,
    // un-mark everything, refund — the hole this closes.
    mocks.enrollment = {
      ...mocks.enrollment,
      progress_percent: 0,
      max_progress_percent: 80,
    };

    const response = await post();

    expect(response.status).toBe(400);
    expect(mocks.refundCreate).not.toHaveBeenCalled();
    expect(mocks.ordersSelect).not.toHaveBeenCalled();
  });

  // Pro teachers pay 0%: their sales carry no fee, and Stripe refuses a refund that
  // asks for one back, so their students could never get the money.
  it.each([
    [330, { refund_application_fee: true }],
    [null, {}],
  ])("returns our fee only when the sale had one (%s)", async (fee, expected) => {
    const order = {
      id: "order_1",
      payment_intent_id: "pi_1",
      paid_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      teacher_stripe_connected_account_id: "acct_teacher_1",
    };
    // First read: a previous refund (none). Second: the paid order.
    const results = [null, order];
    mocks.ordersSelect.mockImplementation(() => {
      const query = {
        eq: () => query,
        or: () => query,
        order: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: results.shift(), error: null }),
      };
      return query;
    });
    mocks.ordersUpdate.mockReturnValue({ eq: async () => ({ error: null }) });
    mocks.intentRetrieve.mockResolvedValue({ latest_charge: { application_fee_amount: fee } });
    mocks.refundCreate.mockResolvedValue({ id: "re_1", status: "succeeded" });

    const response = await post();

    expect(response.status).toBe(200);
    const { payment_intent, metadata, ...feeParams } = mocks.refundCreate.mock.calls[0][0];
    expect(payment_intent).toBe("pi_1");
    expect(metadata.orderId).toBe("order_1");
    expect(feeParams).toEqual(expected);
    expect(mocks.refundCreate.mock.calls[0][1].stripeAccount).toBe("acct_teacher_1");
  });

  it("gets past the certificate guard when none exists", async () => {
    // Without this the fail-closed test above would still pass if the guard
    // rejected every request.
    await post();

    expect(mocks.ordersSelect).toHaveBeenCalled();
  });
});
