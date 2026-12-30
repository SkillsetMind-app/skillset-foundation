// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  client: vi.fn(), getUser: vi.fn(), getAssurance: vi.fn(), rpc: vi.fn(), rate: vi.fn(), notify: vi.fn(),
  rows: vi.fn(), update: vi.fn(), insert: vi.fn(),
  retrieve: vi.fn(), cancel: vi.fn(), list: vi.fn(), voidInvoice: vi.fn(),
  retrieveInvoice: vi.fn(), refundLate: vi.fn(),
}));
vi.mock("@/lib/payments/server/cancelled-plan-refund", () => ({ refundChargeOfCancelledPlan: mocks.refundLate }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocks.client }));
vi.mock("@/lib/supabase/rate-limit", () => ({ runRateLimit: mocks.rate }));
vi.mock("@/lib/ops/alert", () => ({ notifyOps: mocks.notify }));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({
    from: (table: string) => table === "audit_log"
      ? { insert: mocks.insert }
      : {
          select: () => ({ eq: (_: string, uid: string) => ({ order: () => mocks.rows(uid) }) }),
          update: (values: unknown) => ({ eq: (_: string, id: string) => mocks.update(id, values) }),
        },
  }),
}));
vi.mock("@/lib/payments/server/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/payments/server/stripe")>()),
  getStripeClient: () => ({
    subscriptions: { retrieve: mocks.retrieve, cancel: mocks.cancel },
    invoices: { list: mocks.list, voidInvoice: mocks.voidInvoice, retrieve: mocks.retrieveInvoice },
  }),
}));

import { GET, POST } from "./route";

const origin = "https://app.example.test";
const url = `${origin}/api/operations/account-plan`;
const adminId = "11111111-1111-4111-8111-111111111111";
const uid = "22222222-2222-4222-8222-222222222222";
const invoice = { id: "in_1", amount_remaining: 8900, currency: "usd" };
const read = (id = uid) => GET(new Request(`${url}?uid=${id}`));
const post = (body: unknown = { uid }, from = origin) => POST(new Request(url, {
  method: "POST", headers: { Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body),
}));
let suspended: boolean;

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  suspended = true;
  mocks.client.mockResolvedValue({
    auth: { getUser: mocks.getUser, mfa: { getAuthenticatorAssuranceLevel: mocks.getAssurance } }, rpc: mocks.rpc,
  });
  mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null });
  mocks.getAssurance.mockResolvedValue({ data: { currentLevel: "aal2" }, error: null });
  mocks.rpc.mockImplementation(async (name: string) => name === "is_admin"
    ? { data: true, error: null }
    : { data: { suspended, blocked_email: null }, error: null });
  mocks.rate.mockResolvedValue({ data: null, error: null });
  mocks.rows.mockResolvedValue({ data: [{ id: "sub_1", plan_id: "pro", status: "active" }], error: null });
  mocks.update.mockResolvedValue({ error: null });
  mocks.insert.mockResolvedValue({ error: null });
  mocks.retrieve.mockResolvedValue({ id: "sub_1", status: "active", metadata: { uid } });
  mocks.cancel.mockResolvedValue({ id: "sub_1", status: "canceled" });
  mocks.list.mockResolvedValue({ data: [invoice] });
  mocks.voidInvoice.mockResolvedValue({ id: "in_1", status: "void" });
  mocks.retrieveInvoice.mockResolvedValue({ ...invoice, status: "open" });
});
afterEach(() => { vi.restoreAllMocks(); });

function expectNothingCancelled() {
  expect(mocks.cancel).not.toHaveBeenCalled();
  expect(mocks.voidInvoice).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
}

describe("operations account plan", () => {
  it("refuses whoever is not an administrator with two factors, on both methods", async () => {
    mocks.getAssurance.mockResolvedValue({ data: { currentLevel: "aal1" }, error: null });
    expect([(await read()).status, (await post()).status]).toEqual([403, 403]);
    mocks.getAssurance.mockResolvedValue({ data: { currentLevel: "aal2" }, error: null });
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect([(await read()).status, (await post()).status]).toEqual([403, 403]);
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect([(await read()).status, (await post()).status]).toEqual([401, 401]);
    expect(mocks.rows).not.toHaveBeenCalled();
    expectNothingCancelled();
  });

  it("refuses a foreign origin and a malformed request", async () => {
    expect((await post({ uid }, "https://foreign.example.test")).status).toBe(403);
    expect((await post({ uid: "nope" })).status).toBe(400);
    expect((await post({ uid, amount: 1 })).status).toBe(400);
    expect((await read("nope")).status).toBe(400);
    expectNothingCancelled();
  });

  it("shows the plan and what is still open, and nothing without a live plan", async () => {
    expect(await (await read()).json()).toEqual({ plan: { name: "Pro", openCharges: [{ amountMinor: 8900, currency: "usd" }] } });
    mocks.rows.mockResolvedValue({ data: [{ id: "sub_0", plan_id: "pro", status: "canceled" }], error: null });
    expect(await (await read()).json()).toEqual({ plan: null });
  });

  it("does not touch the plan of an account that is not suspended", async () => {
    suspended = false;
    expect((await post()).status).toBe(409);
    expectNothingCancelled();
  });

  it("cancels now, voids the open charge and records who did it", async () => {
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ unstoppable: [] });
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith("sub_1");
    expect(mocks.voidInvoice).toHaveBeenCalledExactlyOnceWith("in_1");
    expect(mocks.cancel.mock.invocationCallOrder[0]).toBeLessThan(mocks.voidInvoice.mock.invocationCallOrder[0]);
    expect(mocks.update).toHaveBeenCalledWith("sub_1", expect.objectContaining({ status: "canceled" }));
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
      action: "user.plan_cancelled", actor_id: adminId, target_id: uid,
    }));
  });

  it("says which charge could not be stopped instead of failing", async () => {
    mocks.voidInvoice.mockRejectedValue(Object.assign(new Error("payment is processing"), { type: "StripeInvalidRequestError" }));
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ unstoppable: [{ amountMinor: 8900, currency: "usd" }] });
    expect(mocks.cancel).toHaveBeenCalledOnce();
    // Still with the bank: the paid-invoice notice deals with it later.
    expect(mocks.refundLate).not.toHaveBeenCalled();
  });

  it("refunds right here a charge that was paid while the plan was being cancelled", async () => {
    mocks.voidInvoice.mockRejectedValue(Object.assign(new Error("already paid"), { type: "StripeInvalidRequestError" }));
    const paid = { ...invoice, status: "paid" };
    mocks.retrieveInvoice.mockResolvedValue(paid);
    expect((await post()).status).toBe(200);
    expect(mocks.refundLate).toHaveBeenCalledExactlyOnceWith(expect.anything(), paid);
    expect(mocks.insert.mock.invocationCallOrder[0]).toBeLessThan(mocks.refundLate.mock.invocationCallOrder[0]);
  });

  // That record is what refunds the charge if it still goes through.
  it("asks to try again when an open charge could not be recorded, and only then", async () => {
    mocks.insert.mockResolvedValueOnce({ error: { message: "timeout" } });
    expect((await post()).status).toBe(500);
    expect(mocks.voidInvoice).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      event: "plan.cancelled.record_failed", severity: "critical", context: { subscriptionId: "sub_1" },
    }));
    expect((await post()).status).toBe(200);
    expect(mocks.insert).toHaveBeenLastCalledWith(expect.objectContaining({
      metadata: { subscriptionId: "sub_1", openInvoiceIds: ["in_1"] },
    }));

    mocks.list.mockResolvedValue({ data: [] });
    mocks.insert.mockResolvedValueOnce({ error: { message: "timeout" } });
    expect((await post()).status).toBe(200);
  });

  it("asks to try again when the void fails on the way, and the retry finishes the job", async () => {
    mocks.voidInvoice.mockRejectedValueOnce(Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" }));
    expect((await post()).status).toBe(500);
    expect(mocks.insert).toHaveBeenCalledOnce();
    // By now Stripe and our row say cancelled; the invoice is still open.
    mocks.rows.mockResolvedValue({ data: [{ id: "sub_1", plan_id: "pro", status: "canceled" }], error: null });
    mocks.retrieve.mockResolvedValue({ id: "sub_1", status: "canceled", metadata: { uid } });
    const retry = await post();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ unstoppable: [] });
    expect(mocks.cancel).toHaveBeenCalledOnce();
    expect(mocks.voidInvoice).toHaveBeenCalledTimes(2);
  });

  it("is not held back by old rows: one Stripe no longer has, one never paid", async () => {
    mocks.rows.mockResolvedValue({ data: [
      { id: "sub_1", plan_id: "pro", status: "active" },
      { id: "sub_gone", plan_id: "pro", status: "canceled" },
      { id: "sub_unpaid", plan_id: "pro", status: "incomplete" },
    ], error: null });
    mocks.retrieve.mockImplementation(async (id: string) => {
      if (id === "sub_gone") throw Object.assign(new Error("No such subscription"), { code: "resource_missing" });
      return { id, status: id === "sub_1" ? "active" : "incomplete", metadata: { uid } };
    });
    expect((await post()).status).toBe(200);
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith("sub_1");
    expect(mocks.insert).toHaveBeenCalledOnce();
  });

  it("does not hide a live plan that Stripe cannot find", async () => {
    mocks.retrieve.mockRejectedValue(Object.assign(new Error("No such subscription"), { code: "resource_missing" }));
    expect((await post()).status).toBe(500);
    expectNothingCancelled();
  });

  it("corrects our row when Stripe had already ended the plan", async () => {
    mocks.retrieve.mockResolvedValue({ id: "sub_1", status: "canceled", metadata: { uid } });
    mocks.list.mockResolvedValue({ data: [] });
    expect((await post()).status).toBe(200);
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledWith("sub_1", expect.objectContaining({ status: "canceled" }));
    expect(mocks.insert).toHaveBeenCalledOnce();
  });

  it("reports a failed cancellation and leaves our records alone", async () => {
    mocks.cancel.mockRejectedValue(new Error("private provider detail"));
    const response = await post();
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("private provider");
    expect(mocks.voidInvoice).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("never cancels a subscription that Stripe says is someone else's", async () => {
    mocks.retrieve.mockResolvedValue({ id: "sub_1", status: "active", metadata: { uid: adminId } });
    expect((await post()).status).toBe(409);
    expectNothingCancelled();
  });
});
