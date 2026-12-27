/** Refusals a buyer must not be told apart (Stripe): the order they read says only "refused". */
const FRAUD_CODES = new Set(["fraudulent", "lost_card", "stolen_card", "pickup_card", "restricted_card", "merchant_blacklist", "security_violation"]);

/** What the order keeps from Stripe's payment error: the bank's reason, else Stripe's own code. */
export function declineCodeToStore(error: { code?: string | null; decline_code?: string | null } | null | undefined): string {
  const code = error?.decline_code || error?.code || "card_declined";
  return FRAUD_CODES.has(code) ? "card_declined" : code.slice(0, 80);
}

const REASONS: Record<string, string> = {
  insufficient_funds: "funds",
  withdrawal_count_limit_exceeded: "funds",
  card_velocity_exceeded: "funds",
  expired_card: "cardDetails",
  incorrect_cvc: "cardDetails",
  invalid_cvc: "cardDetails",
  incorrect_number: "cardDetails",
  invalid_number: "cardDetails",
  invalid_expiry_month: "cardDetails",
  invalid_expiry_year: "cardDetails",
  transaction_not_allowed: "notAllowed",
  card_not_supported: "notAllowed",
  currency_not_supported: "notAllowed",
  invalid_account: "notAllowed",
  service_not_allowed: "notAllowed",
  authentication_required: "authentication",
  payment_intent_authentication_failure: "authentication",
};

/** Copy key (saleDetail.decline.*) for the creator. */
export function declineReasonKey(code: string): string {
  return `saleDetail.decline.${Object.hasOwn(REASONS, code) ? REASONS[code] : "other"}`;
}
