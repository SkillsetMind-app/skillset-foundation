import { PublicPage } from "@/components/site/public-page";
import { getServerTranslation } from "@/lib/i18n/server";
import { buildPageMetadata } from "@/lib/seo/page-metadata";
import { Amounts } from "@/components/shared/amounts";

const copy = "promiseChangelog";
// Newest first. `{date}` in a line becomes the entry's own date.
const entries = [
  { date: "2026-12-23", title: "change6Title", lines: ["change6WhatChanged", "change6Why", "change6Effective"] },
  { date: "2026-11-13", title: "change5Title", lines: ["change5WhatChanged", "change5Why", "change5Effective"] },
  { date: "2026-10-06", title: "change4Title", lines: ["change4WhatChanged", "change4Why", "change4Effective"] },
  { date: "2026-10-06", title: "change3Title", lines: ["change3WhatChanged", "change3Why", "change3Effective"] },
  { date: "2026-09-15", title: "change2Title", lines: ["change2WhatChanged", "change2Why", "change2Effective"] },
  { date: "2026-07-24", title: "changeTitle", lines: ["whatChanged", "why", "effectiveNew", "effectiveExisting"] },
];

export async function generateMetadata() {
  const { t } = await getServerTranslation();
  return buildPageMetadata({
    title: t(`${copy}.title`),
    description: t(`${copy}.description`),
    path: "/promise/changelog",
  });
}

export default async function PromiseChangelogPage() {
  const { locale, t } = await getServerTranslation();
  const dateFormat = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  const publishedAt = dateFormat.format(new Date("2026-05-11T00:00:00Z"));
  return (
    <PublicPage
      eyebrow={t(`${copy}.eyebrow`)}
      title={t(`${copy}.title`)}
      description={t(`${copy}.description`)}
    >
      <section className="mt-10 rounded-lg border border-[var(--color-line)] bg-white p-6 shadow-[var(--shadow-soft)] sm:p-8">
        <h2 className="display-title text-3xl text-[var(--color-primary)]">
          {t(`${copy}.publishedOn`).replace("{date}", () => publishedAt)}
        </h2>
        <p className="mt-4 text-sm leading-8 text-[var(--color-ink-soft)]">
          {t(`${copy}.publication`).replace("{date}", () => publishedAt)}
        </p>

        {entries.map((entry) => {
          const effectiveAt = dateFormat.format(new Date(`${entry.date}T00:00:00Z`));
          return (
            // One row per change, separated by a thin rule: it used to be a card
            // with a border inside the page card.
            <div key={entry.title} className="mt-8 border-t border-[var(--color-line)] pt-6">
              {/* S-25: the date written out, as in the header, and not the raw ISO. */}
              <p className="text-sm font-bold text-[var(--color-ink)]">
                {effectiveAt} — {t(`${copy}.${entry.title}`)}
              </p>
              <div className="mt-4 grid gap-2 text-sm leading-7 text-[var(--color-ink-soft)]">
                {entry.lines.map((line) => (
                  <p key={line}><Amounts>{t(`${copy}.${line}`).replace("{date}", () => effectiveAt)}</Amounts></p>
                ))}
              </div>
            </div>
          );
        })}

      </section>
    </PublicPage>
  );
}
