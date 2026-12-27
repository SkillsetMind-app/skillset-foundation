import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDictionary, translate } from "@/lib/i18n/dictionaries";

const state = vi.hoisted(() => ({ pass: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "sm_guest_access" && state.pass ? { name, value: state.pass } : undefined) }),
}));
vi.mock("@/lib/i18n/server", () => ({
  getServerTranslation: async () => ({ locale: "en", t: (key: string) => translate(getDictionary("en"), key) }),
}));
vi.mock("@/components/i18n/i18n-provider", () => ({
  useTranslation: () => ({ locale: "en", t: (key: string) => translate(getDictionary("en"), key) }),
}));
vi.mock("@/components/site/checkout-header", () => ({ CheckoutHeader: () => null }));

import GuestAccessPage from "@/app/checkout/access/page";
import { encodeGuestAccessPass } from "@/lib/payments/server/guest-access-link";

const fetchMock = vi.fn();

async function open(pass?: string) {
  state.pass = pass;
  render(await GuestAccessPage());
}

describe("access page of a purchase", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // Guest checkout switched off: past buyers still get in.
    vi.stubEnv("NEXT_PUBLIC_GUEST_CHECKOUT_ENABLED", "");
    vi.stubEnv("GUEST_CHECKOUT_COOKIE_SECRET", "cookie-secret");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends nothing on load, and a new link on click", async () => {
    const pass = encodeGuestAccessPass({ userId: "buyer-1", courseId: "course_1" })!;
    fetchMock.mockResolvedValue(new Response("{}"));
    await open(pass);
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Send me a new link" }));

    expect(await screen.findByText(/^We sent your access link to your account's email\./)).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/payments/guest-checkout/access-link");
    expect(JSON.parse(init.body)).toEqual({ from: "email" });
  });

  it("says the access ended after a refund", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: "no_access" }), { status: 403 }));
    await open(encodeGuestAccessPass({ userId: "buyer-1", courseId: "course_1" })!);
    fireEvent.click(screen.getByRole("button", { name: "Send me a new link" }));
    expect(await screen.findByText(/no longer opens the course/)).toBeInTheDocument();
  });

  it("does not blame the purchase for any other refusal", async () => {
    fetchMock.mockResolvedValue(new Response("Forbidden", { status: 403 }));
    await open(encodeGuestAccessPass({ userId: "buyer-1", courseId: "course_1" })!);
    fireEvent.click(screen.getByRole("button", { name: "Send me a new link" }));
    expect(await screen.findByText(/We couldn't send the link/)).toBeInTheDocument();
  });

  it("offers no button without a valid pass", async () => {
    await open("forged.pass");
    expect(screen.queryByRole("button", { name: "Send me a new link" })).toBeNull();
    expect(screen.getByText(/This address is incomplete/)).toBeInTheDocument();
  });
});
