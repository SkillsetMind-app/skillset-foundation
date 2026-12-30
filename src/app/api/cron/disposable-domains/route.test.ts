// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), fetch: vi.fn(), alert: vi.fn() }));
vi.mock("@/lib/ops/alert", () => ({ sendOpsAlert: mocks.alert }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc: mocks.rpc }) }));

import { GET } from "./route";

const call = (token = "cron-token") => GET(new Request("https://app.example.test/api/cron/disposable-domains", {
  headers: { authorization: `Bearer ${token}` },
}));
const many = Array.from({ length: 6000 }, (_, index) => `throwaway${index}.example`);
const answer = (body: string, status = 200) => mocks.fetch.mockResolvedValue(new Response(body, { status }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", "cron-token");
  vi.stubGlobal("fetch", mocks.fetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  mocks.rpc.mockResolvedValue({ data: 6009, error: null });
  answer(many.join("\n"));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("refresh of the throwaway domains", () => {
  it("refuses whoever is not the schedule", async () => {
    expect((await call("other")).status).toBe(401);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("saves the list, cleaned and without repeats", async () => {
    answer(["# comment", "", " Throwaway0.EXAMPLE ", ...many].join("\r\n"));
    expect(await (await call()).json()).toEqual({ ok: true, total: 6009, kept_out: 0 });
    const [name, { p_domains: domains }] = mocks.rpc.mock.calls[0];
    expect(name).toBe("replace_disposable_email_domains");
    expect(domains).toHaveLength(6000);
    expect(domains).toContain("throwaway0.example");
  });

  // Somebody else's file: a mistake there cannot close the door to everybody.
  it("never blocks everyday mailboxes or the relays that hide a real one", async () => {
    answer([...many, "gmail.com", "privaterelay.appleid.com", "appleid.com", "duck.com", "skillsetmind.com"].join("\n"));
    expect(await (await call()).json()).toMatchObject({ ok: true, kept_out: 5 });
    const { p_domains: domains } = mocks.rpc.mock.calls[0][1];
    for (const domain of ["gmail.com", "privaterelay.appleid.com", "appleid.com", "duck.com", "skillsetmind.com"]) {
      expect(domains).not.toContain(domain);
    }
  });

  it.each([
    ["an error page", () => answer("<html>Not found</html>")],
    ["a cut download", () => answer(many.slice(0, 900).join("\n"))],
    ["another format", () => answer(many.map((domain) => `{"domain": "${domain}"}`).join("\n"))],
    ["a refusal", () => answer(many.join("\n"), 503)],
    ["an outage", () => mocks.fetch.mockRejectedValue(new TypeError("fetch failed"))],
  ])("keeps the list we have after %s, and tells someone", async (_name, arrange) => {
    arrange();
    expect((await call()).status).toBe(500);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith(expect.objectContaining({ event: "cron.disposable-domains.failed" }));
  });

  it("reports a list that was not saved", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "timeout" } });
    expect((await call()).status).toBe(500);
  });
});
