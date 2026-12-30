// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ user: vi.fn(), rate: vi.fn(), upsert: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/payments/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/payments/server/auth")>()),
  requireUserId: mocks.user,
  enforceRateLimit: mocks.rate,
}));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ from: mocks.from }) }));

import { PaymentAuthError } from "@/lib/payments/server/auth";

import { POST } from "./route";

const origin = "https://app.example.test";
const post = (from = origin) => POST(new Request(`${origin}/api/teach/verification-access`, {
  method: "POST",
  headers: { Origin: from, "x-real-ip": "192.0.2.10", "x-vercel-ip-country": "GB", "x-vercel-ip-as-number": "27176" },
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.user.mockResolvedValue("teacher-1");
  mocks.from.mockReturnValue({ upsert: mocks.upsert });
  mocks.upsert.mockResolvedValue({ error: null });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("origin of an approval request", () => {
  it("keeps country and network of the signed-in teacher, never the IP address", async () => {
    expect((await post()).status).toBe(200);
    expect(mocks.from).toHaveBeenCalledWith("creator_access_signals");
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      creator_id: "teacher-1", country: "GB", network_asn: 27176, captured_at: expect.any(String),
    });
    expect(JSON.stringify(mocks.upsert.mock.calls)).not.toContain("192.0.2.10");
  });

  it("writes nothing for a visitor or a foreign page", async () => {
    expect((await post("https://foreign.example.test")).status).toBe(403);
    mocks.user.mockRejectedValue(new PaymentAuthError());
    expect((await post()).status).toBe(401);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("reports a failed write", async () => {
    mocks.upsert.mockResolvedValue({ error: { message: "timeout" } });
    expect((await post()).status).toBe(500);
  });
});
