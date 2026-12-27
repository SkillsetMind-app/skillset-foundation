import { Suspense } from "react";
import Link from "next/link";

import { EmbeddedCheckoutPanel } from "@/components/account/embedded-checkout-panel";
import { ProtectedSurface } from "@/components/auth/protected-surface";
import { PlatformShell } from "@/components/platform/platform-shell";
import { StripeFrameSkeleton } from "@/components/teacher/builder-skeleton";
import { isPublicPlanId, type PlanBillingCycle, type PlanId } from "@/data/plans";
import { InlineAlert } from "@/components/ui/inline-alert";
import { saidPayoutCountryIsUnavailable } from "@/lib/data/server/payout-country";
import { getServerTranslation } from "@/lib/i18n/server";
import { privatePageMetadata } from "@/lib/seo/private-page-metadata";

export async function generateMetadata() {
  return privatePageMetadata("billingCheckout.pageTitle");
}

type SearchParamValue = string | string[] | undefined;

type UpgradePageProps = {
  searchParams?: Promise<Record<string, SearchParamValue>>;
};

function firstParam(value: SearchParamValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// Plans on offer only; the retired Plus is not purchasable.
function parsePlanId(value: string | undefined): Exclude<PlanId, "free"> | null {
  return isPublicPlanId(value) ? value : null;
}

function parseCycle(value: string | undefined): PlanBillingCycle {
  return value === "yearly" ? "yearly" : "monthly";
}

export default async function BillingUpgradePage({
  searchParams,
}: UpgradePageProps) {
  const { t } = await getServerTranslation();
  const params = (await searchParams) ?? {};
  const planId = parsePlanId(firstParam(params.plan));
  const cycle = parseCycle(firstParam(params.cycle));
  const noPayouts = Boolean(planId) && await saidPayoutCountryIsUnavailable();

  return (
    <ProtectedSurface permissions={["auth.signOut"]}>
      <PlatformShell title={t("billingCheckout.pageTitle")} compact>
        {/* Before the card: this person would pay for a plan they cannot sell on. */}
        {noPayouts ? (
          <InlineAlert tone="warning" title={t("billingCheckout.countryTitle")} className="mb-5">
            {t("billingCheckout.countryBody")}
          </InlineAlert>
        ) : null}
        {planId ? (
            <Suspense
              fallback={
                // The same reserved space as the panel (and /teach/activate): the
                // Stripe form loads in without pushing the page.
                <div className="overflow-hidden rounded-lg border fine-rule bg-white shadow-[var(--shadow-soft)]">
                  <StripeFrameSkeleton label={t("activationCheckout.preparing")} />
                </div>
              }
            >
              <EmbeddedCheckoutPanel planId={planId} cycle={cycle} />
            </Suspense>
        ) : (
          <MissingPlanState t={t} />
        )}
      </PlatformShell>
    </ProtectedSurface>
  );
}

function MissingPlanState({ t }: { t: (key: string) => string }) {
  return (
    <div className="rounded-lg border border-dashed border-[var(--color-line-strong)] bg-[var(--color-surface-soft)] p-8 text-center">
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-[var(--color-accent-fg)]">
        {t("billingCheckout.pickPlan")}
      </p>
      <h2 className="display-title mt-3 text-3xl text-[var(--color-primary)]">
        {t("billingCheckout.noPlan")}
      </h2>
      <p className="mx-auto mt-3 max-w-md text-sm leading-7 text-[var(--color-ink-soft)]">
        {t("billingCheckout.pickPlanBody")}
      </p>
      <Link
        href="/account/billing?tab=subscriptions"
        className="button-solid mt-5 inline-flex px-4 py-2.5 text-sm"
      >
        {t("billingCheckout.seePlans")}
      </Link>
    </div>
  );
}
