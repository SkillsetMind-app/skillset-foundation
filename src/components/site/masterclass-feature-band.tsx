import { ArrowUpRight, Calendar } from "lucide-react";

import { getServerTranslation } from "@/lib/i18n/server";

export const MASTERCLASS_URL = "https://lp.skillsetmind.com/masterclass";

export async function MasterclassFeatureBand() {
  const { t } = await getServerTranslation();

  return (
    <section
      id="masterclass"
      aria-labelledby="home-masterclass-heading"
      className="mx-auto w-full max-w-7xl px-5 pt-10 sm:px-8 sm:pt-12"
    >
      <a
        href={MASTERCLASS_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="group relative flex flex-col gap-6 overflow-hidden rounded-xl border border-[var(--color-accent)]/45 bg-gradient-to-br from-[#0B1D31] via-[#102A43] to-[#163656] p-6 text-white shadow-[var(--shadow-soft)] transition hover:border-[var(--color-accent)] sm:p-8 lg:flex-row lg:items-center lg:justify-between lg:gap-10 lg:px-10"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-[var(--color-accent)]"
        />

        <div className="max-w-2xl">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="inline-flex items-center gap-2 rounded-full border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/15 px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-[#DFB260]">
              <span aria-hidden="true" className="size-2 rounded-full bg-[#E5484D]" />
              {t("home.masterclass.badge")}
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-white/80 sm:text-sm">
              <Calendar aria-hidden="true" size={14} strokeWidth={2} className="text-[#DFB260]" />
              {t("home.masterclass.date")}
            </span>
          </div>

          <h2
            id="home-masterclass-heading"
            className="display-title mt-3 text-2xl leading-[1.15] text-white sm:text-3xl"
          >
            {t("home.masterclass.title")}
          </h2>

          <p className="mt-2.5 text-[0.98rem] leading-[1.6] text-white/82 sm:text-base">
            {t("home.masterclass.body")}
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-start gap-2 lg:items-end">
          <span className="inline-flex min-h-12 items-center gap-2 rounded-full bg-[#C4933F] px-6 text-sm font-semibold text-[#0B1D31] shadow-[0_10px_28px_rgba(196,147,63,0.3)] transition group-hover:bg-[#DFB260]">
            {t("home.masterclass.cta")}
            <ArrowUpRight
              aria-hidden="true"
              size={16}
              strokeWidth={2.2}
              className="transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            />
          </span>
          <span className="text-xs text-white/68">
            {t("home.masterclass.note")}
          </span>
        </div>
      </a>
    </section>
  );
}
