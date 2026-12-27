import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { Mail } from "lucide-react";

import { PaymentReturnCard } from "@/components/account/payment-return-card";
import { GuestAccessLink } from "@/components/courses/guest-access-link";
import { CheckoutHeader } from "@/components/site/checkout-header";
import { getServerTranslation } from "@/lib/i18n/server";
import { decodeGuestAccessPass, GUEST_ACCESS_COOKIE } from "@/lib/payments/server/guest-access-link";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getServerTranslation();
  return {
    title: `${t("guestCheckout.access.title")} | SkillsetMind`,
    robots: { index: false, follow: false },
  };
}

// Where the purchase e-mail leads once its one-hour sign-in link is dead. The
// pass (cookie, set by ./open or /auth/confirm) signs nobody in: the button
// e-mails a fresh link to the account's own address. Stays up with guest
// checkout switched off, because past buyers still need their course.
export default async function GuestAccessPage() {
  const { t } = await getServerTranslation();
  const pass = decodeGuestAccessPass((await cookies()).get(GUEST_ACCESS_COOKIE)?.value);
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
              {pass ? (
                <GuestAccessLink maskedEmail={t("guestCheckout.access.buyerEmail")} fromEmail />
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
