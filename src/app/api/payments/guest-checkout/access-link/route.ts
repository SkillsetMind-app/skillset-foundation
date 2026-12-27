import { NextResponse, type NextRequest } from "next/server";

import { enforceRateLimit, PaymentError, paymentErrorResponse } from "@/lib/payments/server/auth";
import { decodeGuestAccessPass, GUEST_ACCESS_COOKIE, reportLostSignInLink, secureForeignUnconfirmedAccount } from "@/lib/payments/server/guest-access-link";
import {
  decodeGuestCheckoutCookie,
  findAuthUserIdByEmail,
  GUEST_CHECKOUT_COOKIE,
  isBuyerAccountBlocked,
  isGuestCheckoutConfigured,
  isPlatformRequest,
  sendGuestAccessLink,
} from "@/lib/payments/server/guest-checkout";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { rateLimitKeyFromIp, rateLimitKeyFromValue } from "@/lib/supabase/rate-limit";

const HOUR_MS = 60 * 60 * 1000;
const PAYMENT_PENDING = {
  error: "Your payment is still being confirmed. Your link will be sent as soon as it is.",
  code: "payment_pending",
} as const;
const NO_ACCESS = { error: "This link no longer opens the course.", code: "no_access" } as const;

// POST /api/payments/guest-checkout/access-link — resends the sign-in link
// from the thank-you page, once the paid sale has unlocked the course (the
// webhook already sent the first one), and from the access page the purchase
// e-mail points to. The account and course come only from something this server
// signed: the pass from that e-mail (kept in a cookie), or the cookie this browser got at checkout.
// The link always goes to the account's own address.
export async function POST(request: NextRequest) {
  // `from: "email"`: the access page the purchase e-mail leads to. It keeps
  // working with guest checkout switched off: those sales are already paid.
  const body = (await request.json().catch(() => null)) as { from?: unknown } | null;
  const fromEmail = body?.from === "email";
  if ((!fromEmail && !isGuestCheckoutConfigured()) || !isPlatformRequest(request)) {
    return NextResponse.json({ error: "Not found.", code: "guest_checkout_disabled" }, { status: 404 });
  }
  const pass = fromEmail ? decodeGuestAccessPass(request.cookies.get(GUEST_ACCESS_COOKIE)?.value) : null;
  const pending = fromEmail ? null : decodeGuestCheckoutCookie(request.cookies.get(GUEST_CHECKOUT_COOKIE)?.value);
  const courseId = pass?.courseId ?? pending?.courseId;
  if (!courseId) {
    return NextResponse.json({ error: "No recent checkout.", code: "no_pending_checkout" }, { status: 404 });
  }

  try {
    await enforceRateLimit(rateLimitKeyFromIp(request, "guest_access_link_ip"), 10, HOUR_MS);
    const admin = getSupabaseAdminClient();
    if (pending) await enforceRateLimit(rateLimitKeyFromValue("guest_access_link_email", pending.email), 3, HOUR_MS);
    // Only after the webhook unlocked the course for this account.
    const userId = pass?.userId ?? (pending ? await findAuthUserIdByEmail(admin, pending.email) : null);
    if (!userId) return NextResponse.json(PAYMENT_PENDING, { status: 409 });
    const { data: enrollment, error: enrollmentError } = await admin
      .from("enrollments")
      .select("status")
      .eq("id", `${userId}__${courseId}`)
      .maybeSingle();
    if (enrollmentError) throw new Error(enrollmentError.message);
    if (!["active", "completed"].includes(String(enrollment?.status))) {
      // A pass only exists after a paid sale, so here the access ended (refund).
      return pass
        ? NextResponse.json(NO_ACCESS, { status: 403 })
        : NextResponse.json(PAYMENT_PENDING, { status: 409 });
    }
    // Suspended: the link could not open anything.
    if (await isBuyerAccountBlocked(admin, userId)) return NextResponse.json(NO_ACCESS, { status: 403 });
    // An unconfirmed account made some other way gets a new random password
    // (unless the paid sale already did it) before the link goes out.
    const { data: account, error: accountError } = await admin.auth.admin.getUserById(userId);
    const email = account?.user?.email;
    if (accountError || !account?.user || !email) throw new Error("Guest buyer account could not be read.");
    if (pass) await enforceRateLimit(rateLimitKeyFromValue("guest_access_link_email", email), 3, HOUR_MS);
    if ((await secureForeignUnconfirmedAccount(admin, account.user)) === "failed") {
      reportLostSignInLink("guest_checkout", courseId, userId, "password_not_replaced");
      return NextResponse.json({ error: "The link could not be sent. Please try again.", code: "send_failed" }, { status: 502 });
    }
    // The platform-wide ceiling is counted inside sendGuestAccessLink.
    const result = await sendGuestAccessLink(admin, { userId, email, courseId });
    if (result === "limited") throw new PaymentError("Too many attempts. Please wait before trying again.", 429);
    return result === "sent"
      ? NextResponse.json({ status: "sent" })
      : NextResponse.json({ error: "The link could not be sent. Please try again.", code: "send_failed" }, { status: 502 });
  } catch (error) {
    return paymentErrorResponse(error);
  }
}
