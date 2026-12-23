"use client";

import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import {
  isMetaPixelHost,
  revokeMetaPixel,
  trackMetaGoogleRegistration,
  trackMetaPageView,
} from "@/lib/analytics/meta-pixel";
import { getStoredCookieConsent, subscribeCookieConsent } from "@/lib/consent/cookie-consent";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export function MetaPixel() {
  const pathname = usePathname();
  const consent = useSyncExternalStore(subscribeCookieConsent, getStoredCookieConsent, () => null);

  useEffect(() => {
    if (!isMetaPixelHost()) return;
    if (consent !== "accepted") {
      revokeMetaPixel();
      return;
    }
    trackMetaPageView(pathname);
    void getSupabaseBrowserClient()
      .auth.getSession()
      .then(({ data }) => trackMetaGoogleRegistration(data.session?.user));
  }, [consent, pathname]);

  return null;
}
