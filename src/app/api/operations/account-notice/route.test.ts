// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  client: vi.fn(), getUser: vi.fn(), getAssurance: vi.fn(), rpc: vi.fn(), rate: vi.fn(), notify: vi.fn(),
  account: vi.fn(), profile: vi.fn(), cancellation: vi.fn(), insert: vi.fn(), fetch: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocks.client }));
vi.mock("@/lib/supabase/rate-limit", () => ({ runRateLimit: mocks.rate }));
vi.mock("@/lib/ops/alert", () => ({ notifyOps: mocks.notify }));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({
    auth: { admin: { getUserById: mocks.account } },
    from: (table: string) => {
      const query = {
        select: () => query, eq: () => query, gt: () => query, limit: () => query,
        maybeSingle: table === "users" ? mocks.profile : mocks.cancellation,
        insert: mocks.insert,
      };
      return query;
    },
  }),
}));

import { POST } from "./route";

const origin = "https://app.example.test";
const adminId = "11111111-1111-4111-8111-111111111111";
const uid = "22222222-2222-4222-8222-222222222222";
const post = (body: unknown = { uid, reason: "off_topic" }, from = origin) => POST(new Request(`${origin}/api/operations/account-notice`, {
  method: "POST", headers: { Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body),
}));
const sent = () => {
  const [url, init] = mocks.fetch.mock.calls[0];
  return { url, key: init.headers["Idempotency-Key"], ...JSON.parse(init.body) };
};
let suspended: boolean;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.stubGlobal("fetch", mocks.fetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  suspended = true;
  mocks.client.mockResolvedValue({
    auth: { getUser: mocks.getUser, mfa: { getAuthenticatorAssuranceLevel: mocks.getAssurance } }, rpc: mocks.rpc,
  });
  mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null });
  mocks.getAssurance.mockResolvedValue({ data: { currentLevel: "aal2" }, error: null });
  mocks.rpc.mockImplementation(async (name: string) => name === "is_admin"
    ? { data: true, error: null }
    : { data: { suspended, sessions_revoked_before: "2026-12-30T10:00:00Z" }, error: null });
  mocks.rate.mockResolvedValue({ data: null, error: null });
  mocks.account.mockResolvedValue({ data: { user: {
    email: "person@example.test", email_confirmed_at: "2026-12-01T00:00:00Z", user_metadata: { locale: "en" },
  } }, error: null });
  mocks.profile.mockResolvedValue({ data: { display_name: "Ana Rivera", roles: ["teacher"] }, error: null });
  mocks.cancellation.mockResolvedValue({ data: null, error: null });
  mocks.insert.mockResolvedValue({ error: null });
  mocks.fetch.mockResolvedValue(new Response("{}", { status: 200 }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("suspension notice", () => {
  it("emails the reason once, with a way to answer, and records it", async () => {
    const response = await post();
    expect(await response.json()).toEqual({ result: "sent" });
    const email = sent();
    expect(email.to).toEqual(["person@example.test"]);
    expect(email.reply_to).toBe("support@skillsetmind.com");
    expect(email.text).toContain("Hello Ana Rivera,");
    expect(email.text).toContain("Section 5 of our Teacher Terms");
    expect(email.text).toContain("your products are not on sale");
    expect(email.text).toContain("reply to this email");
    expect(email.text).not.toContain("Your plan is cancelled");
    expect(email.key).toBe(`suspension:${uid}:2026-12-30T10:00:00Z:off_topic:false`);
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      action: "user.suspension_notified", actor_id: adminId, target_id: uid, metadata: { reason: "off_topic" },
    }));
  });

  it("mentions the plan only when it was cancelled, and writes in the person's language", async () => {
    mocks.cancellation.mockResolvedValue({ data: { id: "log-1" }, error: null });
    mocks.account.mockResolvedValue({ data: { user: {
      email: "person@example.test", email_confirmed_at: "2026-12-01T00:00:00Z", user_metadata: { locale: "es" },
    } }, error: null });
    mocks.profile.mockResolvedValue({ data: { display_name: "Ana", roles: ["student"] }, error: null });
    await post({ uid, reason: "terms" });
    const email = sent();
    expect(email.subject).toBe("Tu cuenta de SkillsetMind");
    expect(email.text).toContain("Tu plan está cancelado");
    expect(email.text).not.toContain("tus productos");
  });

  it("does not repeat a name made to look like a message or a link", async () => {
    mocks.profile.mockResolvedValue({ data: { display_name: "Win now https://bad.example", roles: [] }, error: null });
    await post();
    expect(sent().text).toMatch(/^Hello,/);
    expect(sent().html).not.toContain("bad.example");
  });

  it.each([
    ["never confirmed the address", { email: "bot@example.test", email_confirmed_at: null }],
    ["has no address", { email: undefined, email_confirmed_at: "2026-12-01T00:00:00Z" }],
  ])("sends nothing to an account that %s, and says so", async (_name, user) => {
    mocks.account.mockResolvedValue({ data: { user }, error: null });
    expect(await (await post()).json()).toEqual({ result: "unconfirmed" });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("only writes to someone suspended, with a reason from the list", async () => {
    suspended = false;
    expect((await post()).status).toBe(409);
    suspended = true;
    expect((await post({ uid, reason: "You are a scammer" })).status).toBe(400);
    expect((await post({ uid, reason: "terms", text: "free text" })).status).toBe(400);
    expect((await post({ uid: "nope", reason: "terms" })).status).toBe(400);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("refuses a foreign page and whoever is not an administrator with two factors", async () => {
    expect((await post(undefined, "https://foreign.example.test")).status).toBe(403);
    mocks.getAssurance.mockResolvedValue({ data: { currentLevel: "aal1" }, error: null });
    expect((await post()).status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("never reports an email that did not leave", async () => {
    mocks.fetch.mockResolvedValue(new Response("{}", { status: 503 }));
    expect((await post()).status).toBe(500);
    expect(mocks.insert).not.toHaveBeenCalled();
    vi.stubEnv("RESEND_API_KEY", "");
    expect((await post()).status).toBe(503);
  });
});
