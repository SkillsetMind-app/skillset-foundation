import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdmin: vi.fn(),
  requireUserId: vi.fn(),
  getCourseRow: vi.fn(),
  getUserRow: vi.fn(),
  loadOffers: vi.fn(),
  normalizePrice: vi.fn(),
  getStripe: vi.fn(),
  createSession: vi.fn(),
  expireSession: vi.fn(),
  retrieveSession: vi.fn(),
  subscriptionInterval: vi.fn(),
  fetch: vi.fn(),
  notifyOps: vi.fn(),
}));

vi.mock("@/lib/i18n/server", () => ({ getServerLocale: async () => "en" }));
vi.mock("@/lib/ops/alert", () => ({ notifyOps: mocks.notifyOps }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: mocks.getAdmin }));
vi.mock("@/lib/payments/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/payments/server/auth")>()),
  requireUserId: mocks.requireUserId,
}));
vi.mock("@/lib/payments/server/app-url", () => ({ getAppUrl: () => "https://skillset.test" }));
vi.mock("@/lib/payments/server/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/payments/server/stripe")>()),
  getStripeClient: mocks.getStripe,
  getStripeAccountCountry: vi.fn(async () => null),
}));
vi.mock("@/lib/payments/server/stripe-helpers", () => ({
  courseSubscriptionInterval: mocks.subscriptionInterval,
  getCourseRow: mocks.getCourseRow,
  getUserRow: mocks.getUserRow,
  getOrCreateAccountPercentOffCoupon: vi.fn(),
  getOrCreateCourseSubscriptionPrice: vi.fn(),
  loadCourseProductOffers: mocks.loadOffers,
  normalizeCoursePrice: mocks.normalizePrice,
}));

import { POST as signedInPOST } from "@/app/api/payments/checkout/route";
import { POST as accessLinkPOST } from "@/app/api/payments/guest-checkout/access-link/route";
import { POST } from "@/app/api/payments/guest-checkout/route";
import {
  decodeGuestCheckoutCookie,
  encodeGuestCheckoutCookie,
  GUEST_CHECKOUT_COOKIE,
} from "@/lib/payments/server/guest-checkout";
import { encodeGuestAccessPass, GUEST_ACCESS_COOKIE } from "@/lib/payments/server/guest-access-link";

type AdminInput = {
  existingUserId?: string | null;
  enrollment?: { status: string } | null;
  createUserFails?: boolean;
  disposableEmail?: boolean;
  racedUserId?: string;
  lockReply?: { action: string; checkout_url: string | null };
  rateLimited?: string;
  rateLimitDown?: boolean;
  termsFail?: boolean;
  subscription?: { id: string; status: string } | null;
  siblingLock?: boolean;
  /** A live one-time checkout for the same offer holds the lock (reuse). */
  openOrder?: boolean;
  openOrderAmount?: number;
  /** What the database answers when the replaced order is closed. */
  closeAnswer?: string;
  /** One answer per claim, the last one repeating. */
  lockReplies?: Array<{ action: string; checkout_url: string | null }>;
  /** The existing account was made by guest checkout. */
  existingGuest?: { confirmed?: boolean; terms?: boolean };
  /** The existing account was made some other way and never confirmed its e-mail. */
  existingUnconfirmed?: boolean;
  /** The paid guest sale already replaced that account's password (webhook mark). */
  paidReset?: boolean;
  updateUserFails?: boolean;
  signInLinkFails?: boolean;
  /** The link came back for another account. */
  linkUserId?: string;
  /** The existing account is suspended (account_controls). */
  blocked?: boolean;
};

function createAdmin(input: AdminInput = {}) {
  const usersUpdates: Array<Record<string, unknown>> = [];
  const usersDeletes: string[] = [];
  const orderInserts: Array<Record<string, unknown>> = [];
  let lookups = 0;

  class Query {
    private mode: "read" | "update" | "delete" = "read";
    constructor(private readonly table: string) {}
    select() { return this; }
    eq() { return this; }
    in() { return this; }
    limit() { return this; }
    update(values: Record<string, unknown>) {
      this.mode = "update";
      if (this.table === "users") usersUpdates.push(values);
      return this;
    }
    delete() {
      this.mode = "delete";
      if (this.table === "users") usersDeletes.push(this.table);
      return this;
    }
    async insert(values: Record<string, unknown>) {
      if (this.table === "orders") orderInserts.push(values);
      return { error: null };
    }
    maybeSingle() { return Promise.resolve(this.result(true)); }
    then<A = unknown, B = never>(
      onfulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
      onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
    ) {
      return Promise.resolve(this.result(false)).then(onfulfilled, onrejected);
    }
    private result(single: boolean) {
      if (this.mode === "delete") return { data: null, error: null };
      if (this.mode === "update") {
        if (this.table === "users") {
          return input.termsFail ? { data: null, error: { message: "write failed" } } : { data: [{ uid: "new-user" }], error: null };
        }
        if (this.table === "orders") return { data: { id: "order" }, error: null };
        if (this.table === "checkout_locks") return { data: { lock_key: "lock" }, error: null };
        return { data: null, error: null };
      }
      if (this.table === "courses" && single) return { data: { title: "Course" }, error: null };
      if (this.table === "enrollments") return { data: input.enrollment ?? null, error: null };
      if (this.table === "course_subscriptions") return { data: input.subscription ?? null, error: null };
      if (this.table === "checkout_locks" && input.siblingLock) return { data: { lock_key: "lock", order_id: null }, error: null };
      if (this.table === "checkout_locks" && input.openOrder) return { data: { lock_key: "lock", order_id: "open-order" }, error: null };
      if (this.table === "orders" && input.openOrder) {
        return { data: { offer_id: null, price_id: null, coupon_code: null, amount_minor: input.openOrderAmount ?? 12_000, checkout_session_id: "cs_open", teacher_stripe_connected_account_id: "acct_teacher" }, error: null };
      }
      if (this.table === "users" && input.existingGuest?.terms) return { data: { terms_accepted_at: "2026-10-01T00:00:00.000Z" }, error: null };
      return { data: single ? null : [], error: null };
    }
  }

  return {
    usersUpdates,
    usersDeletes,
    orderInserts,
    from: vi.fn((table: string) => new Query(table)),
    rpc: vi.fn(async (name: string, params: Record<string, unknown>) => {
      if (name === "enforce_rate_limit") {
        if (input.rateLimitDown) return { data: null, error: { message: "connection refused" } };
        return input.rateLimited && String(params.p_key).startsWith(input.rateLimited)
          ? { data: null, error: { message: "RATE_LIMIT" } }
          : { data: true, error: null };
      }
      if (name === "find_auth_user_id_by_email") {
        lookups += 1;
        // A lost createUser race finds the account on the second lookup.
        if (input.createUserFails && lookups > 1) return { data: input.racedUserId ?? null, error: null };
        return { data: input.existingUserId ?? null, error: null };
      }
      if (name === "is_disposable_email") return { data: input.disposableEmail === true, error: null };
      if (name === "course_owner_can_sell") return { data: true, error: null };
      if (name === "guest_buyer_account_blocked") return { data: input.blocked === true, error: null };
      if (name === "claim_checkout_lock" && input.lockReplies) {
        const reply = input.lockReplies.length > 1 ? input.lockReplies.shift() : input.lockReplies[0];
        return { data: [reply], error: null };
      }
      if (name === "claim_checkout_lock") {
        return { data: [input.lockReply ?? { action: "claim", checkout_url: null }], error: null };
      }
      if (name === "close_unpaid_course_order") return { data: input.closeAnswer ?? "closed", error: null };
      throw new Error(`Unexpected rpc: ${name}`);
    }),
    auth: {
      admin: {
        createUser: vi.fn(async () => input.createUserFails
          ? { data: { user: null }, error: { code: "email_exists", status: 422 } }
          : { data: { user: { id: "new-user" } }, error: null }),
        // The one-use sign-in link: minted here, delivered by Resend.
        generateLink: vi.fn(async (_input: { type: string; email: string }) => (input.signInLinkFails
          ? { data: { properties: null, user: null }, error: { code: "unexpected_failure", status: 503 } }
          : { data: { properties: { hashed_token: "hash-1" }, user: { id: input.linkUserId ?? input.existingUserId, user_metadata: {} } }, error: null })),
        deleteUser: vi.fn(async () => ({ data: {}, error: null })),
        updateUserById: vi.fn(async (_id: string, _attributes: Record<string, unknown>) => (input.updateUserFails
          ? { data: { user: null }, error: { code: "unexpected_failure", status: 500 } }
          : { data: { user: {} }, error: null })),
        getUserById: vi.fn(async (id: string) => ({
          data: {
            user: {
              id,
              email: "ana@example.com",
              app_metadata: input.existingGuest
                ? { created_via: "guest_checkout" }
                : { provider: "email", ...(input.paidReset ? { guest_password_reset_at: "2026-10-16T00:00:00.000Z" } : {}) },
              email_confirmed_at: (input.existingGuest && !input.existingGuest.confirmed) || input.existingUnconfirmed
                ? null
                : "2026-10-01T00:00:00.000Z",
            },
          },
          error: null,
        })),
      },
    },
  };
}

const validBody = {
  courseId: "course",
  name: "Ana Prado",
  email: "  Ana@Example.com ",
  acceptTerms: true,
  captchaToken: "turnstile-token",
};

function guestRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/payments/guest-checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-real-ip": "203.0.113.7", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

// null: Turnstile answered without a hostname.
function turnstileAnswers(success: boolean, hostname: string | null = "skillset.test") {
  mocks.fetch.mockImplementation(async () => new Response(JSON.stringify({ success, hostname })));
}

// Access e-mails handed to Resend.
function accessEmails(): Array<{ to: string[]; subject: string; text: string }> {
  return mocks.fetch.mock.calls
    .filter(([url]) => String(url) === "https://api.resend.com/emails")
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

const openLock = { action: "reuse", checkout_url: "https://checkout.example/open" };

describe("guest checkout", () => {
  let admin: ReturnType<typeof createAdmin>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site-key");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "turnstile-secret");
    vi.stubEnv("GUEST_CHECKOUT_COOKIE_SECRET", "cookie-secret");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubGlobal("fetch", mocks.fetch);
    turnstileAnswers(true);
    mocks.subscriptionInterval.mockReturnValue(null);
    admin = createAdmin();
    mocks.getAdmin.mockImplementation(() => admin);
    mocks.getCourseRow.mockResolvedValue({
      id: "course",
      owner_id: "teacher",
      title: "Clinical Foundations",
      summary: "A course",
      status: "published",
      payment_type: "one_time",
      price_amount_minor: 12_000,
      currency: "USD",
      installments_enabled: false,
      installments_max: null,
      cover_image_url: null,
    });
    mocks.getUserRow.mockImplementation(async (id: string) => id === "teacher"
      ? {
          uid: "teacher",
          current_plan_id: "professional",
          stripe_connected_account_id: "acct_teacher",
          stripe_connect_charges_enabled: true,
          stripe_connect_payouts_enabled: true,
        }
      : { uid: id, email: "ana@example.com" });
    mocks.loadOffers.mockResolvedValue([]);
    mocks.normalizePrice.mockImplementation(
      (_course: unknown, _offers: unknown, selection: { offerId?: string; priceId?: string }) => ({
        amountMinor: 12_000,
        currency: "usd",
        paymentType: "one_time",
        source: selection.offerId ? "offer" : "legacy",
        offerId: selection.offerId,
        priceId: selection.priceId,
      }),
    );
    mocks.createSession.mockResolvedValue({ id: "cs_1", url: "https://checkout.example/cs_1" });
    mocks.getStripe.mockReturnValue({
      checkout: { sessions: { create: mocks.createSession, expire: mocks.expireSession, retrieve: mocks.retrieveSession } },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    ["the flag is off", "NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "false"],
    ["the Turnstile secret is missing", "TURNSTILE_SECRET_KEY", ""],
    ["the Turnstile site key is missing", "NEXT_PUBLIC_TURNSTILE_SITE_KEY", ""],
    ["the cookie secret is missing", "GUEST_CHECKOUT_COOKIE_SECRET", ""],
    ["there is no e-mail provider", "RESEND_API_KEY", ""],
  ])("is off (404) when %s", async (_label, name, value) => {
    vi.stubEnv(name, value);

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe("guest_checkout_disabled");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("answers like the feature is off when the request comes through a creator's own domain", async () => {
    const response = await POST(new NextRequest("https://cursos.criador.example/api/payments/guest-checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validBody),
    }));

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe("guest_checkout_disabled");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it.each([
    ["terms not accepted", { ...validBody, acceptTerms: false }],
    ["terms as a string", { ...validBody, acceptTerms: "true" }],
    ["empty name", { ...validBody, name: "   " }],
    ["name over 80", { ...validBody, name: "a".repeat(81) }],
    ["bad email", { ...validBody, email: "ana@example" }],
    ["email over 254", { ...validBody, email: `${"a".repeat(250)}@example.com` }],
    ["no captcha", { ...validBody, captchaToken: "" }],
    ["no course", { ...validBody, courseId: "" }],
    ["not an object", "[1]"],
    ["not JSON", "{"],
  ])("rejects %s before any check or account", async (_label, body) => {
    const response = await POST(guestRequest(body));

    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("invalid_request");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(admin.rpc).not.toHaveBeenCalled();
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("verifies the Turnstile token server-side and stops when it fails", async () => {
    turnstileAnswers(false);

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("captcha_failed");
    const [url, init] = mocks.fetch.mock.calls[0];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const form = init.body as URLSearchParams;
    expect(form.get("secret")).toBe("turnstile-secret");
    expect(form.get("response")).toBe("turnstile-token");
    expect(form.get("remoteip")).toBe("203.0.113.7");
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["another site", "evil.example"],
    ["no hostname", null],
  ])("refuses a Turnstile token solved on %s", async (_label, hostname) => {
    turnstileAnswers(true, hostname);

    const response = await POST(guestRequest(validBody));

    expect((await response.json()).code).toBe("captcha_failed");
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("takes a token solved on the www host of this app", async () => {
    turnstileAnswers(true, "www.skillset.test");

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
  });

  it("treats an unreachable Turnstile as a failed check", async () => {
    mocks.fetch.mockRejectedValue(new Error("network down"));

    const response = await POST(guestRequest(validBody));

    expect((await response.json()).code).toBe("captcha_failed");
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("limits per IP before calling Turnstile", async () => {
    admin = createAdmin({ rateLimited: "guest_checkout_ip_" });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(429);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("limits per e-mail, keyed by a hash and never the address", async () => {
    admin = createAdmin({ rateLimited: "guest_checkout_email_" });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(429);
    const keys = admin.rpc.mock.calls
      .filter(([name]) => name === "enforce_rate_limit")
      .map(([, params]) => String(params.p_key));
    expect(keys.some((key) => key.includes("ana"))).toBe(false);
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("counts no platform-wide ceiling for a purchase that goes to Stripe (it sends no e-mail)", async () => {
    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    const keys = admin.rpc.mock.calls
      .filter(([name]) => name === "enforce_rate_limit")
      .map(([, params]) => String(params.p_key));
    expect(keys.some((key) => key.startsWith("guest_checkout_ip_"))).toBe(true);
    expect(keys.some((key) => key.startsWith("guest_checkout_email_"))).toBe(true);
    expect(keys.filter((key) => key.endsWith("_global"))).toEqual([]);
  });

  it("fails closed when the limiter itself is down", async () => {
    admin = createAdmin({ rateLimitDown: true });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(500);
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("answers an address that cannot take an account like a course that cannot be bought", async () => {
    admin = createAdmin({ createUserFails: true });
    const refused = await POST(guestRequest(validBody));

    mocks.getCourseRow.mockResolvedValue({ id: "course", owner_id: "teacher", status: "draft" });
    const unsellable = await POST(guestRequest(validBody));

    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual(await unsellable.json());
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("asks a buyer with a throwaway address for a permanent one", async () => {
    admin = createAdmin({ createUserFails: true, disposableEmail: true });
    const response = await POST(guestRequest(validBody));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("disposable_email");
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["without the course", {}],
    ["already enrolled", { enrollment: { status: "active" } }],
  ])("answers a suspended account %s like a course that cannot be bought", async (_label, extra) => {
    admin = createAdmin({ existingUserId: "existing-user", blocked: true, ...extra });
    const refused = await POST(guestRequest(validBody));

    mocks.getCourseRow.mockResolvedValue({ id: "course", owner_id: "teacher", status: "draft" });
    const unsellable = await POST(guestRequest(validBody));

    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual(await unsellable.json());
    expect(admin.rpc).toHaveBeenCalledWith("guest_buyer_account_blocked", { p_uid: "existing-user" });
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it("makes no account for a course that does not exist", async () => {
    mocks.getCourseRow.mockResolvedValue(null);

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(404);
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("creates a new account silently, records the terms, and opens the session for it", async () => {
    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "https://checkout.example/cs_1" });
    expect(admin.auth.admin.createUser).toHaveBeenCalledWith({
      email: "ana@example.com",
      email_confirm: false,
      user_metadata: { name: "Ana Prado", locale: "en", created_via: "guest_checkout" },
      app_metadata: { created_via: "guest_checkout" },
    });
    expect(admin.usersUpdates).toEqual([
      expect.objectContaining({
        terms_version: "2026-12-10",
        privacy_version: "2026-12-10",
        terms_accepted_at: expect.any(String),
        privacy_accepted_at: expect.any(String),
      }),
    ]);
    const [params] = mocks.createSession.mock.calls[0];
    expect(params.client_reference_id).toBe("new-user");
    expect(params.metadata.userId).toBe("new-user");
    expect(params.customer_email).toBe("ana@example.com");
    expect(params.success_url).toBe("https://skillset.test/checkout/thanks?course=course");
    expect(admin.orderInserts[0]).toMatchObject({ user_id: "new-user", course_id: "course", status: "pending" });
    // Nothing is sent, and nobody is signed in, before payment.
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();

    const cookie = response.cookies.get(GUEST_CHECKOUT_COOKIE);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("lax");
    expect(decodeGuestCheckoutCookie(cookie?.value)).toEqual({ email: "ana@example.com", courseId: "course" });
  });

  it("uses an existing account as is: no new account, no terms written, no sign-in", async () => {
    admin = createAdmin({ existingUserId: "existing-user" });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(admin.rpc).toHaveBeenCalledWith("find_auth_user_id_by_email", { p_email: "ana@example.com" });
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
    expect(admin.usersUpdates).toEqual([]);
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(mocks.createSession.mock.calls[0][0].client_reference_id).toBe("existing-user");
  });

  it("records the terms on an unfinished guest account (unconfirmed, none on record)", async () => {
    admin = createAdmin({ existingUserId: "existing-user", existingGuest: {} });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(admin.usersUpdates).toEqual([
      expect.objectContaining({ terms_version: "2026-12-10", privacy_version: "2026-12-10" }),
    ]);
    expect(admin.auth.admin.createUser).not.toHaveBeenCalled();
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
  });

  it("stops with a retryable error, before Stripe, when those terms cannot be recorded", async () => {
    admin = createAdmin({ existingUserId: "existing-user", existingGuest: {}, termsFail: true });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Something went wrong. Please try again." });
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(admin.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it.each([
    ["an unconfirmed account made some other way (nothing is paid yet)", { existingUserId: "existing-user", existingUnconfirmed: true }],
    ["a confirmed account", { existingUserId: "existing-user" }],
    ["a guest checkout account", { existingUserId: "existing-user", existingGuest: {} }],
  ])("never touches the password of %s when the checkout opens", async (_label, input) => {
    admin = createAdmin(input);

    await POST(guestRequest(validBody));

    expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it.each([
    ["confirmed its e-mail", { confirmed: true }],
    ["already has terms", { terms: true }],
  ])("leaves a guest account that %s untouched", async (_label, existingGuest) => {
    admin = createAdmin({ existingUserId: "existing-user", existingGuest });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(admin.usersUpdates).toEqual([]);
  });

  it("takes the account that won a creation race, without writing its terms", async () => {
    admin = createAdmin({ createUserFails: true, racedUserId: "raced-user" });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(admin.usersUpdates).toEqual([]);
    expect(mocks.createSession.mock.calls[0][0].client_reference_id).toBe("raced-user");
  });

  it("records the terms on the race winner's guest account when it has none yet", async () => {
    admin = createAdmin({ createUserFails: true, racedUserId: "raced-user", existingGuest: {} });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(admin.usersUpdates).toEqual([
      expect.objectContaining({ terms_version: "2026-12-10", privacy_version: "2026-12-10" }),
    ]);
    expect(mocks.createSession.mock.calls[0][0].client_reference_id).toBe("raced-user");
  });

  it("removes the new account when the purchase cannot go ahead, answering exactly the same", async () => {
    // The creator's Stripe account is not ready: the shared builder refuses.
    mocks.getUserRow.mockImplementation(async (id: string) => id === "teacher"
      ? { uid: "teacher", current_plan_id: "professional", stripe_connected_account_id: "acct_teacher", stripe_connect_charges_enabled: false, stripe_connect_payouts_enabled: false }
      : { uid: id, email: "ana@example.com" });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "This teacher must finish Stripe onboarding before paid checkout opens.",
    });
    expect(admin.auth.admin.deleteUser).toHaveBeenCalledWith("new-user");
    expect(admin.usersDeletes).toEqual(["users"]);
    expect(response.cookies.get(GUEST_CHECKOUT_COOKIE)).toBeUndefined();
  });

  it("keeps the new account when a sibling checkout already holds it", async () => {
    admin = createAdmin({ siblingLock: true });
    mocks.getUserRow.mockImplementation(async (id: string) => id === "teacher"
      ? { uid: "teacher", current_plan_id: "professional", stripe_connected_account_id: "acct_teacher", stripe_connect_charges_enabled: false, stripe_connect_payouts_enabled: false }
      : { uid: id, email: "ana@example.com" });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(400);
    expect(admin.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it("never removes the new account on a 409: a sibling request may be paying with it", async () => {
    // Double submit: this request created the account, the other one holds the lock.
    admin = createAdmin({ lockReply: { action: "wait", checkout_url: null } });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(409);
    expect(admin.auth.admin.createUser).toHaveBeenCalledTimes(1);
    expect(admin.auth.admin.deleteUser).not.toHaveBeenCalled();
    expect(admin.usersDeletes).toEqual([]);
  });

  it("keeps an existing account when its purchase cannot go ahead", async () => {
    admin = createAdmin({ existingUserId: "existing-user" });
    mocks.getUserRow.mockImplementation(async (id: string) => id === "teacher"
      ? { uid: "teacher", current_plan_id: "professional", stripe_connected_account_id: null }
      : { uid: id, email: "ana@example.com" });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(400);
    expect(admin.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it("removes the new account when its terms cannot be recorded", async () => {
    admin = createAdmin({ termsFail: true });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(500);
    expect(admin.auth.admin.deleteUser).toHaveBeenCalledWith("new-user");
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it.each(["active", "completed"])("sends the access link and opens no session when the account is already %s", async (status) => {
    admin = createAdmin({ existingUserId: "existing-user", enrollment: { status } });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "access_link_sent" });
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(admin.orderInserts).toEqual([]);
    // A confirmed account is not touched.
    expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(admin.auth.admin.generateLink).toHaveBeenCalledWith({ type: "magiclink", email: "ana@example.com" });
    expect(accessEmails()).toHaveLength(1);
    expect(accessEmails()[0].to).toEqual(["ana@example.com"]);
    expect(accessEmails()[0].text).toContain("https://skillset.test/auth/confirm?token_hash=hash-1&type=email&next=%2Flearn%2Fcourses%2Fcourse&pass=");
  });

  it("gives an unconfirmed account made some other way that holds the course a new random password before the link", async () => {
    admin = createAdmin({ existingUserId: "existing-user", existingUnconfirmed: true, enrollment: { status: "active" } });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "access_link_sent" });
    expect(admin.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
    const [id, attributes] = admin.auth.admin.updateUserById.mock.calls[0];
    expect(id).toBe("existing-user");
    expect(String(attributes.password)).toMatch(/^[A-Za-z0-9_-]{43}aA1!$/);
    expect(attributes.app_metadata).toEqual({ guest_password_reset_at: expect.any(String) });
    expect(admin.auth.admin.updateUserById.mock.invocationCallOrder[0])
      .toBeLessThan(admin.auth.admin.generateLink.mock.invocationCallOrder[0]);
  });

  it("sends no link, answers retryable and alerts with ids when that password cannot be replaced", async () => {
    admin = createAdmin({ existingUserId: "existing-user", existingUnconfirmed: true, enrollment: { status: "active" }, updateUserFails: true });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The link could not be sent. Please try again.", code: "send_failed" });
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
      event: "guest_checkout.guest_sign_in_link_failed",
      context: { courseId: "course", userId: "existing-user", result: "password_not_replaced" },
    }));
    expect(JSON.stringify(mocks.notifyOps.mock.calls)).not.toContain("ana@example.com");
  });

  it("does not touch a guest checkout account that holds the course", async () => {
    admin = createAdmin({ existingUserId: "existing-user", existingGuest: {}, enrollment: { status: "active" } });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an enrollment", { enrollment: { status: "active" } }],
    ["a subscription", { subscription: { id: "sub", status: "active" } }],
  ])("answers a retryable error, not 'sent', when the link for %s cannot be sent", async (label, extra) => {
    if (label === "a subscription") mocks.subscriptionInterval.mockReturnValue("month");
    admin = createAdmin({ existingUserId: "existing-user", signInLinkFails: true, ...extra });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The link could not be sent. Please try again.", code: "send_failed" });
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("answers 429 and sends nothing for an existing course holder when the shared Auth e-mail ceiling is reached", async () => {
    admin = createAdmin({ existingUserId: "existing-user", enrollment: { status: "active" }, rateLimited: "guest_auth_email_global" });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(429);
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("sends the access link when the account already has a subscription to the course (409)", async () => {
    mocks.subscriptionInterval.mockReturnValue("month");
    admin = createAdmin({ existingUserId: "existing-user", subscription: { id: "sub", status: "active" } });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "access_link_sent" });
    expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1);
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["a checkout already starting", { action: "wait", checkout_url: null }],
    ["a checkout open for another offer", { action: "reuse", checkout_url: "https://checkout.example/open" }],
  ])("answers one neutral 'payment in progress', with no e-mail, for %s", async (_label, lockReply) => {
    admin = createAdmin({ existingUserId: "existing-user", lockReply });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "You have a payment in progress for this course. Finish it or try again in a few minutes.",
      code: "checkout_pending",
    });
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("never hands another browser the open checkout: it closes that one and opens a new page", async () => {
    // Someone types a buyer's address while that buyer's Stripe page is open.
    admin = createAdmin({ existingUserId: "existing-user", openOrder: true, lockReplies: [openLock, { action: "claim", checkout_url: null }] });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "https://checkout.example/cs_1" });
    expect(mocks.expireSession).toHaveBeenCalledExactlyOnceWith("cs_open", {}, { stripeAccount: "acct_teacher" });
    // Coupon, lock and order of the old page close together, not at the webhook.
    expect(admin.rpc).toHaveBeenCalledWith("close_unpaid_course_order", {
      p_order_id: "open-order", p_session_id: "cs_open", p_status: "cancelled", p_connected_account_id: "acct_teacher",
    });
    // Closed before the new one exists: never two payable pages.
    expect(mocks.expireSession.mock.invocationCallOrder[0]).toBeLessThan(mocks.createSession.mock.invocationCallOrder[0]);
  });

  it("opens nothing new when Stripe cannot close the open page (it may be getting paid)", async () => {
    mocks.expireSession.mockRejectedValueOnce(new Error("already complete"));
    mocks.retrieveSession.mockResolvedValueOnce({ status: "complete" });
    admin = createAdmin({ existingUserId: "existing-user", openOrder: true, lockReply: openLock });

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("checkout_pending");
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("replaces a page that already expired while its webhook is on the way", async () => {
    mocks.expireSession.mockRejectedValueOnce(new Error("already expired"));
    mocks.retrieveSession.mockResolvedValueOnce({ status: "expired" });
    admin = createAdmin({ existingUserId: "existing-user", openOrder: true, lockReplies: [openLock, { action: "claim", checkout_url: null }] });

    expect((await POST(guestRequest(validBody))).status).toBe(200);
  });

  it("opens nothing new when the old order turns out to be settling", async () => {
    admin = createAdmin({ existingUserId: "existing-user", openOrder: true, lockReply: openLock, closeAnswer: "settling" });

    expect((await POST(guestRequest(validBody))).status).toBe(409);
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("stops someone who keeps closing a buyer's page from another browser", async () => {
    admin = createAdmin({ existingUserId: "existing-user", openOrder: true, lockReply: openLock, rateLimited: "checkout_replace_" });

    expect((await POST(guestRequest(validBody))).status).toBe(429);
    expect(mocks.expireSession).not.toHaveBeenCalled();
  });

  it("does not hand back the full-price page when the buyer returns with a different amount", async () => {
    admin = createAdmin({ existingUserId: "existing-user", openOrder: true, openOrderAmount: 9_000, lockReplies: [openLock, { action: "claim", checkout_url: null }] });
    const cookie = encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" });

    const response = await POST(guestRequest(validBody, { cookie: `${GUEST_CHECKOUT_COOKIE}=${cookie}` }));

    expect(await response.json()).toEqual({ url: "https://checkout.example/cs_1" });
    expect(mocks.expireSession).toHaveBeenCalledTimes(1);
  });

  it("gives the same browser its own open checkout back", async () => {
    admin = createAdmin({ existingUserId: "existing-user", openOrder: true, lockReply: { action: "reuse", checkout_url: "https://checkout.example/open" } });
    const cookie = encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" });

    const response = await POST(guestRequest(validBody, { cookie: `${GUEST_CHECKOUT_COOKIE}=${cookie}` }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "https://checkout.example/open" });
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("answers the same way for the course owner's own e-mail", async () => {
    admin = createAdmin({ existingUserId: "teacher" });

    const response = await POST(guestRequest(validBody));

    expect(await response.json()).toEqual({ status: "access_link_sent" });
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("marks a subscription checkout as guest on the session and on the subscription", async () => {
    mocks.subscriptionInterval.mockReturnValue("month");

    const response = await POST(guestRequest(validBody));

    expect(response.status).toBe(200);
    const [params] = mocks.createSession.mock.calls[0];
    expect(params.mode).toBe("subscription");
    expect(params.metadata.checkout_origin).toBe("guest");
    expect(params.subscription_data.metadata.checkout_origin).toBe("guest");
  });

  it.each([null, "month", "year"])(
    "preserves the guest offer on the %s checkout return without exposing identity",
    async (interval) => {
      mocks.subscriptionInterval.mockReturnValue(interval);
      const response = await POST(guestRequest({
        ...validBody, offerId: "offer-guest", priceId: "price-guest",
      }));
      expect(response.status).toBe(200);
      const [params, options] = mocks.createSession.mock.calls[0];
      const cancel = new URL(params.cancel_url);
      expect(cancel.origin).toBe("https://skillset.test");
      expect(cancel.pathname).toBe("/courses/course/checkout");
      expect(Object.fromEntries(cancel.searchParams)).toEqual({
        checkout: "cancelled", offerId: "offer-guest", priceId: "price-guest",
      });
      expect(params.success_url).toBe("https://skillset.test/checkout/thanks?course=course");
      expect(params.mode).toBe(interval ? "subscription" : "payment");
      expect(params.metadata.checkout_origin).toBe("guest");
      expect(options.stripeAccount).toBe("acct_teacher");
    },
  );

  it("opens the same Stripe session as the signed-in route for the same course and offer", async () => {
    const offer = { offerId: "offer-1", priceId: "price-1" };
    admin = createAdmin({ existingUserId: "buyer" });
    await POST(guestRequest({ ...validBody, ...offer, email: "ana@example.com" }));
    mocks.requireUserId.mockResolvedValue("buyer");
    await signedInPOST(new Request("http://localhost/api/payments/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ courseId: "course", ...offer }),
    }));

    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    // Per-attempt values (order id, expiry), the return page and the origin
    // marker differ by design; nothing else (amount, fee, Connect account).
    type SessionParams = {
      success_url?: string;
      expires_at?: number;
      metadata: Record<string, string>;
      payment_intent_data: { metadata: Record<string, string> };
    };
    const normalize = ([params, options]: [SessionParams, { stripeAccount?: string }]) => {
      const copy = structuredClone(params);
      delete copy.success_url;
      delete copy.expires_at;
      delete copy.metadata.orderId;
      delete copy.metadata.checkout_origin;
      delete copy.payment_intent_data.metadata.orderId;
      return { params: copy, stripeAccount: options.stripeAccount };
    };
    const [guestCall, signedInCall] = mocks.createSession.mock.calls as [SessionParams, { stripeAccount?: string }][];
    expect(guestCall[0].metadata.checkout_origin).toBe("guest");
    expect(signedInCall[0].metadata).not.toHaveProperty("checkout_origin");
    expect(guestCall[0].payment_intent_data.metadata).not.toHaveProperty("checkout_origin");
    const [guest, signedIn] = [guestCall, signedInCall].map(normalize);
    expect(guest).toEqual(signedIn);
    expect(guest.params.metadata).toMatchObject({ userId: "buyer", offerId: "offer-1", priceId: "price-1", teacherId: "teacher" });
    expect(guest.stripeAccount).toBe("acct_teacher");
    expect(mocks.createSession.mock.calls[1][0].success_url)
      .toBe("https://skillset.test/learn/courses/course?checkout=success");
  });
});

describe("guest checkout access link (thank-you page)", () => {
  let admin: ReturnType<typeof createAdmin>;

  function linkRequest(cookie?: string) {
    return new NextRequest("http://localhost/api/payments/guest-checkout/access-link", {
      method: "POST",
      headers: { "x-real-ip": "203.0.113.7", ...(cookie ? { cookie: `${GUEST_CHECKOUT_COOKIE}=${cookie}` } : {}) },
    });
  }

  // The webhook already unlocked the course for this account.
  const paid = { existingUserId: "buyer-1", enrollment: { status: "active" } };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site-key");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "turnstile-secret");
    vi.stubEnv("GUEST_CHECKOUT_COOKIE_SECRET", "cookie-secret");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubGlobal("fetch", mocks.fetch);
    mocks.fetch.mockImplementation(async () => new Response("{}"));
    admin = createAdmin(paid);
    mocks.getAdmin.mockImplementation(() => admin);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("sends the link to the address in the signed cookie", async () => {
    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(200);
    expect(admin.auth.admin.generateLink).toHaveBeenCalledWith({ type: "magiclink", email: "ana@example.com" });
    expect(accessEmails()).toHaveLength(1);
    expect(accessEmails()[0].to).toEqual(["ana@example.com"]);
    expect(accessEmails()[0].text).toContain("https://skillset.test/auth/confirm?token_hash=hash-1&type=email&next=%2Flearn%2Fcourses%2Fcourse&pass=");
  });

  // Built inside the test, once the secret is in the environment.
  it.each([
    ["no cookie", (): string | undefined => undefined],
    ["a cookie whose address was swapped", () => {
      const signature = encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" }).split(".")[1];
      const swapped = Buffer.from(JSON.stringify({ e: "other@example.com", c: "course", x: Date.now() + 60_000 })).toString("base64url");
      return `${swapped}.${signature}`;
    }],
    ["an expired cookie", () => encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" }, Date.now() - 3 * 60 * 60 * 1000)],
  ])("sends nothing with %s", async (_label, cookie) => {
    const response = await accessLinkPOST(linkRequest(cookie()));

    expect(response.status).toBe(404);
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it.each([
    ["the course is not unlocked yet", { existingUserId: "buyer-1", enrollment: null }],
    ["no account has the address yet", { existingUserId: null }],
  ])("answers 'payment pending' and sends nothing while %s", async (_label, input) => {
    admin = createAdmin(input);

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Your payment is still being confirmed. Your link will be sent as soon as it is.",
      code: "payment_pending",
    });
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it("with the course unlocked, gives an unmarked unconfirmed account made some other way a new password, then the link", async () => {
    admin = createAdmin({ ...paid, existingUnconfirmed: true });

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(200);
    expect(admin.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
    expect(admin.auth.admin.updateUserById.mock.invocationCallOrder[0])
      .toBeLessThan(admin.auth.admin.generateLink.mock.invocationCallOrder[0]);
  });

  it("does not replace the password again once the paid sale marked the account", async () => {
    admin = createAdmin({ ...paid, existingUnconfirmed: true, paidReset: true });

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(200);
    expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1);
  });

  it("sends no link, answers retryable and alerts when that password cannot be replaced", async () => {
    admin = createAdmin({ ...paid, existingUnconfirmed: true, updateUserFails: true });

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(502);
    expect((await response.json()).code).toBe("send_failed");
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
      event: "guest_checkout.guest_sign_in_link_failed",
      context: { courseId: "course", userId: "buyer-1", result: "password_not_replaced" },
    }));
  });

  it.each([
    ["a confirmed account", {}],
    ["a guest checkout account", { existingGuest: {} }],
  ])("does not touch %s on resend", async (_label, extra) => {
    admin = createAdmin({ ...paid, ...extra });

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(200);
    expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it("stops at the shared Auth e-mail ceiling, counted right before the send", async () => {
    admin = createAdmin({ ...paid, rateLimited: "guest_auth_email_global" });

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(429);
    expect(admin.rpc).toHaveBeenCalledWith("enforce_rate_limit", {
      p_key: "guest_auth_email_global",
      p_limit: 200,
      p_window_ms: 3_600_000,
    });
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it("sends nothing when the limiter is down", async () => {
    admin = createAdmin({ ...paid, rateLimitDown: true });

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(500);
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it("is rate limited per e-mail", async () => {
    admin = createAdmin({ ...paid, rateLimited: "guest_access_link_email_" });

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(429);
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  describe("with the pass from the purchase e-mail", () => {
    const passRequest = (pass: string | null, cookie?: string) => new NextRequest("http://localhost/api/payments/guest-checkout/access-link", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: [pass ? `${GUEST_ACCESS_COOKIE}=${pass}` : "", cookie ? `${GUEST_CHECKOUT_COOKIE}=${cookie}` : ""].filter(Boolean).join("; "),
      },
      body: JSON.stringify({ from: "email" }),
    });

    it("still works with guest checkout switched off: the sale is already paid", async () => {
      vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "");
      const response = await accessLinkPOST(passRequest(encodeGuestAccessPass({ userId: "buyer-1", courseId: "course" })));

      expect(response.status).toBe(200);
      expect(accessEmails()).toHaveLength(1);
    });

    it("sends nothing to a suspended account", async () => {
      admin = createAdmin({ ...paid, blocked: true });
      const response = await accessLinkPOST(passRequest(encodeGuestAccessPass({ userId: "buyer-1", courseId: "course" })));

      expect(response.status).toBe(403);
      expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    });

    it("sends a new link to the account's own address, on a browser with no cookie", async () => {
      const response = await accessLinkPOST(passRequest(encodeGuestAccessPass({ userId: "buyer-1", courseId: "course" })));

      expect(response.status).toBe(200);
      expect(accessEmails()).toHaveLength(1);
      expect(accessEmails()[0].to).toEqual(["ana@example.com"]);
      expect(accessEmails()[0].subject).toBe("Your access link: Course");
    });

    it("sends nothing for a forged pass, even with a valid checkout cookie", async () => {
      const [, signature] = encodeGuestAccessPass({ userId: "buyer-1", courseId: "course" })!.split(".");
      const forged = `${Buffer.from(JSON.stringify({ u: "someone-else", c: "course" })).toString("base64url")}.${signature}`;
      const response = await accessLinkPOST(passRequest(forged, encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

      expect(response.status).toBe(404);
      expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    });

    it("does not accept the thank-you cookie's signature as a pass", async () => {
      const response = await accessLinkPOST(passRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

      expect(response.status).toBe(404);
    });

    it("sends nothing once the purchase was refunded", async () => {
      admin = createAdmin({ ...paid, enrollment: { status: "refunded" } });
      const response = await accessLinkPOST(passRequest(encodeGuestAccessPass({ userId: "buyer-1", courseId: "course" })));

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("no_access");
      expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    });

    it("is rate limited per e-mail", async () => {
      admin = createAdmin({ ...paid, rateLimited: "guest_access_link_email_" });
      const response = await accessLinkPOST(passRequest(encodeGuestAccessPass({ userId: "buyer-1", courseId: "course" })));

      expect(response.status).toBe(429);
      expect(accessEmails()).toHaveLength(0);
    });
  });

  it("sends nothing when the link came back for another account", async () => {
    admin = createAdmin({ ...paid, linkUserId: "someone-else" });
    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(502);
    expect(accessEmails()).toHaveLength(0);
  });

  it.each([["Resend refuses it", "re_test"], ["there is no Resend key", ""]])("never says 'sent' when %s", async (_label, key) => {
    vi.stubEnv("RESEND_API_KEY", key);
    mocks.fetch.mockImplementation(async () => new Response("{}", { status: 503 }));
    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(502);
  });

  it("is off with the flag off", async () => {
    vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "");

    const response = await accessLinkPOST(linkRequest(encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" })));

    expect(response.status).toBe(404);
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it("is off on a creator's own domain", async () => {
    const cookie = encodeGuestCheckoutCookie({ email: "ana@example.com", courseId: "course" });
    const response = await accessLinkPOST(new NextRequest("https://cursos.criador.example/api/payments/guest-checkout/access-link", {
      method: "POST",
      headers: { cookie: `${GUEST_CHECKOUT_COOKIE}=${cookie}` },
    }));

    expect(response.status).toBe(404);
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });
});
