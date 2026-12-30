import { NextResponse } from "next/server";

import { alertOnFailure } from "@/lib/cron/alert-on-failure";
import { isCronRequest } from "@/lib/cron/authorized";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

// GET /api/cron/disposable-domains — refreshes the list of throwaway email domains the
// database refuses (is_disposable_email). New ones appear every day.
//
// The list is somebody else's file: it is checked before use. A failure keeps the list
// we already have.

export const dynamic = "force-dynamic";

// https://github.com/disposable-email-domains/disposable-email-domains (CC0).
const SOURCE = "https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf";
const MIN = 5_000;
const MAX = 60_000;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/**
 * Mailboxes real people use, and the relays that hide a real one behind an alias. A
 * mistake in the list, or someone tampering with it, must never lock them out.
 */
const NEVER_BLOCK = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "ymail.com", "rocketmail.com", "aol.com", "icloud.com", "me.com", "mac.com",
  "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de", "gmx.net", "web.de", "mail.com",
  "zoho.com", "fastmail.com", "tutanota.com", "tuta.io", "yandex.com", "comcast.net", "verizon.net",
  "att.net", "sbcglobal.net", "bellsouth.net", "cox.net", "btinternet.com", "orange.fr", "uol.com.br",
  "bol.com.br", "terra.com.br", "hotmail.co.uk", "yahoo.co.uk", "yahoo.com.br", "outlook.es", "hotmail.es",
  "privaterelay.appleid.com", "duck.com", "mozmail.com", "relay.firefox.com", "simplelogin.com", "passmail.net",
  "skillsetmind.com",
]);

export const GET = alertOnFailure("disposable-domains", run);

async function run(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const failed = (reason: string, detail?: string) => {
    console.error("Disposable domains not refreshed", reason, detail ?? "");
    return NextResponse.json({ ok: false, reason }, { status: 500 });
  };

  let text: string;
  try {
    const response = await fetch(SOURCE, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return failed("source_answered", String(response.status));
    text = await response.text();
  } catch (error) {
    return failed("source_unreachable", error instanceof Error ? error.message : undefined);
  }

  const lines = text.split("\n").map((line) => line.trim().toLowerCase()).filter((line) => line && !line.startsWith("#"));
  const listed = [...new Set(lines.filter((line) => DOMAIN.test(line) && line.length <= 253))];
  // An error page, a cut download or another format is not a list.
  if (listed.length < MIN || listed.length > MAX || listed.length < lines.length * 0.95) {
    return failed("list_looks_wrong", `${listed.length} of ${lines.length}`);
  }
  // A blocked parent blocks its subdomains, so the parents of the relays stay out too.
  const isProtected = (domain: string) => [...NEVER_BLOCK].some((name) => name === domain || name.endsWith(`.${domain}`));
  const domains = listed.filter((domain) => !isProtected(domain));

  let admin;
  try {
    admin = getSupabaseAdminClient();
  } catch {
    return failed("service_role_missing");
  }
  const { data: total, error } = await admin.rpc("replace_disposable_email_domains", { p_domains: domains });
  if (error) return failed("not_saved", error.message);
  const result = { total, kept_out: listed.length - domains.length };
  console.info("Disposable domains refreshed", result);
  return NextResponse.json({ ok: true, ...result });
}
