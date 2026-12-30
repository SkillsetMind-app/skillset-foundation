import { describe, expect, it } from "vitest";

import { installTranslationGuard } from "@/lib/dom/translation-guard";

/** What Chrome does to a text node: it leaves, and a <font> with the translation takes its place. */
function translated() {
  const parent = document.createElement("button");
  const text = document.createTextNode("Suspend access");
  parent.append(text);
  const font = document.createElement("font");
  font.textContent = "Suspender acesso";
  text.replaceWith(font);
  return { parent, text, font };
}

const icon = () => document.createElement("i");

describe("translation guard", () => {
  // One test, in this order: the first half is the crash itself, before the guard exists.
  it("keeps the DOM calls React makes from throwing on a translated page", () => {
    const before = translated();
    expect(() => before.parent.insertBefore(icon(), before.text)).toThrow();
    expect(() => before.parent.removeChild(before.text)).toThrow();

    installTranslationGuard();
    installTranslationGuard();

    const after = translated();
    const added = icon();
    expect(after.parent.insertBefore(added, after.text)).toBe(added);
    expect(added.parentNode).toBe(after.parent);
    expect(after.parent.removeChild(after.text)).toBe(after.text);
    expect(after.parent).toHaveTextContent("Suspender acesso");

    // Wrapped instead of replaced: the new node goes before the wrapper.
    const wrapped = translated();
    wrapped.font.replaceChildren(wrapped.text);
    const first = icon();
    wrapped.parent.insertBefore(first, wrapped.text);
    expect(wrapped.parent.firstChild).toBe(first);

    // Untouched pages behave as before.
    const list = document.createElement("ul");
    const [a, b] = [document.createElement("li"), document.createElement("li")];
    list.append(b);
    list.insertBefore(a, b);
    expect([...list.children]).toEqual([a, b]);
    list.removeChild(a);
    expect([...list.children]).toEqual([b]);
    list.insertBefore(a, null);
    expect([...list.children]).toEqual([b, a]);
  });
});
