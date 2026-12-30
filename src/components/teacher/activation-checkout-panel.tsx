"use client";

import { Amounts } from "@/components/shared/amounts";
import Link from "next/link";
import {
  EmbeddedCheckout,
  EmbeddedCheckoutProvider,
} from "@stripe/react-stripe-js";
import type { Stripe } from "@stripe/stripe-js";
// "/pure": Stripe.js is fetched when the checkout renders, not when this file
// is imported (see embedded-checkout-panel.tsx).
import { loadStripe } from "@stripe/stripe-js/pure";
import { useEffect, useMemo, useState } from "react";

import { useTranslation } from "@/components/i18n/i18n-provider";
import { rememberActivationReturnCourse } from "@/components/teacher/activation-return-link";
import { StripeFrameSkeleton } from "@/components/teacher/builder-skeleton";
import { SupportDetails } from "@/components/teacher/support-details";
import { BrandName } from "@/components/shared/brand-name";
import { Card, Eyebrow, InlineAlert, buttonClasses } from "@/components/ui";
import { activationFeeUsd, formatPlanCommission, planById } from "@/data/plans";
import { formatUsdWhole } from "@/data/platform";
import { createActivationCheckoutClientSecret } from "@/lib/payments/activation";
import { PaymentRequestError } from "@/lib/payments/client-fetch";
import type { Locale } from "@/lib/i18n/config";
import { track } from "@/lib/posthog/events";

const publishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null;

// Module-scope loader so remounts reuse one Stripe instance. Deliberately not
// shared with the billing panel's copy: extracting it would mean editing a
// working checkout flow for no user-visible gain.
const stripePromises: Partial<Record<Locale, Promise<Stripe | null>>> = {};
function getStripePromise(locale: Locale): Promise<Stripe | null> | null {
  if (!publishableKey) return null;
  return stripePromises[locale] ??= loadStripe(publishableKey, { locale });
}

/**
 * Embedded Stripe Checkout for the one-time storefront activation fee.
 *
 * Every terminal state ships a way out — a creator blocked here is a creator
 * who cannot publish at all, so a dead end would be the worst possible place
 * to strand one.
 */
export function ActivationCheckoutPanel({ courseId = null }: { courseId?: string | null } = {}) {
  const { t, locale } = useTranslation();
  // Validated by the page; the way out goes back to the course being published.
  const studioHref = courseId
    ? `/teach/builder?courseId=${encodeURIComponent(courseId)}&tab=review`
    : "/teach";
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [error, setError] = useState<{
    key: string;
    status?: number;
    verificationRequired: boolean;
  } | null>(null);
  // Embedded Checkout has no live locale update. Freeze the loader for this
  // mount: changing language must not replace Stripe or lose entered card data.
  const [stripeLoader] = useState(() => getStripePromise(locale));

  const basicCommission = formatPlanCommission(planById("basic"));

  // Stable options object — recreating it every render reboots the provider and
  // the creator loses any half-typed card.
  const options = useMemo(
    () => (clientSecret ? { clientSecret } : null),
    [clientSecret],
  );

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!stripeLoader) return;
      setError(null);
      setClientSecret(null);

      track.checkoutStarted({
        course_id: "activation_fee",
        price_minor: activationFeeUsd * 100,
        currency: "USD",
      });

      try {
        const result = await createActivationCheckoutClientSecret();
        if (!cancelled) setClientSecret(result.clientSecret);
      } catch (cause) {
        if (!cancelled) {
          const paymentError = cause instanceof PaymentRequestError ? cause : null;
          const code = paymentError?.code;
          const key = code === "activation_not_required" ? "notRequired"
            : code === "already_activated" ? "alreadyActive"
            : code === "payments_not_configured" ? "notConfigured"
            : code === "permission_denied" || paymentError?.status === 403 ? "permission"
            : code === "unauthenticated" || paymentError?.status === 401 ? "signIn"
            : paymentError?.status === 429 ? "rateLimit"
            : paymentError?.status === 409 ? "conflict"
            : "generic";
          setError({
            key,
            status: paymentError?.status,
            verificationRequired: cause instanceof PaymentRequestError
              && cause.code === "creator_verification_required",
          });
          track.checkoutFailed({
            course_id: "activation_fee",
            // Analytics keeps the pre-translation reason; only the UI moved to keys.
            reason: cause instanceof Error
              ? cause.message
              : "Could not start checkout. Try again in a moment.",
          });
        }
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [stripeLoader]);

  // Before Stripe can redirect: the return page reads it to send the creator
  // back to this course. A visit without one forgets the previous course.
  useEffect(() => {
    rememberActivationReturnCourse(courseId);
  }, [courseId]);

  if (!publishableKey) {
    return (
      <div className="rounded-lg border border-dashed border-[var(--color-line-strong)] bg-[var(--color-surface-soft)] p-6 text-sm leading-7 text-[var(--color-ink)]">
        <p className="font-semibold">{t("activationCheckout.unavailableTitle")}</p>
        <p className="mt-2 text-[var(--color-ink-soft)]">
          {t("activationCheckout.unavailableBody")}
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link href={studioHref} className={buttonClasses()}>
            {t("activationCheckout.backToStudio")}
          </Link>
          <Link href="/support" className={buttonClasses({ variant: "outline" })}>
            {t("activationCheckout.support")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
      <Card padding="none" className="overflow-hidden">
        {/* F-07: the app's own error box (icon, background that shows up in the dark
            theme, announcement). Only the shell changed: texts, conditions and destinations
            are the same. */}
        {error ? (
          <InlineAlert tone="error" className="m-6"
            title={error.verificationRequired
              ? t("creatorPanel.activationGate.verificationTitle")
              : error.key === "alreadyActive"
                ? t("activationCheckout.alreadyActiveTitle")
                : t("activationCheckout.errorTitle")}
          >
            <p className="mt-2 font-normal text-[var(--color-ink-soft)]">
              {error.verificationRequired
                ? t("creatorPanel.activationGate.verificationBody")
                : t(`activationCheckout.error.${error.key}`)}
            </p>
            {/* The sentence above says what to do; the response code is kept only
                for support, collapsed (it used to be "Reference: HTTP 409"). */}
            {error.status && error.key !== "alreadyActive" ? <SupportDetails code={error.status} className="mt-2" /> : null}
            <Link href={error.verificationRequired ? "/teach/verification" : studioHref} className={buttonClasses({ variant: "outline" }, "mt-4")}>
              {error.verificationRequired
                ? t("creatorPanel.activationGate.verificationAction")
                : error.key === "alreadyActive"
                  ? t("activationCheckout.backToCourseStudio")
                  : t("activationCheckout.backToStudio")}
            </Link>
          </InlineAlert>
        ) : !options ? (
          <StripeFrameSkeleton label={t("activationCheckout.preparing")} />
        ) : (
          <EmbeddedCheckoutProvider stripe={stripeLoader!} options={options}>
            <EmbeddedCheckout />
          </EmbeddedCheckoutProvider>
        )}
      </Card>

      <Card as="aside" padding="none" className="h-fit p-5">
        <Eyebrow>{t("activationCheckout.activating")}</Eyebrow>
        {/* The serif font is only for the page title; here it is the app's regular text, and the
            price uses fixed-width digits, like on the plan card. */}
        <h2 className="mt-2 text-xl font-semibold leading-snug text-[var(--color-primary)]">
          {t("activationCheckout.storefrontBefore")}<BrandName />{t("activationCheckout.storefrontAfter")}
        </h2>
        <p className="mt-2 text-sm text-[var(--color-ink-soft)]">
          {t("activationCheckout.unlocks")}
        </p>
        <Card tone="soft" padding="sm" shadow={false} className="mt-4">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--color-ink-soft)]">
            {t("activationCheckout.oneTimeFee")}
          </p>
          <div className="mt-1 flex items-baseline gap-1">
            <span translate="no" className="num text-3xl font-bold text-[var(--color-primary)]">
              {formatUsdWhole(activationFeeUsd, locale)}
            </span>
            <span className="text-xs font-semibold text-[var(--color-ink-soft)]">
              {t("activationCheckout.once")}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-[var(--color-ink-soft)]">
            {t("activationCheckout.noSubscription")}
          </p>
        </Card>
        <p className="mt-4 text-[11px] leading-5 text-[var(--color-ink-muted)]">
          {t("activationCheckout.commissionBefore")}{" "}
          <strong className="text-[var(--color-ink)]"><Amounts>{basicCommission}</Amounts></strong>{" "}
          <Amounts>{t("activationCheckout.commissionAfter")}</Amounts>
        </p>
        <p className="mt-3 text-[10px] uppercase tracking-[0.12em] text-[var(--color-ink-muted)]">
          {t("activationCheckout.poweredBy")}
        </p>
      </Card>
    </div>
  );
}
