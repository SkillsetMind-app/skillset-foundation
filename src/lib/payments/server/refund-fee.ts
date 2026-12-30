import type Stripe from "stripe";

/**
 * Gives our commission back with the sale, when there was one. Stripe refuses the
 * WHOLE refund if `refund_application_fee` is sent for a charge without a fee,
 * which is every sale of a 0% plan, so the charge itself is asked first.
 */
export async function refundFeeParams(
  stripe: Stripe,
  paymentIntentId: string,
  stripeAccount: string,
): Promise<{ refund_application_fee?: true }> {
  const intent = await stripe.paymentIntents.retrieve(
    paymentIntentId,
    { expand: ["latest_charge"] },
    { stripeAccount },
  );
  const charge = intent.latest_charge;
  // The amount asked for, or the fee object itself where only that one is filled in.
  const fee = charge && typeof charge !== "string" ? charge.application_fee_amount || charge.application_fee : null;
  return fee ? { refund_application_fee: true } : {};
}
