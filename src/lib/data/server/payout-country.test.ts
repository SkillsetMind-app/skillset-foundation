import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ user: null as { id: string } | null, answers: null as unknown, fail: false }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => {
    if (state.fail) throw new Error("offline");
    return {
      auth: { getUser: async () => ({ data: { user: state.user } }) },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { onboarding_answers: state.answers } }) }) }) }),
    };
  },
}));

import { saidPayoutCountryIsUnavailable } from "@/lib/data/server/payout-country";

describe("saidPayoutCountryIsUnavailable", () => {
  beforeEach(() => Object.assign(state, { user: { id: "u1" }, answers: null, fail: false }));

  it.each([
    ["another country", { payoutCountry: "other" }, true],
    ["a country Stripe pays", { payoutCountry: "GB" }, false],
    ["no answer", {}, false],
    ["no interview", null, false],
  ])("%s", async (_label, answers, expected) => {
    state.answers = answers;
    expect(await saidPayoutCountryIsUnavailable()).toBe(expected);
  });

  it("does not warn a visitor, nor when the read fails", async () => {
    state.user = null;
    expect(await saidPayoutCountryIsUnavailable()).toBe(false);
    state.fail = true;
    expect(await saidPayoutCountryIsUnavailable()).toBe(false);
  });
});
