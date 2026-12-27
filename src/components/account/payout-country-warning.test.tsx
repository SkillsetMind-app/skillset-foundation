import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const getUserProfile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/user-profiles", () => ({ getUserProfile }));
vi.mock("@/components/auth/auth-provider", () => ({ useAuth: () => ({ user: { uid: "u1" } }) }));
vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslation: () => ({ locale: "en", t: (key: string) => key }) }));

import { PayoutCountryWarning } from "@/components/account/payout-country-warning";

const warned = () => screen.queryByText("billingCheckout.countryTitle") !== null;

describe("PayoutCountryWarning", () => {
  afterEach(cleanup);

  it.each([
    ["another country", { onboardingAnswers: { payoutCountry: "other" } }, true],
    ["another country, payouts set up since", { onboardingAnswers: { payoutCountry: "other" }, stripeConnectedAccountId: "acct_1" }, false],
    ["a country Stripe pays", { onboardingAnswers: { payoutCountry: "GB" } }, false],
    ["no answer", {}, false],
  ])("%s", async (_label, profile, expected) => {
    getUserProfile.mockResolvedValue(profile);
    await act(async () => { render(<PayoutCountryWarning />); });
    expect(warned()).toBe(expected);
  });

  it("says nothing when the profile cannot be read", async () => {
    getUserProfile.mockRejectedValue(new Error("offline"));
    await act(async () => { render(<PayoutCountryWarning />); });
    expect(warned()).toBe(false);
  });
});
