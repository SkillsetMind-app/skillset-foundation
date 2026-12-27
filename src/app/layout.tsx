import type { Metadata } from "next";
import { headers } from "next/headers";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { Cormorant_Garamond, Inter, Manrope } from "next/font/google";
import { AuthProvider } from "@/components/auth/auth-provider";
import { LessonUploadProvider } from "@/components/teacher/lesson-upload-provider";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import { ConsoleSignature } from "@/components/shared/console-signature";
import { CookieConsent } from "@/components/site/cookie-consent";
import { MetaPixel } from "@/components/site/meta-pixel";
import { RealCoursesProvider } from "@/components/site/real-courses";
import { PostHogProvider } from "@/app/posthog-provider";
import { brand } from "@/data/brand";
import { getServerAuthSession } from "@/lib/auth/server-session";
import { isMarketplaceOpen } from "@/lib/data/server/public-course";
import { DEFAULT_LOCALE, LOCALE_HTML_LANG } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { getServerLocale, getServerTranslation } from "@/lib/i18n/server";
import { SITE_URL } from "@/lib/seo/page-metadata";
import "./globals.css";

const manrope = Manrope({
  variable: "--font-manrope",
  subsets: ["latin"],
});

const cormorant = Cormorant_Garamond({
  variable: "--font-cormorant",
  subsets: ["latin"],
  weight: ["500", "600", "700"],
});

// Design V2: Inter for tabular numeric display (--font-num / .num utility).
// Not preloaded: it only draws numbers, and on a slow connection its 48 kB
// competed with the stylesheet for the first paint. It loads when a number
// that uses it is on the page.
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  preload: false,
});

// Also stamps html.js: globals.css hides .reveal-on-view sections only under
// that class, so a visitor without JavaScript still sees the whole page.
const themeInitScript = `
(() => {
  document.documentElement.classList.add("js");
  try {
    const mode = window.localStorage.getItem("skillset_theme");
    const systemDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = mode === "dark" || (mode === "system" && systemDark) ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
  } catch {
    document.documentElement.dataset.theme = "light";
  }
})();
`;

// Default title of every page without its own title (the whole classroom and studio):
// it follows the language, like the <html lang> right below.
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerTranslation();
  return {
    metadataBase: new URL(SITE_URL),
    title: t("siteMetadata.title"),
    description: t("siteMetadata.description"),
    icons: {
      icon: "/favicon.ico",
      shortcut: "/favicon.ico",
      apple: brand.faviconUrl,
    },
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Open storefront (12 courses from 5 teachers)? Read once here (anonymous,
  // 5 min cache) so the client islands that link to the store do not fetch anything
  // in the browser.
  // The session too: a signed-in page load leaves the server already signed in,
  // instead of a skeleton that waits for the browser to ask Supabase who it is.
  const [locale, hasRealCourses, initialSession] = await Promise.all([
    getServerLocale(),
    isMarketplaceOpen(),
    getServerAuthSession(),
  ]);
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html
      lang={LOCALE_HTML_LANG[locale]}
      className={`${manrope.variable} ${cormorant.variable} ${inter.variable} h-full scroll-smooth`}
      suppressHydrationWarning
    >
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="min-h-full bg-[var(--color-base)] text-[var(--color-ink)] antialiased">
        <ConsoleSignature />
        <PostHogProvider>
          <I18nProvider
            initialLocale={locale}
            // Only English is in the client bundle; any other locale rides along
            // with the page so the first render (and hydration) is already in it.
            initialDictionary={locale === DEFAULT_LOCALE ? undefined : getDictionary(locale)}
          >
            <RealCoursesProvider value={hasRealCourses}>
              <AuthProvider initialSession={initialSession}>
                <LessonUploadProvider>{children}</LessonUploadProvider>
              </AuthProvider>
            </RealCoursesProvider>
            <CookieConsent />
            <MetaPixel />
          </I18nProvider>
        </PostHogProvider>
        {/* Vercel Web Analytics + Speed Insights — enable both in Vercel project settings (Analytics / Speed Insights). */}
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
