import { describe, expect, it } from "vitest";

import en from "@/data/i18n/en.json";
import { declineCodeToStore, declineReasonKey } from "@/domain/payment-decline";

describe("payment decline", () => {
  it("keeps the bank's reason before Stripe's generic code", () => {
    expect(declineCodeToStore({ code: "card_declined", decline_code: "insufficient_funds" })).toBe("insufficient_funds");
    expect(declineCodeToStore({ code: "expired_card" })).toBe("expired_card");
    expect(declineCodeToStore(null)).toBe("card_declined");
  });

  it.each(["fraudulent", "stolen_card", "lost_card"])("never stores %s, which the buyer could read", (code) => {
    expect(declineCodeToStore({ code: "card_declined", decline_code: code })).toBe("card_declined");
  });

  it("has a sentence for every reason, unknown codes included", () => {
    for (const code of ["insufficient_funds", "expired_card", "transaction_not_allowed", "authentication_required", "do_not_honor", "constructor"]) {
      const key = declineReasonKey(code).split(".").at(-1)!;
      expect((en.saleDetail.decline as Record<string, string>)[key]).toBeTruthy();
    }
  });
});
