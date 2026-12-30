"use client";

import { PaymentRequestError, postPaymentRoute } from "@/lib/payments/client-fetch";

export type PlanCharge = { amountMinor: number; currency: string };
export type AccountPlan = { name: string; openCharges: PlanCharge[] };

const endpoint = "/api/operations/account-plan";

/** The plan Stripe still charges on this account, or null. */
export async function getAccountPlan(uid: string): Promise<AccountPlan | null> {
  const response = await fetch(`${endpoint}?uid=${encodeURIComponent(uid)}`, { cache: "no-store" });
  if (!response.ok) throw new PaymentRequestError("Could not load the plan.", response.status);
  return ((await response.json()) as { plan: AccountPlan | null }).plan;
}

/** Cancels the plan of a suspended account. Returns the charges that could not be stopped. */
export async function cancelAccountPlan(uid: string): Promise<PlanCharge[]> {
  return (await postPaymentRoute<{ unstoppable: PlanCharge[] }>(endpoint, { uid })).unstoppable;
}
