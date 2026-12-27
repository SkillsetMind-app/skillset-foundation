"use client";

import { useState } from "react";

import { useTranslation } from "@/components/i18n/i18n-provider";
import { InlineAlert } from "@/components/ui/inline-alert";

type LinkState = "waiting" | "sending" | "sent" | "pending" | "failed" | "limited" | "noAccess";

async function requestAccessLink(pass?: string): Promise<LinkState> {
  try {
    const response = await fetch("/api/payments/guest-checkout/access-link", {
      method: "POST",
      ...(pass ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pass }) } : {}),
    });
    if (response.ok) return "sent";
    // The paid sale has not unlocked the course yet.
    if (response.status === 409) return "pending";
    if (response.status === 403) return "noAccess";
    return response.status === 429 ? "limited" : "failed";
  } catch {
    return "failed";
  }
}

// Thank-you page. The sign-in link goes out from the paid sale itself (Stripe
// webhook), so this page only says where it goes and offers a resend. The
// address and course come from the server-side cookie, not from here. With a
// `pass` (the access page the purchase e-mail points to) nothing was sent yet:
// the button asks for the link, and the pass says which account and course.
export function GuestAccessLink({ maskedEmail, pass }: { maskedEmail: string; pass?: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<LinkState>("waiting");

  const message = t(pass && state === "waiting" ? "guestCheckout.access.ready" : `guestCheckout.thanks.${state}`).replace("{email}", () => maskedEmail);
  return (
    <div className="grid gap-4">
      {/* Failure: the house error notice (icon, background that follows the theme). */}
      {state === "failed" || state === "limited" || state === "noAccess" ? (
        <InlineAlert tone="error">{message}</InlineAlert>
      ) : (
        <p role="status" className="info-notice">
          {message}
        </p>
      )}
      {(state === "waiting" && !pass) || state === "sent" ? (
        <p className="text-sm leading-6 text-[var(--color-ink-soft)]">{t("guestCheckout.thanks.checkSpam")}</p>
      ) : null}
      <button
        type="button"
        disabled={state === "sending"}
        onClick={() => {
          setState("sending");
          void requestAccessLink(pass).then(setState);
        }}
        className={`${pass && state !== "sent" ? "button-solid" : "button-outline"} w-full justify-center px-5 py-2.5 text-sm`}
      >
        {t(pass && state !== "sent" ? "guestCheckout.access.send" : "guestCheckout.thanks.resend")}
      </button>
    </div>
  );
}
