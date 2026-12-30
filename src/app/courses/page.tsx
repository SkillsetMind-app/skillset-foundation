import { getServerTranslation } from "@/lib/i18n/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { CourseGridSkeleton } from "@/components/courses/course-grid-skeleton";
import { CourseMarketplace } from "@/components/courses/course-marketplace";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteNav } from "@/components/site/site-nav";
import { isMarketplaceOpen } from "@/lib/data/server/public-course";
import { buildPageMetadata } from "@/lib/seo/page-metadata";

export async function generateMetadata() {
  const { t } = await getServerTranslation();
  return buildPageMetadata({
    title: t("publicCourses.browseTitle"),
    description: t("publicCourses.browseDescription"),
    path: "/courses",
  });
}

export default async function CoursesPage() {
  // Closed store: the address leads to the home, even typed by hand or from an old link.
  if (!(await isMarketplaceOpen())) redirect("/");
  const { t } = await getServerTranslation();

  return (
    <div className="page-shell">
      <SiteNav />
      <main id="conteudo" className="mx-auto w-full max-w-7xl px-5 py-10 sm:px-8 sm:py-14">
        <div className="marketplace-page-header mb-8">
          <div className="marketplace-page-header__grid">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.22em] text-[var(--color-accent-fg)]">{t("publicCourses.marketplace")}</p>
              <h1 className="display-title marketplace-page-title">{t("publicCourses.findCourse")}</h1>
            </div>
            <p className="marketplace-page-copy">{t("publicCourses.browseBody")}</p>
          </div>
        </div>

        <Suspense fallback={<MarketplaceSkeleton label={t("publicCourses.loadingCourses")} />}>
          <CourseMarketplace />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}

// SSR-visible fallback that mirrors the client-side loading state in
// CourseMarketplace. Without this, search engines and no-JS visitors see
// t("publicCourses.loadingCourses") and bounce — the real page has filters + a card grid.
// Draws the real filter panel (row of categories over the search
// and sort line), and not the side column the store does not have, and the same
// cards as the client loading: nothing changes place between the two.
function MarketplaceSkeleton({ label }: { label: string }) {
  return (
    <section className="marketplace-section">
      <p role="status" className="sr-only">{label}</p>
      <div className="marketplace-filter-panel" aria-hidden="true">
        {/* On the phone the real panel opens closed, behind the "Filters" button:
            the wait draws the same button, so nothing jumps when it arrives. */}
        <div className="marketplace-filters-toggle">
          <div className="h-4 w-20 animate-pulse rounded bg-[var(--color-surface-strong)]" />
        </div>
        <div className="marketplace-filter-body">
          <div className="marketplace-filter-list">
            {[110, 120, 96, 104].map((width, index) => (
              <div
                key={index}
                className="h-11 animate-pulse rounded-md bg-[var(--color-surface-strong)]"
                style={{ width }}
              />
            ))}
          </div>
          <div className="marketplace-controls">
            {[0, 1].map((index) => (
              <div key={index} className="grid gap-2">
                <div className="h-3 w-12 animate-pulse rounded bg-[var(--color-surface-strong)]" />
                <div className="h-11 animate-pulse rounded-md bg-[var(--color-surface-strong)]" />
              </div>
            ))}
          </div>
        </div>
      </div>
      <CourseGridSkeleton />
    </section>
  );
}
