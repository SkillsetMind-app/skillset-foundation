import { NextResponse, type NextRequest } from "next/server";

import {
  decodeGuestAccessPass,
  GUEST_ACCESS_COOKIE,
  GUEST_ACCESS_PAGE,
  guestAccessCookieOptions,
} from "@/lib/payments/server/guest-access-link";

// "Get a new link" in the purchase e-mail. Moves the pass from the address into
// a cookie and opens the page without it, so analytics never records it. Signs
// nobody in and sends nothing: a mail scanner may open it safely.
export function GET(request: NextRequest) {
  const { origin, searchParams } = new URL(request.url);
  const response = NextResponse.redirect(`${origin}${GUEST_ACCESS_PAGE}`);
  const raw = searchParams.get("pass");
  if (raw && decodeGuestAccessPass(raw)) {
    response.cookies.set(GUEST_ACCESS_COOKIE, raw, guestAccessCookieOptions());
  } else {
    // Never leave another purchase's pass behind a broken link.
    response.cookies.delete(GUEST_ACCESS_COOKIE);
  }
  return response;
}
