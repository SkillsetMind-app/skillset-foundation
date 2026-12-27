import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdmin: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: mocks.getAdmin }));

// The real sender runs: only the network (fetch) is faked, so these cases prove
// what the relay actually got — not what a mocked notifier claims.
import { GET } from "@/app/api/cron/stripe-attention/route";

const CRON_TOKEN = "test-cron-token";
const RELAY = "https://relay.example.test/hook";
// 08:07 UTC: an ordinary hourly run, not the daily reminder.
const NOW = Date.parse("2026-09-15T08:07:00Z");

function stuckFor(...hours: number[]) {
  mocks.select.mockResolvedValue({
    data: hours.map((h) => ({ claimed_at: new Date(Date.now() - h * 3_600_000).toISOString() })),
    error: null,
  });
}

function call(authorization?: string) {
  return GET(
    new Request("http://localhost/api/cron/stripe-attention", {
      headers: authorization ? { authorization } : {},
    }),
  );
}

function sentBody(index = 0) {
  return JSON.parse(mocks.fetch.mock.calls[index][1].body as string);
}

describe("stripe attention cron", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.stubEnv("CRON_SECRET", CRON_TOKEN);
    vi.stubEnv("OPS_ALERT_WEBHOOK_URL", RELAY);
    vi.stubEnv("OPS_ALERT_WEBHOOK_SECRET", "");
    vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "");
    vi.stubEnv("NEXT_PUBLIC_PAYMENTS_CHECKOUT_ENABLED", "");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    vi.stubEnv("GUEST_CHECKOUT_COOKIE_SECRET", "");
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubGlobal("fetch", mocks.fetch);
    mocks.fetch.mockResolvedValue(new Response("ok"));
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.getAdmin.mockReturnValue({ from: mocks.from });
    stuckFor();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["missing header", undefined],
    ["wrong value", `Bearer not-${CRON_TOKEN}`],
    ["same-length wrong value", `Bearer ${"x".repeat(CRON_TOKEN.length)}`],
  ])("refuses a %s without reading the database", async (_label, header) => {
    const response = await call(header);

    expect(response.status).toBe(401);
    expect(mocks.getAdmin).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("stays closed when CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");

    const response = await call("Bearer ");

    expect(response.status).toBe(401);
    expect(mocks.getAdmin).not.toHaveBeenCalled();
  });

  it("stays silent when nothing is stuck", async () => {
    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, count: 0, alerted: false });
    expect(mocks.from).toHaveBeenCalledWith("stripe_events_needing_attention");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("delivers exactly one alert with the count when an event just got stuck", async () => {
    stuckFor(30, 5, 0.5);

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, count: 3, oldest_hours: 30, alerted: true });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0][0]).toBe(RELAY);
    expect(sentBody()).toMatchObject({
      event: "stripe.events.needing_attention",
      severity: "critical",
      context: { count: 3, oldest_hours: 30, reason: "new" },
    });
    // Only the claim time is read: nothing that identifies a buyer can reach the alert.
    expect(mocks.select).toHaveBeenCalledWith("claimed_at");
  });

  it("does not repeat the alert every hour for events already reported", async () => {
    stuckFor(30, 5);

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, count: 2, oldest_hours: 30, alerted: false });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  // A stuck paid-but-no-access payment must never wait for the daily reminder:
  // the wide window repeats the alert on purpose so a late or skipped hourly
  // run cannot swallow it.
  it("still alerts when the previous hourly run was skipped", async () => {
    // Claimed 06:07, in the view since 06:22; the 07:07 run never happened.
    stuckFor(2);

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ count: 1, alerted: true });
    expect(sentBody().context).toMatchObject({ reason: "new" });
  });

  it("still alerts for an event that entered the view after the previous run", async () => {
    // Claimed 72 min ago = in the view for 57 min: the 07:07 run could not see it.
    stuckFor(1.2);

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ count: 1, alerted: true });
    expect(sentBody().context).toMatchObject({ reason: "new" });
  });

  it("reminds once a day while something is still stuck", async () => {
    vi.setSystemTime(Date.parse("2026-09-15T12:07:00Z"));
    stuckFor(30, 5);

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ count: 2, alerted: true });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(sentBody().context).toEqual({ count: 2, oldest_hours: 30, reason: "daily" });
  });

  // A stuck buyer that nobody hears about is the exact failure this route
  // exists to catch, so every "nobody was told" case must turn the run red.
  it.each([
    ["the relay is unreachable", () => mocks.fetch.mockRejectedValue(new Error("relay down"))],
    ["the relay refuses the alert", () => mocks.fetch.mockResolvedValue(new Response("no", { status: 403 }))],
  ])("turns the run red when %s", async (_label, arrange) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    arrange();
    stuckFor(0.5);

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      ok: false, reason: "alert_not_delivered", count: 1, oldest_hours: 0, alerted: false,
    });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalled();
  });

  it("turns the run red when no alert channel is configured", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("OPS_ALERT_WEBHOOK_URL", "");
    stuckFor(0.5);

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, reason: "alert_channel_missing", alerted: false });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  });

  it("turns the run red when the view cannot be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.select.mockResolvedValue({ data: null, error: { message: "connection lost" } });

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, reason: "read_failed" });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  });

  it("answers JSON when the service-role client is missing", async () => {
    mocks.getAdmin.mockImplementation(() => {
      throw new Error("not configured");
    });

    const response = await call(`Bearer ${CRON_TOKEN}`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, reason: "service_role_missing" });
  });

  describe("payment configuration readiness", () => {
    function enableGuest() {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");
      vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "test-public-site-key");
      vi.stubEnv("TURNSTILE_SECRET_KEY", "test-turnstile-private");
      vi.stubEnv("GUEST_CHECKOUT_COOKIE_SECRET", "test-cookie-private");
      vi.stubEnv("RESEND_API_KEY", "re_test");
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_readiness_fixture");
    }

    it.each([
      "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
      "TURNSTILE_SECRET_KEY",
      "GUEST_CHECKOUT_COOKIE_SECRET",
      "RESEND_API_KEY",
      "STRIPE_SECRET_KEY",
    ])("fails and alerts with no stuck events when %s is missing", async (name) => {
      enableGuest();
      vi.stubEnv(name, "");

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        ok: false, reason: "payments_not_configured", count: 0,
        configuration_alerted: true, alerted: false,
      });
      expect(mocks.from).toHaveBeenCalledWith("stripe_events_needing_attention");
      expect(mocks.fetch).toHaveBeenCalledOnce();
      expect(sentBody()).toMatchObject({
        event: "payments.configuration.unavailable",
        severity: "critical",
        context: { status: 503 },
      });
      const body = JSON.stringify(sentBody());
      expect(body).not.toContain("test-turnstile-private");
      expect(body).not.toContain("test-cookie-private");
      expect(body).not.toContain("sk_test_readiness_fixture");
    });

    it("sends only one configuration alert when several dependencies are missing", async () => {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(503);
      expect(mocks.fetch).toHaveBeenCalledOnce();
    });

    it("detects a malformed Stripe secret, not just its presence", async () => {
      enableGuest();
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_invalid embedded space");

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(503);
      expect(mocks.fetch).toHaveBeenCalledOnce();
    });

    it("does not require the Stripe publishable key for hosted guest checkout", async () => {
      enableGuest();

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, count: 0, alerted: false });
      expect(mocks.fetch).not.toHaveBeenCalled();
    });

    it("also detects Stripe missing behind the billing and Connect public gate", async () => {
      vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_readiness_fixture");

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(503);
      expect(mocks.fetch).toHaveBeenCalledOnce();
    });

    it.each(["", "sk_test_invalid embedded space"])(
      "detects unavailable Stripe for authenticated checkout without guest or embedded billing",
      async (secret) => {
        vi.stubEnv("NEXT_PUBLIC_PAYMENTS_CHECKOUT_ENABLED", "true");
        vi.stubEnv("STRIPE_SECRET_KEY", secret);

        const response = await call(`Bearer ${CRON_TOKEN}`);

        expect(response.status).toBe(503);
        expect(mocks.fetch).toHaveBeenCalledOnce();
      },
    );

    it("does not require disabled guest dependencies when billing is ready", async () => {
      vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_readiness_fixture");
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_readiness_fixture");

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(200);
      expect(mocks.fetch).not.toHaveBeenCalled();
    });

    it("does not reveal or alert missing configuration to an unauthorized caller", async () => {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");

      const response = await call();

      expect(response.status).toBe(401);
      expect(mocks.fetch).not.toHaveBeenCalled();
      expect(mocks.getAdmin).not.toHaveBeenCalled();
    });

    it("still alerts for stuck events when configuration is also incomplete", async () => {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");
      stuckFor(0.5);

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        reason: "payments_not_configured", count: 1, alerted: true,
        configuration_alerted: true,
      });
      expect(mocks.fetch).toHaveBeenCalledTimes(2);
      expect(sentBody(1).event).toBe("stripe.events.needing_attention");
    });

    it("does not hide the configuration failure behind old events outside the reminder hour", async () => {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");
      stuckFor(30);

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        reason: "payments_not_configured", count: 1, oldest_hours: 30,
        alerted: false, configuration_alerted: true,
      });
      expect(mocks.fetch).toHaveBeenCalledOnce();
    });

    it.each([
      ["missing", () => vi.stubEnv("OPS_ALERT_WEBHOOK_URL", "")],
      ["refused", () => mocks.fetch.mockResolvedValue(new Response("no", { status: 403 }))],
      ["unreachable", () => mocks.fetch.mockRejectedValue(new Error("relay down"))],
    ])("never claims delivery when the configuration alert relay is %s", async (_name, arrange) => {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");
      arrange();

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        ok: false, reason: "payments_not_configured", configuration_alerted: false,
      });
      expect(mocks.from).toHaveBeenCalledWith("stripe_events_needing_attention");
    });

    it("still checks events if the configuration alert is refused", async () => {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");
      mocks.fetch.mockResolvedValueOnce(new Response("no", { status: 403 }));
      stuckFor(0.5);

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        count: 1, alerted: true, configuration_alerted: false,
      });
      expect(mocks.fetch).toHaveBeenCalledTimes(2);
    });

    it("reports a database failure even after the configuration alert was accepted", async () => {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");
      mocks.getAdmin.mockImplementation(() => { throw new Error("not configured"); });

      const response = await call(`Bearer ${CRON_TOKEN}`);

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ ok: false, reason: "service_role_missing" });
      expect(mocks.fetch).toHaveBeenCalledOnce();
    });
  });
});
