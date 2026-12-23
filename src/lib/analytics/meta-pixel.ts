// Meta Pixel, used only to learn which ads bring sign-ups. Same rule as PostHog:
// nothing loads or is sent without an explicit "Accept all", and a Global Privacy
// Control signal counts as a refusal. It records visits to the public
// acquisition pages and the creation of an account. No personal data is passed:
// autoConfig (which reads buttons and form fields) and automatic history
// tracking are both off.

import { getStoredCookieConsent } from "@/lib/consent/cookie-consent";

export const META_PIXEL_ID = "1135589905619773";

// Production only: previews, local runs and educators' own domains stay silent.
const PIXEL_HOSTS = new Set(["skillsetmind.com", "www.skillsetmind.com"]);
const PAGE_VIEW_PATHS = new Set(["/", "/pricing", "/signup"]);
// A Google sign-up leaves the page before the form can report it, so it is
// recognised on return by the age of the account.
const NEW_ACCOUNT_WINDOW_MS = 15 * 60_000;
// The pixel reports the page address, so an address carrying a personal value or
// a sign-in token is never reported.
const PRIVATE_URL = /[?&#](email|token|token_hash|access_token|refresh_token|code)=/;

type Fbq = {
  (...args: unknown[]): void;
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: Fbq;
  loaded: boolean;
  version: string;
  disablePushState: boolean;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

export function isMetaPixelHost(): boolean {
  return typeof window !== "undefined" && PIXEL_HOSTS.has(window.location.hostname);
}

function isAllowed(): boolean {
  return (
    isMetaPixelHost() &&
    !PRIVATE_URL.test(window.location.search + window.location.hash) &&
    getStoredCookieConsent() === "accepted" &&
    !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl
  );
}

/** The pixel, loaded on first allowed use; null whenever it must stay silent. */
function pixel(): Fbq | null {
  if (!isAllowed()) return null;

  if (!window.fbq) {
    // Meta's base snippet, written out: calls queue until fbevents.js arrives.
    const fbq = ((...args: unknown[]) => {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    }) as Fbq;
    fbq.queue = [];
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = "2.0";
    fbq.disablePushState = true;
    window.fbq = window._fbq = fbq;

    const script = document.createElement("script");
    script.async = true;
    script.src = "https://connect.facebook.net/en_US/fbevents.js";
    document.head.appendChild(script);

    fbq("set", "autoConfig", false, META_PIXEL_ID);
    fbq("init", META_PIXEL_ID);
  }

  // A withdrawal earlier in this page view revoked it; this undoes that.
  window.fbq("consent", "grant");
  return window.fbq;
}

/** Withdrawal: stop a loaded pixel and drop its browser identifier. */
export function revokeMetaPixel(): void {
  if (!isMetaPixelHost() || !window.fbq) return;
  window.fbq("consent", "revoke");
  document.cookie = "_fbp=; Max-Age=0; Path=/; Domain=.skillsetmind.com";
}

export function trackMetaPageView(pathname: string): void {
  if (PAGE_VIEW_PATHS.has(pathname)) pixel()?.("track", "PageView");
}

/** One CompleteRegistration per account on this browser. */
export function trackMetaRegistration(userId: string): void {
  const fbq = pixel();
  if (!fbq) return;

  const key = `skillset.meta-registration.${userId}`;
  try {
    if (window.localStorage.getItem(key)) return;
    window.localStorage.setItem(key, "1");
  } catch {
    // Storage blocked: report it anyway, a repeat is unlikely.
  }
  fbq("track", "CompleteRegistration");
}

export function trackMetaGoogleRegistration(
  user: { id: string; created_at: string; app_metadata: { provider?: string } } | null | undefined,
): void {
  if (user?.app_metadata.provider !== "google") return;
  if (Date.now() - Date.parse(user.created_at) > NEW_ACCOUNT_WINDOW_MS) return;
  trackMetaRegistration(user.id);
}
