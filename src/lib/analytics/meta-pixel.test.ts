// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.skillsetmind.com/signup"}
import { beforeEach, describe, expect, it } from "vitest";

import {
  trackMetaGoogleRegistration,
  trackMetaPageView,
  trackMetaRegistration,
} from "@/lib/analytics/meta-pixel";

const CONSENT_KEY = "skillset.cookie-consent.v2";

// fbevents.js never loads here, so every call stays in the queue.
const tracked = () =>
  (window.fbq?.queue ?? []).filter((call) => call[0] === "track").map((call) => call[1]);

describe("Meta Pixel", () => {
  beforeEach(() => {
    delete window.fbq;
    window.localStorage.clear();
    document.head.innerHTML = "";
  });

  it("loads nothing without an explicit accept", () => {
    trackMetaPageView("/signup");
    trackMetaRegistration("user-1");
    window.localStorage.setItem(CONSENT_KEY, "rejected");
    trackMetaPageView("/signup");

    expect(window.fbq).toBeUndefined();
    expect(document.head.querySelector("script")).toBeNull();
  });

  it("never reports an address that carries a personal value", () => {
    window.localStorage.setItem(CONSENT_KEY, "accepted");
    window.history.pushState(null, "", "/signup?email=someone@example.com");
    trackMetaPageView("/signup");
    window.history.pushState(null, "", "/signup");

    expect(window.fbq).toBeUndefined();
  });

  it("reports acquisition pages only, and one registration per account", () => {
    window.localStorage.setItem(CONSENT_KEY, "accepted");
    trackMetaPageView("/signup");
    trackMetaPageView("/learn/some-course");
    trackMetaRegistration("user-1");
    trackMetaRegistration("user-1");

    expect(tracked()).toEqual(["PageView", "CompleteRegistration"]);
  });

  it("counts a Google account only while it is new", () => {
    window.localStorage.setItem(CONSENT_KEY, "accepted");
    const google = { app_metadata: { provider: "google" } };
    trackMetaGoogleRegistration({ ...google, id: "old", created_at: "2026-01-01T00:00:00Z" });
    trackMetaGoogleRegistration({
      id: "email",
      created_at: new Date().toISOString(),
      app_metadata: { provider: "email" },
    });
    expect(tracked()).toEqual([]);

    trackMetaGoogleRegistration({ ...google, id: "new", created_at: new Date().toISOString() });
    expect(tracked()).toEqual(["CompleteRegistration"]);
  });
});
