import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CoursesPage from "@/app/courses/page";
import InstructorsPage from "@/app/instructors/page";

const state = vi.hoisted(() => ({ open: false }));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
// As in Next: redirect() throws, so nothing after it runs.
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("@/lib/data/server/public-course", () => ({ isMarketplaceOpen: async () => state.open }));
// The bar and the footer have their own tests; the store is a client and fetches in the browser.
vi.mock("@/components/site/site-nav", () => ({ SiteNav: () => null }));
vi.mock("@/components/site/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/courses/course-marketplace", () => ({ CourseMarketplace: () => <div data-testid="marketplace" /> }));
vi.mock("@/components/instructors/instructors-directory", () => ({ InstructorsDirectory: () => <div data-testid="directory" /> }));

afterEach(() => {
  cleanup();
  state.open = false;
});

describe("the store", () => {
  it.each([["/courses", CoursesPage], ["/instructors", InstructorsPage]])("closed, %s leads to the home", async (_path, Page) => {
    await expect(Page()).rejects.toThrow(/^redirect \/$/);
  });

  it("open, shows the courses and the instructors", async () => {
    state.open = true;
    render(await CoursesPage());
    expect(screen.getByRole("heading", { level: 1, name: "Find the right course." })).toBeInTheDocument();
    expect(screen.getByTestId("marketplace")).toBeInTheDocument();

    render(await InstructorsPage());
    expect(screen.getByTestId("directory")).toBeInTheDocument();
  });

  // A new button to the store that forgets to ask whether it is open.
  it("every door in the code asks whether the store is open", () => {
    const src = join(process.cwd(), "src");
    const doors = readdirSync(src, { recursive: true, encoding: "utf8" })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
      .map((file) => [file, readFileSync(join(src, file), "utf8")] as const)
      .filter(([, source]) => /href(?:=|: )"\/(?:courses|instructors)"/.test(source));

    expect(doors.length).toBeGreaterThan(3);
    expect(doors.filter(([, source]) => !/useHasRealCourses|isMarketplaceOpen/.test(source)).map(([file]) => file)).toEqual([
      // Only on the home while the store is open (marketing.test.tsx).
      "components/site/featured-courses.tsx",
    ]);
  });
});
