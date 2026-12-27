import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import type { User } from "@supabase/supabase-js";

import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/i18n/config";
import { notifyOps } from "@/lib/ops/alert";
import { getAppUrl } from "@/lib/payments/server/app-url";
import { sendPurchaseAccessEmail, type PurchaseSignIn } from "@/lib/payments/server/purchase-access-email";
import type { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { runRateLimit } from "@/lib/supabase/rate-limit";

// The passwordless sign-in link guest checkout buyers get. Kept apart from the
// rest of the guest checkout code so the Stripe webhook can send it without
// pulling in the checkout route's dependencies.

type Admin = ReturnType<typeof getSupabaseAdminClient>;

/** Marks accounts guest checkout created (user_metadata, and app_metadata, which only the server writes). */
export const GUEST_CHECKOUT_ORIGIN = "guest_checkout";

// One platform-wide ceiling for every sign-in link guest checkout mints (the
// checkout route, the resends and the paid-sale webhook).
const AUTH_EMAIL_KEY = "guest_auth_email_global";
const AUTH_EMAIL_PER_HOUR = 200;
const HOUR_MS = 60 * 60 * 1000;

export type GuestAccessLinkResult = "sent" | "limited" | "failed";

/**
 * A random password the project's Auth password rules always accept: 256 random
 * bits (base64url) plus one lowercase letter, one uppercase letter, one digit
 * and one symbol, since the rules require all four classes and base64url
 * alone does not always carry a symbol. Nobody is meant to know it; access
 * goes by e-mail link or password recovery.
 */
export function randomStrongPassword(): string {
  return `${randomBytes(32).toString("base64url")}aA1!`;
}

/** app_metadata mark: the paid guest checkout sale replaced this account's password. */
export const PAID_GUEST_RESET_MARK = "guest_password_reset_at";

// The access e-mail stays in the inbox long after its one-hour sign-in link is
// dead, so it also carries this signed pass: it signs nobody in, it only lets
// its holder ask for a fresh link, sent to the account's own address.
function signAccessPass(payload: string): string {
  return createHmac("sha256", process.env.GUEST_CHECKOUT_COOKIE_SECRET ?? "")
    .update(`guest-access-pass:${payload}`)
    .digest("base64url");
}

export function encodeGuestAccessPass(value: { userId: string; courseId: string }): string | null {
  if (!process.env.GUEST_CHECKOUT_COOKIE_SECRET) return null;
  const payload = Buffer.from(JSON.stringify({ u: value.userId, c: value.courseId })).toString("base64url");
  return `${payload}.${signAccessPass(payload)}`;
}

export function decodeGuestAccessPass(raw: unknown): { userId: string; courseId: string } | null {
  if (typeof raw !== "string" || raw.length > 1000 || !process.env.GUEST_CHECKOUT_COOKIE_SECRET) return null;
  const [payload, signature, extra] = raw.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(signAccessPass(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; c?: unknown };
    return typeof data.u === "string" && typeof data.c === "string" ? { userId: data.u, courseId: data.c } : null;
  } catch {
    return null;
  }
}

// The pass never stays in a page address: analytics records addresses. The
// e-mail's link goes through a redirect that moves it into this cookie.
export const GUEST_ACCESS_COOKIE = "sm_guest_access";
export const GUEST_ACCESS_PAGE = "/checkout/access";

/** Address in the e-mail: keeps the pass in the cookie, then opens the page that sends a new link. */
function guestAccessOpenUrl(pass: string): string {
  return `${getAppUrl()}${GUEST_ACCESS_PAGE}/open?pass=${encodeURIComponent(pass)}`;
}

export function guestAccessCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: 2 * 60 * 60,
  };
}

type GuestBuyer = { userId: string; email: string; courseId: string };

/**
 * A one-use sign-in link straight to the course. Supabase only mints it (no
 * Auth e-mail goes out), the same way as the confirmation reminder: opening it
 * confirms the address and signs the person in. Never creates an account.
 * Counts against the shared ceiling; over it, or with the limiter down,
 * nothing is minted.
 */
async function mintGuestAccess(
  admin: Admin,
  { userId, email, courseId }: GuestBuyer,
): Promise<{ access: PurchaseSignIn; locale: Locale } | "limited" | "failed"> {
  try {
    const { error: limitError } = await runRateLimit(AUTH_EMAIL_KEY, AUTH_EMAIL_PER_HOUR, HOUR_MS);
    if (limitError) {
      if (limitError.message?.includes("RATE_LIMIT")) return "limited";
      console.error("[guest-checkout] access link not sent: rate limiter unavailable");
      return "failed";
    }
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const hash = data?.properties?.hashed_token;
    // The link must belong to the account that holds the course.
    if (error || !hash || data.user?.id !== userId) {
      console.error("[guest-checkout] access link not sent", { status: error?.status ?? null, code: error?.code ?? null });
      return "failed";
    }
    const pass = encodeGuestAccessPass({ userId, courseId });
    const query = new URLSearchParams({
      token_hash: hash,
      type: "email",
      next: `/learn/courses/${encodeURIComponent(courseId)}`,
      ...(pass ? { pass } : {}),
    });
    const locale = data.user.user_metadata?.locale;
    return {
      access: {
        url: `${getAppUrl()}/auth/confirm?${query}`,
        renewUrl: pass ? guestAccessOpenUrl(pass) : null,
      },
      locale: isLocale(locale) ? locale : DEFAULT_LOCALE,
    };
  } catch {
    return "failed";
  }
}

/** A fresh sign-in link on request (thank-you page, access page, or buying a course again). */
export async function sendGuestAccessLink(admin: Admin, buyer: GuestBuyer): Promise<GuestAccessLinkResult> {
  if (!process.env.RESEND_API_KEY) {
    console.error("[guest-checkout] access link not sent: RESEND_API_KEY is not set");
    return "failed";
  }
  try {
    const { data: course, error } = await admin.from("courses").select("title").eq("id", buyer.courseId).maybeSingle();
    if (error || !course?.title) return "failed";
    const minted = await mintGuestAccess(admin, buyer);
    if (typeof minted === "string") return minted;
    await sendPurchaseAccessEmail({
      email: buyer.email,
      courseTitle: course.title,
      courseUrl: `${getAppUrl()}/learn/courses/${encodeURIComponent(buyer.courseId)}`,
      locale: minted.locale,
      idempotencyKey: `guest-access:${randomUUID()}`,
      signIn: minted.access,
      resend: true,
    });
    return "sent";
  } catch (error) {
    // "Resend answered 503." or a network error: no address in either.
    console.error("[guest-checkout] access link not sent", error instanceof Error ? error.message : "unknown");
    return "failed";
  }
}

/**
 * A sign-in link that did not go out, for operations. Ids only: never the
 * buyer's address. `where` names the caller: the paid-sale webhook or one of
 * the guest checkout routes.
 */
export function reportLostSignInLink(
  where: "stripe.webhook" | "guest_checkout" | "teach.course_access",
  courseId: string,
  userId: string,
  result: string,
): void {
  console.error("Guest checkout sign-in link not sent", { where, courseId, userId, result });
  notifyOps({
    event: `${where}.guest_sign_in_link_failed`,
    severity: "warn",
    summary: result === "password_not_replaced"
      ? "An unconfirmed account made outside guest checkout holds this course, but its password could not be replaced, so no sign-in link went out. Replace the account's password by hand, or point the buyer to password recovery."
      : "A guest checkout buyer has the course but the sign-in link did not go out. Their access email leads to the page that sends a new one.",
    context: { courseId, userId, result },
  });
}

/**
 * Before any sign-in link goes to it: an account made some other way (not by
 * guest checkout) that never confirmed its e-mail, and was not through this
 * yet, gets a new random password, marked in app_metadata. The address is still
 * unproven, so access goes by the link. Every other account is left as it is.
 */
export async function secureForeignUnconfirmedAccount(
  admin: Admin,
  account: Pick<User, "id" | "email_confirmed_at" | "app_metadata">,
): Promise<"ok" | "failed"> {
  const meta = account.app_metadata ?? {};
  if (account.email_confirmed_at || meta.created_via === GUEST_CHECKOUT_ORIGIN || meta[PAID_GUEST_RESET_MARK]) return "ok";
  try {
    const { error } = await admin.auth.admin.updateUserById(account.id, {
      password: randomStrongPassword(),
      app_metadata: { [PAID_GUEST_RESET_MARK]: new Date().toISOString() },
    });
    return error ? "failed" : "ok";
  } catch {
    return "failed";
  }
}

/**
 * The sign-in link a paid sale puts inside its access e-mail, once the course
 * is unlocked, or null when the buyer signs in as usual:
 * - an account guest checkout created gets one (it may have no password, so a
 *   plain course link can lead nowhere);
 * - a sale that came through guest checkout (checkout_origin "guest") to an
 *   account made some other way that never confirmed its e-mail goes through
 *   secureForeignUnconfirmedAccount first, then gets one.
 * Never throws and never undoes the sale. A link that could not be made is
 * reported to operations with ids only, and the e-mail then leads to the page
 * that sends a new one.
 */
export async function guestSignInForPurchase(
  admin: Admin,
  buyer: Pick<User, "id" | "email" | "email_confirmed_at" | "app_metadata">,
  courseId: string,
  fromGuestCheckout = false,
): Promise<PurchaseSignIn | null> {
  if (!buyer.email) return null;
  const guestAccount = buyer.app_metadata?.created_via === GUEST_CHECKOUT_ORIGIN;
  if (!guestAccount && (!fromGuestCheckout || buyer.email_confirmed_at)) return null;
  if (!process.env.RESEND_API_KEY) {
    // The e-mail is about to be skipped, and it is this buyer's only way in.
    reportLostSignInLink("stripe.webhook", courseId, buyer.id, "email_provider_not_configured");
    return null;
  }
  const secured = await secureForeignUnconfirmedAccount(admin, buyer);
  const minted = secured === "failed"
    ? "password_not_replaced"
    : await mintGuestAccess(admin, { userId: buyer.id, email: buyer.email, courseId });
  if (typeof minted !== "string") return minted.access;
  reportLostSignInLink("stripe.webhook", courseId, buyer.id, minted);
  // The access page runs the same account check again before any link goes out.
  const pass = encodeGuestAccessPass({ userId: buyer.id, courseId });
  return pass ? { url: null, renewUrl: guestAccessOpenUrl(pass) } : null;
}
