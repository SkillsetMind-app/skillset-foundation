import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Home from "@/app/page";
import { RealCoursesProvider } from "@/components/site/real-courses";

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    refreshUser: vi.fn(),
    status: "unauthenticated",
    user: null,
    signOut: vi.fn(),
  }),
}));

// Storefront open (12 real courses from 5 teachers)? That is the contract of
// isMarketplaceOpen. It starts closed: that is today's state.
const state = vi.hoisted(() => ({ open: false, masterclassAhead: true }));
vi.mock("@/lib/data/server/public-course", () => ({ isMarketplaceOpen: async () => state.open }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

// The sections are async server components: they do not render in this synchronous
// jsdom test. Their content is checked in home.test.tsx, mounting each one with
// `render(await Section())`. Here they only mark the spot, for the order.
vi.mock("@/components/home/sections", () => {
  const spot = (name: string) =>
    function Spot() {
      return <div data-testid={name} />;
    };
  return {
    HomeNews: spot("news"),
    HomeHero: spot("hero"),
    HomeViews: spot("views"),
    HomeDoorsSection: spot("doors"),
    HomeSchool: spot("school"),
    HomeBlocks: spot("blocks"),
    HomeMoney: spot("money"),
    HomePromise: spot("promise"),
    HomePlans: spot("plans"),
    HomeFinal: spot("final"),
    isMasterclassAhead: () => state.masterclassAhead,
  };
});
vi.mock("@/components/site/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/site/home-faq", () => ({ HomeFaq: () => null }));
vi.mock("@/components/site/featured-courses", () => ({ FeaturedCourses: () => <div data-testid="marketplace" /> }));

beforeEach(() => {
  state.open = false;
  state.masterclassAhead = true;
});
afterEach(cleanup);

// The root layout passes the same answer to the header through the provider.
async function renderHome() {
  return render(<RealCoursesProvider value={state.open}>{await Home()}</RealCoursesProvider>);
}

const headerLinks = () =>
  within(screen.getByRole("navigation", { name: "Primary navigation" }))
    .getAllByRole("link")
    .map((link) => [link.textContent?.trim(), link.getAttribute("href")]);

const blocks = (container: HTMLElement) =>
  [...container.querySelector("main")!.children].map((block) => block.id || block.getAttribute("data-testid"));

describe("marketing home", () => {
  // The home menu is the same as on the other pages: links, no anchor, and Help.
  it("uses the same header as every other page while the marketplace is closed", async () => {
    await renderHome();

    expect(headerLinks()).toEqual([
      ["For creators", "/for-creators"],
      ["Pricing", "/pricing"],
      ["Promise", "/promise"],
      ["Help", "/help"],
    ]);
  });

  // Owner's decision (2026-12-30): no real course on the home. While the storefront is
  // closed nothing there is for sale and nothing links to a course page.
  it("shows no course for sale and links to none while the storefront is closed", async () => {
    const { container } = await renderHome();

    expect(container.querySelector("#courses")).toBeNull();
    expect(screen.queryByTestId("marketplace")).not.toBeInTheDocument();
    expect(container.querySelector('a[href^="/courses"]')).toBeNull();
  });

  it("opens the marketplace band and the Courses link by itself once the threshold is met", async () => {
    state.open = true;
    const { container } = await renderHome();

    expect(container.querySelector("#courses")).not.toBeNull();
    expect(screen.getByTestId("marketplace")).toBeInTheDocument();
    expect(headerLinks()[0]).toEqual(["Courses", "/courses"]);
  });

  it("keeps the blocks in order, from the promise of the page to the open door", async () => {
    const { container } = await renderHome();

    expect(blocks(container)).toEqual([
      "news", "hero", "views", "doors", "school", "blocks", "money", "promise", "plans", "faq", "final",
    ]);
  });

  it("drops the masterclass bar once the class is over", async () => {
    state.masterclassAhead = false;
    const { container } = await renderHome();

    expect(blocks(container)[0]).toBe("hero");
  });

  // Basic accessibility: one <main> landmark per page, the target of the "Skip
  // to content" that opens the bar.
  it("has exactly one <main id=\"conteudo\">, the target of skip to content", async () => {
    const { container } = await renderHome();

    const mains = container.querySelectorAll("main");
    expect(mains).toHaveLength(1);
    expect(mains[0]).toHaveAttribute("id", "conteudo");
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#conteudo");
  });
});
