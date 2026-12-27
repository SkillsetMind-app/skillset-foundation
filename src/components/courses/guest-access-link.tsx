"use client";

import { useState } from "react";

import { useTranslation } from "@/components/i18n/i18n-provider";
import { InlineAlert } from "@/components/ui/inline-alert";

type LinkState = "waiting" | "sending" | "sent" | "pending" | "failed" | "limited" | "noAccess";

async function requestAccessLink(fromEmail: boolean): Promise<LinkState> {
  try {
    const response = await fetch("/api/payments/guest-checkout/access-link", {
      method: "POST",
      ...(fromEmail ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: "email" }) } : {}),
    });
    if (response.ok) return "sent";
    // The paid sale has not unlocked the course yet.
    if (response.status === 409) return "pending";
    if (response.status === 403) {
      // Other 403s (a blocked request) say nothing about the purchase.
      const answer = (await response.json().catch(() => null)) as { code?: unknown } | null;
      return answer?.code === "no_access" ? "noAccess" : "failed";
    }
    return response.status === 429 ? "limited" : "failed";
  } catch {
    return "failed";
  }
}

// Thank-you page. The sign-in link goes out from the paid sale itself (Stripe
// webhook), so this page only says where it goes and offers a resend. The
// address and course come from a server-side cookie, not from here. On the
// access page the purchase e-mail leads to (`fromEmail`) nothing was sent yet:
// the button asks for the link.
export function GuestAccessLink({ maskedEmail, fromEmail = false }: { maskedEmail: string; fromEmail?: boolean }) {
  const { t } = useTranslation();
  const [state, setState] = useState<LinkState>("waiting");

  const message = t(fromEmail && state === "waiting" ? "guestCheckout.access.ready" : `guestCheckout.thanks.${state}`).replace("{email}", () => maskedEmail);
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
      {(state === "waiting" && !fromEmail) || state === "sent" ? (
        <p className="text-sm leading-6 text-[var(--color-ink-soft)]">{t("guestCheckout.thanks.checkSpam")}</p>
      ) : null}
      <button
        type="button"
        disabled={state === "sending"}
        onClick={() => {
          setState("sending");
          void requestAccessLink(fromEmail).then(setState);
        }}
        className={`${fromEmail && state !== "sent" ? "button-solid" : "button-outline"} w-full justify-center px-5 py-2.5 text-sm`}
      >
        {t(fromEmail && state !== "sent" ? "guestCheckout.access.send" : "guestCheckout.thanks.resend")}
      </button>
    </div>
  );
}
