import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HomeDoors } from "@/components/home/home-doors";
import { HomeScenes, SCENES, span } from "@/components/home/home-scenes";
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
  MASTERCLASS_URL,
} from "@/components/home/sections";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import en from "@/data/i18n/en.json";
import es from "@/data/i18n/es.json";
import { publicPlans } from "@/data/plans";
import { supportedStripeCurrencies } from "@/lib/payments/currencies";

const state = vi.hoisted(() => ({ locale: "en" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: state.locale }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ refreshUser: vi.fn(), status: "unauthenticated", user: null, signOut: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  state.locale = "en";
});

const locales = [["en", en], ["es", es]] as const;
const sections = [
  HomeNews, HomeHero, HomeViews, HomeDoorsSection, HomeSchool, HomeBlocks, HomeMoney, HomePromise, HomePlans, HomeFinal,
];

async function renderPage(locale: "en" | "es") {
  state.locale = locale;
  const page: ReactNode[] = [];
  for (const [index, Section] of sections.entries()) page.push(<div key={index}>{await Section()}</div>);
  return render(
    <I18nProvider initialLocale={locale}>
      <div className="sh">{page}</div>
      <HomeScenes />
    </I18nProvider>,
  );
}

describe("home content", () => {
  it.each(locales)("in %s every text is translated and every placeholder filled", async (locale, dict) => {
    const { container } = await renderPage(locale);
    const text = container.textContent ?? "";

    // A missing key renders as its own path; a missed replace leaves the braces.
    expect(text).not.toMatch(/\b(home|learn|creatorEditor|publicPages)\.[a-zA-Z.]+/);
    expect(text).not.toMatch(/\{[a-z]+\}/i);
    for (const line of [dict.home.hero.brand, dict.home.views.title, dict.home.doors.title, dict.home.school.title, dict.home.money.title, dict.home.promise.clause6, dict.home.plans.title, dict.home.final.title]) {
      expect(text).toContain(line);
    }
    expect(text).toContain(dict.home.blocks.price3.replace("{count}", String(supportedStripeCurrencies.length)));
  });

  it.each(locales)("in %s the drawn screens use the words of the product", async (locale, dict) => {
    const { container } = await renderPage(locale);
    const builder = container.querySelector(".sh-ui--build")!.textContent;
    for (const word of [
      dict.creatorEditor.builder.shell.title,
      dict.creatorEditor.builder.steps.content.tab,
      dict.creatorEditor.builder.publish.submit,
      dict.creatorEditor.members.replaceCover,
      dict.creatorEditor.builder.curriculum.addLesson,
    ]) expect(builder).toContain(word);
    expect(container.querySelector(".sh-ui--see")!.textContent).toContain(dict.creatorEditor.preview.tabs.lives);
  });

  // Card installments only exist for a Mexican Stripe account selling in pesos: the home
  // may not offer split payments to everyone.
  it.each(locales)("in %s promises no split payments", async (locale) => {
    const { container } = await renderPage(locale);
    expect(container.textContent).not.toMatch(/split payment|instal?lment|\d payments|pagos divididos|a plazos|\d pagos/i);
  });

  // Each drawing is one picture with a description: nothing in it can take focus.
  it("the drawn screens are described and hold no control", async () => {
    const { container } = await renderPage("en");
    const drawings = [...container.querySelectorAll(".sh-ui, .sh-scene:not(.sh-scene--paper)")];
    expect(drawings).toHaveLength(6);
    for (const drawing of drawings) {
      expect(drawing).toHaveAttribute("role", "img");
      expect(drawing.getAttribute("aria-label")).toBeTruthy();
      expect(drawing.querySelector("a, button, input")).toBeNull();
    }
  });

  it("every sign-up button of the page opens the teacher account, and the plans open /pricing", async () => {
    await renderPage("en");
    const calls = screen.getAllByRole("link", { name: /Start your 7-day free trial/ }).map((link) => link.getAttribute("href"));
    expect(calls.filter((href) => href === "/auth?mode=signup&path=teacher")).toHaveLength(3);
    expect(calls.filter((href) => href === "/pricing")).toHaveLength(publicPlans.length);
  });

  it("the bar leads to the masterclass and leaves when the class is over", async () => {
    await renderPage("en");
    expect(screen.getByRole("link", { name: /Reserve your seat/ })).toHaveAttribute("href", MASTERCLASS_URL);
    expect(isMasterclassAhead(Date.parse("2027-01-14T23:59:00Z"))).toBe(true);
    expect(isMasterclassAhead(Date.parse("2027-01-15T02:00:00Z"))).toBe(false);
  });
});

describe("home money", () => {
  // $100 paid with a US card (Stripe: 2.9% + $0.30): what is left on each plan.
  it.each([
    ["Basic", "$86.50", "$10.30"],
    ["Starter", "$91.60", "$5.20"],
    ["Pro", "$96.80", "$0.00"],
  ])("on %s keeps %s, with %s of commission", async (plan, net, fee) => {
    render(await HomeMoney());
    fireEvent.click(screen.getByRole("button", { name: plan }));

    expect(screen.getByRole("button", { name: plan })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByText(net)).toHaveLength(2);
    expect(screen.getByText("SkillsetMind commission").nextElementSibling).toHaveTextContent(fee);
    expect(screen.getByText("Stripe card processing").nextElementSibling).toHaveTextContent("$3.20");
    for (const amount of screen.getAllByText(net)) expect(amount).toHaveAttribute("translate", "no");
  });
});

describe("home doors", () => {
  const doors = ["Courses", "Live events"].map((name) => ({ src: `/${name}.webp`, name, body: `${name} body` }));

  it("opens one door at a time, by click or by keyboard focus", () => {
    render(<HomeDoors doors={doors} />);
    const [first, second] = screen.getAllByRole("button");
    expect(first).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(first).toHaveAttribute("aria-expanded", "false");

    fireEvent.focus(first);
    expect(first).toHaveAttribute("aria-expanded", "true");
  });
});

describe("home motion", () => {
  const css = readFileSync(join(process.cwd(), "src/components/home/home.css"), "utf8");

  it("measures a stretch of scroll from 0 to 1", () => {
    expect(span(5, 10, 20)).toBe(0);
    expect(span(15, 10, 20)).toBe(0.5);
    expect(span(99, 10, 20)).toBe(1);
  });

  it("with reduced motion or a short window the page stays whole and the slider still works by hand", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const { container } = await renderPage("en");

    expect(container.querySelector(".sh")).not.toHaveAttribute("data-live");
    expect(container.querySelectorAll(".sh-window.is-lit")).toHaveLength(4);
    fireEvent.input(screen.getByRole("slider"), { target: { value: "20" } });
    expect(container.querySelector<HTMLElement>(".sh-glass")!.style.getPropertyValue("--x")).toBe("20%");
  });

  it("goes live where a scene fits, never rewrites text, and gives the finished page back when the window shrinks", async () => {
    const media = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const matchMedia = vi.fn(() => media);
    vi.stubGlobal("matchMedia", matchMedia);
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    const { container } = await renderPage("en");
    const root = container.querySelector(".sh")!;

    expect(matchMedia).toHaveBeenCalledWith(SCENES);
    expect(root).toHaveAttribute("data-live");
    expect(within(container.querySelector<HTMLElement>(".sh-form")!).getByText("Your Next Chapter")).toBeInTheDocument();

    media.matches = false;
    const [, follow] = media.addEventListener.mock.calls.find(([event]) => event === "change")!;
    follow();
    expect(root).not.toHaveAttribute("data-live");
    expect(container.querySelectorAll(".sh-window.is-lit")).toHaveLength(4);
    expect(container.querySelector<HTMLElement>(".sh-school")!.style.getPropertyValue("--draw")).toBe("");
    expect(container.querySelector<HTMLElement>(".sh-glass")!.style.getPropertyValue("--x")).toBe("50%");
  });

  it("the script and the styles pin the scenes in the same windows", () => {
    expect(css).toContain(`@media ${SCENES} {`);
  });

  // If the script never runs, nothing may stay hidden: a starting state (invisible,
  // moved or cut) is only allowed under .sh[data-live], and pinned scenes only with
  // html.js and no reduced motion.
  it("hides and pins nothing outside the guards", () => {
    const guarded = css.slice(css.indexOf("/* --- The pinned scenes"), css.indexOf("/* --- Short windows"));
    const rest = css.replace(guarded, "");
    expect(rest).not.toMatch(/\.sh-bit[^{]*\{/);
    expect(rest).not.toMatch(/position: sticky/);
    for (const rule of guarded.matchAll(/^\s*([^@{}\n][^{}]*)\{[^{}]*(?:opacity: 0[;.]|position: sticky|clip-path: inset)[^{}]*\}/gm)) {
      expect(rule[1]).toMatch(/\.sh\[data-live\]|html\.js/);
    }
  });

  // A section title stays below the top title at any width, and never under 36px.
  it("keeps the section titles smaller than the top title", () => {
    const size = (tag: string) => {
      const [min, vw, max] = css.match(new RegExp(`\\.sh ${tag} \\{ font-size: clamp\\(([\\d.]+)rem, ([\\d.]+)vw, ([\\d.]+)rem\\)`))!.slice(1).map(Number);
      return (width: number) => Math.min(Math.max(min * 16, (vw * width) / 100), max * 16);
    };
    for (let width = 320; width <= 1920; width += 8) {
      expect(size("h2")(width)).toBeLessThan(size("h1")(width));
      expect(size("h2")(width)).toBeGreaterThanOrEqual(36);
    }
  });
});
