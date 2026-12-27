import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import en from "@/data/i18n/en.json";
import es from "@/data/i18n/es.json";

const state = vi.hoisted(() => ({ locale: "en" as "en" | "es" }));

vi.mock("@/lib/i18n/server", () => ({
  getServerTranslation: async () => {
    const dict = state.locale === "es" ? es : en;
    const t = (key: string): string => {
      let cur: unknown = dict;
      for (const part of key.split(".")) {
        cur = (cur as Record<string, unknown> | undefined)?.[part];
      }
      return typeof cur === "string" ? cur : key;
    };
    return { t, locale: state.locale };
  },
}));

import { MASTERCLASS_URL, MasterclassFeatureBand } from "@/components/site/masterclass-feature-band";

describe("MasterclassFeatureBand", () => {
  it.each([
    ["en", "The Secret to Master Your Emotional Intelligence", "Reserve your seat"],
    ["es", "El secreto para dominar tu inteligencia emocional", "Reservar mi lugar"],
  ] as const)("renders the %s highlight linking to the live Masterclass page", async (locale, title, cta) => {
    state.locale = locale;
    render(await MasterclassFeatureBand());

    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", MASTERCLASS_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveTextContent(cta);
  });
});
