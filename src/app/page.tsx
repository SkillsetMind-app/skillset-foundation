import "@/components/home/home.css";

import { HomeScenes } from "@/components/home/home-scenes";
import {
  HomeBlocks,
  HomeDoorsSection,
  HomeFinal,
  HomeHero,
  HomeMoney,
  HomeNews,
  HomePlans,
  HomePromise,
  HomeSchool,
  HomeViews,
  isMasterclassAhead,
} from "@/components/home/sections";
import { FeaturedCourses } from "@/components/site/featured-courses";
import { HomeFaq } from "@/components/site/home-faq";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteNav } from "@/components/site/site-nav";
import { isMarketplaceOpen } from "@/lib/data/server/public-course";
import { getServerTranslation } from "@/lib/i18n/server";
import { buildPageMetadata } from "@/lib/seo/page-metadata";

export async function generateMetadata() {
  const { t } = await getServerTranslation();
  return buildPageMetadata({
    title: t("home.metadata.title"),
    description: t("home.metadata.description"),
    path: "/",
  });
}

export default async function Home() {
  // The storefront only enters the home while it is open (the same rule as the menu).
  // Closed, no course is shown for sale here: the course in the drawings is a sample.
  const marketplaceOpen = await isMarketplaceOpen();

  return (
    <div className="page-shell">
      <SiteNav />
      {/* One <main> per page, the target of the bar's "Skip to content". */}
      <main id="conteudo" className="sh">
        {isMasterclassAhead() ? <HomeNews /> : null}
        <HomeHero />
        <HomeViews />
        <HomeDoorsSection />
        <HomeSchool />
        <HomeBlocks />
        {marketplaceOpen ? (
          <section id="courses" className="scroll-mt-28">
            <FeaturedCourses />
          </section>
        ) : null}
        <HomeMoney />
        <HomePromise />
        <HomePlans />
        <section id="faq" className="sh-faq">
          <HomeFaq />
        </section>
        <HomeFinal />
      </main>
      <HomeScenes />
      <SiteFooter />
    </div>
  );
}
