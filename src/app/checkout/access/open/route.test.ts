import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/checkout/access/open/route";
import { encodeGuestAccessPass, GUEST_ACCESS_COOKIE } from "@/lib/payments/server/guest-access-link";

const open = (pass: string) => GET(new NextRequest(`https://www.skillsetmind.com/checkout/access/open?pass=${encodeURIComponent(pass)}`));

describe("get a new link, from the purchase e-mail", () => {
  beforeEach(() => vi.stubEnv("GUEST_CHECKOUT_COOKIE_SECRET", "cookie-secret"));
  afterEach(() => vi.unstubAllEnvs());

  it("moves the pass from the address into an HttpOnly cookie", () => {
    const pass = encodeGuestAccessPass({ userId: "buyer-1", courseId: "course_1" })!;
    const response = open(pass);
    expect(response.headers.get("location")).toBe("https://www.skillsetmind.com/checkout/access");
    expect(response.cookies.get(GUEST_ACCESS_COOKIE)).toMatchObject({ value: pass, httpOnly: true, sameSite: "lax" });
  });

  it("keeps nothing from a forged pass", () => {
    expect(open("forged.pass").cookies.get(GUEST_ACCESS_COOKIE)?.value).toBeFalsy();
  });
});
