import Link from "next/link";

import { Suspense } from "react";

import { AuthShell } from "@/components/auth/auth-shell";
import { OnboardingChoice } from "@/components/auth/onboarding-choice";
import { SkillsetSpinner } from "@/components/shared/skillset-spinner";
import { getServerTranslation } from "@/lib/i18n/server";
import { isMarketplaceOpen } from "@/lib/data/server/public-course";

export default async function OnboardingPage() {
  const [{ t }, storeOpen] = await Promise.all([getServerTranslation(), isMarketplaceOpen()]);

  return (
    <AuthShell
      title={t("auth.onboardingShell.title")}
      description={t("auth.onboardingShell.description")}
      footer={storeOpen ? (
        <>
          {t("auth.onboardingShell.footerPrompt")}{" "}
          <Link href="/courses" className="font-semibold text-[var(--color-primary)]!">
            {t("auth.onboardingShell.footerLink")}
          </Link>
        </>
      ) : null}
    >
      <Suspense
        fallback={
          <SkillsetSpinner fullscreen={false} title={t("authFlow.loading.title")} />
        }
      >
        <OnboardingChoice />
      </Suspense>
    </AuthShell>
  );
}
