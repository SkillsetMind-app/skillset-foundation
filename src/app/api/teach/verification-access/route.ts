import { NextResponse } from "next/server";

import { readAccessSignal } from "@/domain/access-signal";
import { caughtFailure, failure, isSameOrigin } from "@/lib/operations/http";
import { enforceRateLimit, requireUserId } from "@/lib/payments/server/auth";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Notes the country and the network a teacher asks for approval from. The request itself
 * goes from the browser straight to the database, which cannot see either. Skipping this
 * call helps nobody: the reviewer is told that the origin is unknown.
 */
export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) return failure(403);
    const uid = await requireUserId();
    await enforceRateLimit(`verification_access_${uid}`, 20, 60 * 60 * 1000);
    const { country, networkAsn } = readAccessSignal(request.headers);
    const { error } = await getSupabaseAdminClient().from("creator_access_signals").upsert({
      creator_id: uid, country, network_asn: networkAsn, captured_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[teach/verification-access] failed", error instanceof Error ? error.message : "unknown");
    return caughtFailure(error);
  }
}
