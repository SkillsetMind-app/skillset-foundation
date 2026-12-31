import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RefundPolicyPage from "@/app/refund-policy/page";

// These sections became server components: they resolve the language from the
// cookie. No cookie = English, which is the text the tests below expect.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    refreshUser: vi.fn(),
    status: "unauthenticated",
    user: null,
    signOut: vi.fn(),
  }),
}));

vi.mock("@/components/site/site-footer", () => ({
  SiteFooter: () => null,
}));

afterEach(cleanup);

function readCss() {
  return readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
}

function readSource(relative: string) {
  return readFileSync(join(process.cwd(), relative), "utf8");
}

/** Body of a CSS rule, from the selector to the closing brace. */
function ruleBody(css: string, selector: string) {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector} does not exist`).toBeGreaterThan(-1);
  const end = css.indexOf("}", start);
  return css.slice(start, end);
}

describe("header: one fixed layer, no animated layout", () => {
  it("is a full-width fixed bar, not an island with a margin", () => {
    const header = ruleBody(readCss(), ".site-header");

    expect(header).toMatch(/position:\s*fixed/);
    expect(header).toMatch(/top:\s*0/);
    // The floating island had `margin: 14px 20px 0` and `top: 14px`.
    expect(header).not.toMatch(/margin/);
  });

  it("on scroll it animates only the shadow, in 150ms", () => {
    const css = readCss();
    const header = ruleBody(css, ".site-header");

    expect(header).toMatch(/transition:\s*box-shadow 150ms/);
    // No layout property in the transition: that is what made the page
    // reposition itself on every scroll frame.
    expect(header).not.toMatch(/transition:[^;]*(margin|padding|top)/);

    const scrolled = ruleBody(css, ".site-header.scrolled");
    expect(scrolled).toMatch(/box-shadow/);
    expect(scrolled).not.toMatch(/(margin|padding|top):/);
  });

  it("the inner frame is no longer a card with a shadow", () => {
    const inner = ruleBody(readCss(), ".site-header__inner");

    expect(inner).not.toMatch(/box-shadow/);
    expect(inner).not.toMatch(/border-radius/);
    expect(inner).toMatch(/min-height:\s*var\(--site-header-height\)/);
  });

  it("the strip that reserves the space uses the same measure as the bar", () => {
    const css = readCss();

    expect(css).toMatch(/--site-header-height:\s*\d+px/);
    expect(ruleBody(css, ".site-header-spacer")).toMatch(
      /height:\s*var\(--site-header-height\)/,
    );
  });

  it("the header targets are at least 44px tall", () => {
    const css = readCss();

    for (const selector of [".site-header__link", ".btn-signin", ".btn-cta-hero"]) {
      expect(ruleBody(css, selector), selector).toMatch(/min-height:\s*44px/);
    }
  });
});

describe("page background", () => {
  it("the fixed gradient behind everything is gone", () => {
    // .page-shell::before painted a `position: fixed` gradient at z-index -2
    // behind the whole page; it was what made the cards "float".
    expect(readCss()).not.toMatch(/\.page-shell::before\s*\{/);
  });
});

describe("footer", () => {
  it("is a strip with a rule on top, not a card with a shadow", () => {
    const source = readSource("src/components/site/site-footer.tsx");
    const footerTag = source.slice(
      source.indexOf("<footer"),
      source.indexOf(">", source.indexOf("<footer")),
    );

    expect(footerTag).toContain("border-t");
    expect(source).not.toContain("shadow-[var(--shadow-soft)]");
    expect(source).not.toMatch(/\brounded-(?:lg|xl|\[\d+px\]) border/);
  });
});

describe("long documents use the same frame as the other public pages", () => {
  it("the refund policy mounts PublicPage in reading mode", async () => {
    expect(readSource("src/components/site/legal-article.tsx")).toContain(
      "<PublicPage",
    );

    render(await RefundPolicyPage());

    // Same h1 as the rest of the site (.page-title), not the fixed text-6xl of the
    // old template.
    const title = screen.getByRole("heading", { level: 1 });
    expect(title).toHaveClass("page-title");
    expect(title.className).not.toMatch(/text-(5|6)xl/);

    // Reading column ~72ch, instead of a card inside a card.
    expect(document.querySelector("main")?.className).toContain("max-w-[72ch]");
  });
});

describe("the home is made of server components", () => {
  it.each(["src/components/home/sections.tsx", "src/components/home/course-screens.tsx", "src/components/site/home-faq.tsx"])(
    "%s is not a client component",
    (path) => {
      const source = readSource(path);

      expect(source).not.toContain('"use client"');
      expect(source).not.toContain("useTranslation");
    },
  );
});
