"use client";

import { useEffect } from "react";

const clamp = (value: number) => Math.min(1, Math.max(0, value));
/** How far `value` went between `from` and `to`, from 0 to 1. */
export const span = (value: number, from: number, to: number) => clamp((value - from) / (to - from));

/**
 * The scroll of the home. The server sends the whole page finished (screens filled in, windows
 * lit, doors open) and the CSS gives the pinned scenes their height; this island only sets
 * custom properties and classes on that markup, never text, so React and the browser
 * translator do not fight over it. With reduced motion only the slider works, by hand.
 */
export function HomeScenes() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".sh");
    if (!root) return;
    const one = (selector: string) => root.querySelector<HTMLElement>(selector);
    const all = (selector: string) => [...root.querySelectorAll<HTMLElement | SVGElement>(selector)];
    const views = one(".sh-views");
    const glass = one(".sh-glass");
    const split = one(".sh-glass input") as HTMLInputElement | null;
    const school = one(".sh-school");
    const path = one(".sh-path");
    const final = one(".sh-final");
    if (!views || !glass || !split || !school || !path || !final) return;

    // The scroll moves the edge until a hand takes it.
    let held = false;
    const setSplit = (x: number) => {
      glass.style.setProperty("--x", `${x}%`);
      views.style.setProperty("--you", String(0.45 + 0.55 * clamp(x / 40)));
      views.style.setProperty("--them", String(0.45 + 0.55 * clamp((100 - x) / 40)));
    };
    const onInput = () => {
      held = true;
      setSplit(Number(split.value));
    };
    split.addEventListener("input", onInput);

    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return () => split.removeEventListener("input", onInput);
    }

    const bits = all(".sh-bit");
    const windows = all(".sh-window");
    const halos = all(".sh-halo");
    const lights = all(".sh-lights li");
    const hits = all(".sh-path li");
    /** 0 when the pinned part of the section locks, 1 when it lets go. */
    const through = (section: HTMLElement) => {
      const pin = section.querySelector<HTMLElement>(".sh-pin");
      const { top, height } = section.getBoundingClientRect();
      const inset = pin ? parseFloat(getComputedStyle(pin).top) || 0 : 0;
      return clamp((inset - top) / Math.max(1, height - (pin?.offsetHeight ?? 0)));
    };

    let queued = 0;
    let lit = -1;
    let built = -1;

    const frame = () => {
      queued = 0;
      const tall = window.innerHeight;

      const v = through(views);
      if (v <= 0 || v >= 1) held = false;
      if (!held) {
        const x = 100 - 100 * span(v, 0.3, 0.86);
        split.value = String(x);
        setSplit(x);
      }
      // The builder fills itself in while the section arrives; then the edge crosses.
      const b = Math.round(span(tall * 0.7 - views.getBoundingClientRect().top, 0, tall * 1.05) * 100) / 100;
      if (b !== built) {
        built = b;
        bits.forEach((bit) => bit.classList.toggle("is-in", b >= Number(bit.dataset.at)));
        views.style.setProperty("--typed", String(span(b, 0.02, 0.2)));
        views.classList.toggle("is-published", b >= 0.97);
      }

      school.style.setProperty("--draw", String(span(tall * 0.75 - school.getBoundingClientRect().top, 0, tall * 0.9)));
      const on = Math.min(5, Math.floor(through(school) * 6.2 + 0.6));
      if (on !== lit) {
        lit = on;
        for (const group of [windows, halos, lights]) group.forEach((el, i) => el.classList.toggle("is-lit", i < on));
        school.classList.toggle("is-open", on === 5);
      }

      const go = span(tall * 0.82 - path.getBoundingClientRect().top, 0, tall * 0.42);
      path.style.setProperty("--go", String(go));
      hits.forEach((step, i) => step.classList.toggle("is-hit", go > 0 && go >= i / 2 - 0.02));

      final.style.setProperty("--shut", String(1 - span(through(final), 0.05, 0.62)));
    };
    const ask = () => {
      if (!queued) queued = requestAnimationFrame(frame);
    };

    const scenes = all(".sh-scene");
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-on");
          seen.unobserve(entry.target);
        }
      },
      { threshold: 0.3 },
    );
    scenes.forEach((scene) => seen.observe(scene));

    frame();
    root.dataset.live = "";
    window.addEventListener("scroll", ask, { passive: true });
    window.addEventListener("resize", ask);
    return () => {
      split.removeEventListener("input", onInput);
      window.removeEventListener("scroll", ask);
      window.removeEventListener("resize", ask);
      cancelAnimationFrame(queued);
      seen.disconnect();
      delete root.dataset.live;
    };
  }, []);

  return null;
}
