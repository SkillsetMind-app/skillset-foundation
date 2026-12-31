"use client";

import Link from "next/link";

import { useAuth } from "@/components/auth/auth-provider";
import { useTranslation } from "@/components/i18n/i18n-provider";
import { useHasRealCourses } from "@/components/site/real-courses";
import { getPrimaryWorkspaceHref } from "@/lib/auth/routing";

// Client island inside the (server-rendered) home hero. Guests and
// still-loading sessions see the conversion CTAs; a signed-in visitor instead
// gets a direct path to their workspace so they're never stranded on the home
// page.
export function HeroCtas() {
  const { status, user } = useAuth();
  const { t } = useTranslation();
  const hasRealCourses = useHasRealCourses();

  if (status === "authenticated" && user) {
    return (
      <div className="sh-hero__ctas">
        <Link href={getPrimaryWorkspaceHref(user)} className="sh-button sh-button--gold">
          {t("home.hero.ctaDashboard")}
        </Link>
        {/* An empty storefront does not become a shortcut: only the dashboard is left. */}
        {hasRealCourses ? (
          <Link href="/courses" className="sh-button sh-button--outline">
            {t("home.hero.ctaBrowse")}
          </Link>
        ) : null}
      </div>
    );
  }

  return (
    <div className="sh-hero__ctas">
      <Link href="/auth?mode=signup&path=teacher" className="sh-button sh-button--gold">
        {t("home.hero.ctaTeach")}
      </Link>
      <a href="#school" className="sh-button sh-button--outline">
        {t("home.hero.ctaHow")}
      </a>
    </div>
  );
}
