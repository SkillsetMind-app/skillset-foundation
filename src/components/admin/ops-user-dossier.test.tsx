import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OpsUserDossierPanel } from "@/components/admin/ops-user-dossier";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import type { OpsUserDossier } from "@/lib/data/ops-users";
import { getDictionary, translate } from "@/lib/i18n/dictionaries";
import { wholeText } from "@/components/shared/amounts-test-helpers";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/data/ops-users", () => ({ getOpsUserDossier: mocks.get }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/ops/users/u-2",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/components/admin/account-control-dialog", () => ({
  AccountControlDialog: ({ onClose }: { onClose: () => void }) => <button type="button" onClick={onClose}>close control</button>,
}));

const en = (key: string) => translate(getDictionary("en"), key);

function dossier(overrides: Partial<OpsUserDossier> = {}): OpsUserDossier {
  return {
    identity: {
      uid: "u-2", email: "target@example.test", display_name: "Dossier Target", username: null, photo_url: null,
      roles: ["student", "teacher"], created_at: "2026-09-01T00:00:00Z", last_login_at: null, is_self: false,
    },
    onboarding: {
      path: "teacher", completed: true, completed_at: "2026-09-01T00:00:00Z",
      answers: { profession: "Coach", alreadySold: "yes", primaryGoal: ["Business", "Wellness"] },
      goals: null, credentials: null, bio: null, phone_number: "+1 555 0100", timezone: "America/New_York",
      marketing_consent: false, terms_accepted_at: "2026-09-01T00:00:00Z", terms_version: "2026-07",
      privacy_accepted_at: null, privacy_version: null, teacher_terms_accepted_at: null, teacher_terms_version: null,
    },
    access: {
      email_confirmed_at: "2026-09-01T00:00:00Z", last_sign_in_at: null, providers: ["email"], verified_factors: 0,
      sessions_since_cutoff: 1, suspended: true, blocked_email: "target@example.test", sessions_revoked_before: "2026-09-10T00:00:00Z",
    },
    learning: { enrollments_by_status: {}, recent_enrollments: [], certificates: 0, course_subscriptions_by_status: {} },
    behavior: {
      last_activity_at: "2026-09-09T12:00:00Z", lessons_completed: 3, lessons_opened: 5, messages_sent: 1, wishlist: 0,
      points: 40, level: 1,
      last_30_days: { lessons_completed: 2, posts: 1, comments: 0, lesson_comments: 0, messages: 1 },
      advisor: { conversations: 0, messages: 0, last_used_at: null },
    },
    timeline: [{ kind: "course_created", at: "2026-09-02T10:00:00Z", label: "Dossier fixture" }],
    purchases: {
      orders: [{ status: "paid", currency: "USD", n: 2, amount_minor: 9700, refunded_minor: 4850 }],
      recent_orders: [], plan_subscription: null, stripe_customer_id: null,
    },
    creator: {
      verification_status: null, verification_case: null, activation_fee_paid_at: null, activation_waiver: null,
      connect: { account_id: null, status: null, charges_enabled: null, payouts_enabled: null },
      courses_by_status: { draft: 1 },
      courses: [{ id: "c-1", title: "Dossier fixture", slug: "c-1", status: "draft", enrollment_count: 0 }],
      sales: [],
    },
    community: { posts: 0, comments: 0, lesson_comments: 0, reports_filed: 0, reports_against_by_status: {} },
    support: { tickets_by_status: {}, recent_tickets: [] },
    privacy_requests: [{ id: "r-1", type: "account_deletion", status: "pending", requested_at: "2026-09-09T00:00:00Z", resolved_at: null }],
    audit: {
      on_user: [{ id: "a-1", action: "user.account_block", summary: "user.account_block", actor_email: "admin@example.test", reason: "Mass spam", created_at: "2026-09-10T00:00:00Z" }],
      by_user: [],
    },
    ...overrides,
  };
}

function panel(locale: "en" | "es" = "en") {
  return <I18nProvider initialLocale={locale}><OpsUserDossierPanel uid="u-2" /></I18nProvider>;
}

beforeEach(() => mocks.get.mockResolvedValue(dossier()));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("OpsUserDossierPanel", () => {
  it("shows the person, the status, the money in the right currency and the audit reason", async () => {
    render(panel());
    expect(await screen.findByRole("heading", { name: "Dossier Target" })).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledWith("u-2");
    expect(screen.getAllByText("Blocked").length).toBeGreaterThan(0);
    expect(screen.getByText(/\$97\.00/)).toBeInTheDocument();
    expect(screen.getByText(wholeText(/\$48\.50 refunded/))).toBeInTheDocument();
    expect(screen.getByText(/Mass spam/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to users" })).toHaveAttribute("href", "/ops?tab=users");
  });

  it("shows the sign-up answers, the behavior and the timeline", async () => {
    render(panel());
    await screen.findByRole("heading", { name: "Dossier Target" });
    expect(screen.getByText("Coach")).toBeInTheDocument();
    expect(screen.getByText(en("authFlow.onboarding.alreadySelling"))).toBeInTheDocument();
    expect(screen.getByText("Business, Wellness")).toBeInTheDocument();
    expect(screen.getAllByText("Not answered").length).toBeGreaterThan(0);
    expect(screen.getByText(en("authFlow.onboarding.teacherPath"))).toBeInTheDocument();
    expect(screen.getByText(/2 lessons completed · 1 posts/)).toBeInTheDocument();
    expect(screen.getByText(/Created a course · Dossier fixture/)).toBeInTheDocument();
  });

  it("opens with access and purchases, leaves sign-up at the end and does not repeat status or label", async () => {
    render(panel());
    await screen.findByRole("heading", { name: "Dossier Target" });
    const section = (key: string) => en(`platform.ops.userDossier.sections.${key}`);
    const titles = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(titles.slice(0, 2)).toEqual([section("access"), section("purchases")]);
    expect(titles.at(-1)).toBe(section("onboarding"));
    // The status lives only in the header; the timeline does not repeat the title as a label.
    expect(screen.queryByText(en("platform.ops.userDossier.fields.accountStatus"))).toBeNull();
    expect(screen.getAllByText(section("timeline"))).toHaveLength(1);
    expect(screen.getAllByText(section("privacy"))).toHaveLength(1);
    // Raw codes become text: order type and audit action (I-10).
    expect(screen.getByText(/^Account deletion/)).toBeInTheDocument();
    expect(screen.getByText(/Access suspended and email blocked · admin@example\.test/)).toBeInTheDocument();
    expect(screen.queryByText(/account_deletion|user\.account_block/)).toBeNull();
  });

  // I-03: the person is the page title (a single h1), with "Person record" above
  // it, and a summary strip right below; the cards become h2.
  it("makes the name the h1, with the summary strip and the plan name", async () => {
    mocks.get.mockResolvedValue(dossier({
      purchases: { ...dossier().purchases, plan_subscription: { plan_id: "pro", status: "trialing", current_period_end: null, cancel_at_period_end: false } },
    }));
    render(panel());
    // While loading, the h1 is the generic one; it becomes the name when the record arrives.
    const h1 = await screen.findByRole("heading", { level: 1, name: "Dossier Target" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(h1.previousElementSibling).toHaveTextContent("Person record");
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
    const strip = screen.getByText("Level").closest("dl")!;
    const facts = [...strip.querySelectorAll("dt")].map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    const joined = new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date("2026-09-01T00:00:00Z"));
    expect(facts).toEqual([["Status", "Blocked"], ["Level", "Learner, Instructor"], ["Plan", "Pro"], ["Joined", joined]]);
    // Sign-in appears only once: it left the access card.
    expect(screen.getAllByText("Joined")).toHaveLength(1);
    // Purchases: the plan name, and the raw code only as a selectable detail (I-10).
    const raw = screen.getByText("pro");
    expect(raw).toHaveClass("select-all", "font-mono");
    expect(raw.parentElement).toHaveTextContent("Pro");
  });

  it.each([
    // A code no plan knows (legacy): it appears raw, with no extra line.
    ["price_legacy_1", "price_legacy_1"],
    // Subscription with no plan stored: "None", without breaking the record.
    [null, "None"],
  ])("plan %s: shows %s, without breaking", async (planId, shown) => {
    mocks.get.mockResolvedValue(dossier({
      purchases: { ...dossier().purchases, plan_subscription: { plan_id: planId, status: "active", current_period_end: null, cancel_at_period_end: null } },
    }));
    render(panel());
    await screen.findByRole("heading", { level: 1, name: "Dossier Target" });
    const strip = screen.getByText("Level").closest("dl")!;
    const plan = [...strip.querySelectorAll("dt")].find((term) => term.textContent === "Plan")!;
    expect(plan.nextElementSibling?.textContent).toBe(shown);
    // In the purchases card: the status stays, and there is no repeated raw detail.
    const purchases = screen.getByRole("heading", { level: 2, name: "Purchases" }).closest("section")!;
    expect(purchases.querySelector(".select-all")).toBeNull();
    expect(purchases).toHaveTextContent("Active");
    if (planId) expect(purchases).toHaveTextContent(planId);
  });

  it("while loading and on error, the h1 is the generic one", async () => {
    let fail!: (reason: unknown) => void;
    mocks.get.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    render(panel());
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Person record");
    fail(new Error("provider detail"));
    expect(await screen.findByRole("button", { name: en("authFlow.loading.retry") })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Person record");
  });

  it("does not leave an empty separator when an enrollment has no status", async () => {
    mocks.get.mockResolvedValue(dossier({
      learning: {
        enrollments_by_status: {}, certificates: 0, course_subscriptions_by_status: {},
        recent_enrollments: [{ id: "e-1", course_id: "c-9", course_title: "Stress Reset", status: null, source: null, progress_percent: 0, created_at: null }],
      },
    }));
    render(panel());
    const row = (await screen.findByText("Stress Reset")).closest("li")!;
    expect(row).toHaveTextContent("Stress Reset0%");
    expect(row.textContent).not.toContain("·  ·");
  });

  it("does not offer the account control on the user's own account", async () => {
    mocks.get.mockResolvedValue(dossier({ identity: { ...dossier().identity, is_self: true } }));
    render(panel());
    expect(await screen.findByText("This is your own account.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Account access" })).toBeDisabled();
  });

  it("a known refusal becomes the right text; anything else becomes an error with a retry, without leaking the detail", async () => {
    mocks.get.mockRejectedValueOnce({ message: "USER_DOSSIER_USER_MISSING" });
    render(panel());
    expect(await screen.findByText("This account no longer exists.")).toBeInTheDocument();
    cleanup();
    mocks.get.mockRejectedValueOnce({ message: "OPS_ADMIN_MFA_REQUIRED" });
    render(panel());
    expect(await screen.findByRole("link", { name: "Set up two-factor authentication" })).toHaveAttribute("href", "/account/security");
    cleanup();
    mocks.get.mockRejectedValueOnce(new Error("provider detail")).mockResolvedValueOnce(dossier());
    render(panel());
    fireEvent.click(await screen.findByRole("button", { name: en("authFlow.loading.retry") }));
    expect(await screen.findByRole("heading", { name: "Dossier Target" })).toBeInTheDocument();
    expect(screen.queryByText("provider detail")).toBeNull();
  });

  it("closing the account control reloads the dossier", async () => {
    render(panel());
    await screen.findByRole("heading", { name: "Dossier Target" });
    fireEvent.click(screen.getByRole("button", { name: "Account access" }));
    fireEvent.click(screen.getByRole("button", { name: "close control" }));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
  });

  it("speaks Spanish", async () => {
    render(panel("es"));
    expect(await screen.findByRole("heading", { name: "Dossier Target" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Respuestas del registro" })).toBeInTheDocument();
    expect(screen.getByText(/Creó un curso · Dossier fixture/)).toBeInTheDocument();
  });

  it("EN and ES have the same keys in the table and in the dossier", () => {
    const keys = (value: unknown, prefix = ""): string[] =>
      value && typeof value === "object"
        ? Object.entries(value).flatMap(([key, child]) => keys(child, `${prefix}${key}.`))
        : [prefix];
    type Ops = { platform: { ops: Record<string, unknown> } };
    for (const namespace of ["userTable", "userDossier"]) {
      const enKeys = keys((getDictionary("en") as unknown as Ops).platform.ops[namespace]).sort();
      const esKeys = keys((getDictionary("es") as unknown as Ops).platform.ops[namespace]).sort();
      expect(enKeys.length).toBeGreaterThan(0);
      expect(esKeys).toEqual(enKeys);
    }
  });
});
