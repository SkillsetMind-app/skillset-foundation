import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Amounts } from "./amounts";

afterEach(cleanup);

/** The text as it is, and the parts a browser translator is not allowed to change. */
function show(text: string) {
  const { container } = render(<p><Amounts>{text}</Amounts></p>);
  const kept = [...container.querySelectorAll('[translate="no"]')].map((node) => node.textContent);
  const elements = container.querySelectorAll("span").length;
  const result = { text: container.textContent, kept, elements };
  cleanup();
  return result;
}

/** What Chrome does: swaps every text node it may translate, trimmed, for a <font> of its own. */
function translatePage(root: Element) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    if (!node.data.trim() || node.parentElement?.closest('[translate="no"]')) continue;
    const font = document.createElement("font");
    font.textContent = `[${node.data.trim()}]`;
    node.replaceWith(font);
  }
}

const intl = (locale: string, currency: string, value: number, options: Intl.NumberFormatOptions = {}) =>
  new Intl.NumberFormat(locale, { style: "currency", currency, ...options }).format(value);

describe("Amounts", () => {
  it.each(["en", "es"])("keeps every currency as Intl writes it in %s", (locale) => {
    for (const currency of ["USD", "BRL", "INR", "EUR", "GBP", "CHF", "MXN", "JPY", "PLN"]) {
      for (const value of [0, 547, 1234.5, -20]) {
        const amount = intl(locale, currency, value);
        expect(show(amount)).toEqual({ text: amount, kept: [amount], elements: 1 });
        expect(show(`Enroll — ${amount} / month`).kept).toEqual([amount]);
      }
    }
  });

  it.each(["en", "es"])("keeps the compact amounts of the chart axis in %s", (locale) => {
    const amount = intl(locale, "USD", 2500, { notation: "compact", maximumFractionDigits: 1 });
    expect(show(amount).kept).toEqual([amount]);
  });

  it("leaves the words around an amount to the translator", () => {
    const text = "Basic is $9/month with 10% + $0.30 per sale; over US$10,000, talk to us.";
    expect(show(text)).toMatchObject({ text, kept: ["$9", "$0.30", "US$10,000"] });
  });

  it("keeps the space between a translated word and the amount", () => {
    const { container } = render(<button type="button"><Amounts>Then $9/month, or pay $97.00 today.</Amounts></button>);
    expect(container.querySelector("button")).toHaveAccessibleName("Then $9/month, or pay $97.00 today.");
    translatePage(container);
    expect(container.textContent).toBe("[Then] $9[/month, or pay] $97.00 [today.]");
  });

  it("uses one element when there is nothing to translate", () => {
    expect(show("R$100.00 · $20.00")).toMatchObject({ kept: ["R$100.00 · $20.00"], elements: 1 });
    expect(show("10% + $0.30")).toMatchObject({ kept: ["10% + $0.30"], elements: 1 });
  });

  it("leaves text without money to the translator", () => {
    for (const text of ["Free", "Unavailable", "12 lessons", "10% off", "PDF 3", "Dec 30, 2026", ""]) {
      expect(show(text)).toMatchObject({ text, kept: [] });
    }
    expect(show("iPhone 15 $999").kept).toEqual(["$999"]);
  });

  it.each([
    ["$19 / month", "$190 / year"],
    ["Enroll", "Enroll — $149.00"],
    ["Enroll — $149.00", "Opening secure checkout..."],
    ["Billed monthly", "$190 billed yearly"],
    ["Free", "$19.00"],
  ])("on a translated page, %s becomes %s with nothing left behind", (before, after) => {
    const view = render(<button type="button"><Amounts>{before}</Amounts></button>);
    for (const text of [after, before, after]) {
      translatePage(view.container);
      view.rerender(<button type="button"><Amounts>{text}</Amounts></button>);
      expect(view.container.textContent).toBe(text);
    }
  });
});

// These two only build the label: the tile that shows it protects the amount.
const PROTECTED_BY_THE_TILE = [
  "components/instructors/instructor-profile-view.tsx",
  "components/teacher/teacher-overview-metrics.tsx",
];

it("every screen that formats money keeps it out of the translator", () => {
  const formatsMoney = /style: "currency"|format(?:Money|MoneyBreakdown|Usd|UsdWhole|PlanCommission|Price|Minor)\(/;
  const src = join(process.cwd(), "src");
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"));
  const screens = files.filter((file) => formatsMoney.test(readFileSync(join(src, file), "utf8")));
  const unprotected = screens.filter((file) =>
    !/<Amounts>|translate="no"/.test(readFileSync(join(src, file), "utf8")));

  expect(screens.length).toBeGreaterThan(20);
  expect(unprotected.sort()).toEqual(PROTECTED_BY_THE_TILE);
});
