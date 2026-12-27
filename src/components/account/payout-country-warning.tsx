"use client";

import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useTranslation } from "@/components/i18n/i18n-provider";
import { InlineAlert } from "@/components/ui/inline-alert";
import { getUserProfile } from "@/lib/data/user-profiles";
import { isConnectPayoutCountry } from "@/lib/payments/connect-countries";

/**
 * Before the card: this person told us, in the welcome interview, that their
 * bank is in a country Stripe does not pay our creators in, so they would pay
 * for a plan they cannot sell on. A payout account opened since then settles
 * the question. It warns and never blocks; a failed read says nothing.
 */
export function PayoutCountryWarning() {
  const { user } = useAuth();
  const { t } = useTranslation();
  const [unavailable, setUnavailable] = useState(false);
  const uid = user?.uid;

  useEffect(() => {
    if (!uid) return;
    let active = true;
    void getUserProfile(uid)
      .then((profile) => {
        const country = profile?.onboardingAnswers?.payoutCountry;
        if (active) setUnavailable(Boolean(country) && !isConnectPayoutCountry(country) && !profile?.stripeConnectedAccountId);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [uid]);

  return unavailable ? (
    <InlineAlert tone="warning" title={t("billingCheckout.countryTitle")} className="lg:col-span-2">
      {t("billingCheckout.countryBody")}
    </InlineAlert>
  ) : null;
}
