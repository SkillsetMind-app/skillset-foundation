"use client";

import { useTranslation } from "@/components/i18n/i18n-provider";

import Link from "next/link";
import { useSyncExternalStore } from "react";

import {
  setStoredCookieConsent,
  shouldShowCookieBanner,
  subscribeCookieConsent,
  type CookieConsentDecision,
} from "@/lib/consent/cookie-consent";
import { applyAnalyticsConsent } from "@/lib/posthog/client";
import { brand } from "@/data/brand";

// Publishes the banner's height, so the phone's price-and-buy bar can sit on
// top of it instead of behind it (.course-buy-float in globals.css).
function publishHeight(banner: HTMLDivElement) {
  const root = document.documentElement;
  const update = () => root.style.setProperty("--cookie-consent-height", `${banner.offsetHeight}px`);
  update();
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
  observer?.observe(banner);
  return () => {
    observer?.disconnect();
    root.style.removeProperty("--cookie-consent-height");
  };
}

export function CookieConsent() {
  const { t } = useTranslation();
  // Derive visibility from the consent store. The server snapshot is always
  // "false" so the banner is never part of the server markup; after hydration
  // the client re-reads localStorage and shows it only when still undecided.
  // This is SSR-safe and avoids calling setState inside an effect.
  const visible = useSyncExternalStore(
    subscribeCookieConsent,
    shouldShowCookieBanner,
    () => false,
  );

  function decide(decision: CookieConsentDecision) {
    setStoredCookieConsent(decision);
    applyAnalyticsConsent(decision === "accepted");
  }

  if (!visible) {
    return null;
  }

  return (
    <div
      ref={publishHeight}
      role="dialog"
      aria-modal="false"
      aria-label={t("publicPages.cookies.cookie_preferences")}
      className="cookie-consent"
    >
      <div className="cookie-consent__inner">
        <p className="cookie-consent__text">
          {brand.name} {t("publicPages.cookies.uses_cookies_to_keep_you_signed")}{" "}
          <Link href="/legal/privacy" className="cookie-consent__link">
            {t("publicPages.cookies.privacy_policy")}
          </Link>
          .
        </p>
        {/* Only two choices, with the same weight. "Manage preferences" was a
            link dressed as a button to the privacy policy, the same
            destination as the link in the text: it did not manage anything and, on the phone,
            took up a whole line of the notice. */}
        <div className="cookie-consent__actions">
          <button
            type="button"
            onClick={() => decide("rejected")}
            className="button-outline px-4 py-2 text-sm"
          >
            {t("publicPages.cookies.reject_non_essential")}
          </button>
          <button
            type="button"
            onClick={() => decide("accepted")}
            className="button-solid px-4 py-2 text-sm"
          >
            {t("publicPages.cookies.accept_all")}
          </button>
        </div>
      </div>
    </div>
  );
}
