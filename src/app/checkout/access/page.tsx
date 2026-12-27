import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Mail } from "lucide-react";

import { PaymentReturnCard } from "@/components/account/payment-return-card";
import { GuestAccessLink } from "@/components/courses/guest-access-link";
import { CheckoutHeader } from "@/components/site/checkout-header";
import { getServerTranslation } from "@/lib/i18n/server";
import { decodeGuestAccessPass } from "@/lib/payments/server/guest-access-link";
import { isGuestCheckoutConfigured } from "@/lib/payments/server/guest-checkout";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerTranslation();
  return {
    title: `${t("guestCheckout.access.title")} | SkillsetMind`,
    robots: { index: false, follow: false },
    // The address carries the pass: it must not travel to another site.
    referrer: "no-referrer",
  };
}

type PageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

// Where the purchase e-mail leads once its one-hour sign-in link is dead. The
// pass signs nobody in: the button e-mails a fresh link to the account's own
// address. Nothing is sent on load, so a mail scanner opening it sends nothing.
export default async function GuestAccessPage({ searchParams }: PageProps) {
  if (!isGuestCheckoutConfigured()) notFound();
  const { t } = await getServerTranslation();
  const raw = (await searchParams)?.pass;
  const pass = decodeGuestAccessPass(raw);
  const coursePath = pass ? `/learn/courses/${encodeURIComponent(pass.courseId)}` : "/learn";

  return (
    <div className="page-shell">
      <CheckoutHeader secureLabel={t("publicCourses.checkoutSecure")} skipLabel={t("nav.skipToContent")} />
      <main id="conteudo" className="mx-auto w-full max-w-xl px-6 py-10 sm:px-8 sm:py-14">
        <PaymentReturnCard
          headingLevel={1}
          icon={<Mail aria-hidden="true" size={20} />}
          heading={t("guestCheckout.access.title")}
          body={t("guestCheckout.access.body")}
          actions={
            <div className="grid w-full gap-4">
              {pass && typeof raw === "string" ? (
                <GuestAccessLink maskedEmail={t("guestCheckout.access.buyerEmail")} pass={raw} />
              ) : (
                <p className="info-notice">{t("guestCheckout.access.invalid")}</p>
              )}
              <p className="text-sm text-[var(--color-ink-soft)]">
                {t("guestCheckout.thanks.haveAccount")}{" "}
                <Link
                  href={`/login?returnTo=${encodeURIComponent(coursePath)}`}
                  className="font-semibold text-[var(--color-primary)]"
                >
                  {t("guestCheckout.form.signIn")}
                </Link>
              </p>
            </div>
          }
        />
      </main>
    </div>
  );
}
