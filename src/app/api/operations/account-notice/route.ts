import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { isSuspensionNoticeReason, type SuspensionNoticeResult } from "@/domain/suspension-notice";
import { DEFAULT_LOCALE, isLocale } from "@/lib/i18n/config";
import { caughtFailure, databaseFailure, failure, isSameOrigin, readSmallObject, uuidPattern } from "@/lib/operations/http";
import { buildSuspensionEmail } from "@/lib/operations/suspension-email";
import { enforceRateLimit, PaymentError, requireAdminUserId } from "@/lib/payments/server/auth";
import { sendResendEmail } from "@/lib/payments/server/purchase-access-email";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const SUPPORT = "support@skillsetmind.com";
const DAY_MS = 24 * 60 * 60 * 1000;

const answer = (result: SuspensionNoticeResult) => NextResponse.json({ result });

/**
 * Tells a suspended person that the account was suspended and why. Until now they only
 * saw a sign-in error, while the terms promise notice.
 */
export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) return failure(403);
    const adminId = await requireAdminUserId();
    const { uid, reason, ...rest } = await readSmallObject(request);
    if (Object.keys(rest).length || typeof uid !== "string" || !uuidPattern.test(uid) || !isSuspensionNoticeReason(reason)) {
      return failure(400, "Choose an account and a reason.");
    }
    await enforceRateLimit(`ops_account_notice_${adminId}`, 60, 3600000);
    // sendResendEmail skips quietly without the key: it would pass for an email sent.
    if (!process.env.RESEND_API_KEY) throw new PaymentError("Email is not available right now.", 503);

    // The database decides, not the screen: only someone suspended right now.
    const client = await createSupabaseServerClient();
    const { data: control, error: controlError } = await client.rpc("admin_get_account_control", { p_target_uid: uid });
    if (controlError) return databaseFailure(controlError);
    if (!control || typeof control !== "object" || Array.isArray(control) || control.suspended !== true) {
      return failure(409, "This account is not suspended.");
    }

    const admin = getSupabaseAdminClient();
    const [{ data: account, error: accountError }, { data: profile, error: profileError }, { data: cancellation, error: planError }] = await Promise.all([
      admin.auth.admin.getUserById(uid),
      admin.from("users").select("display_name, roles").eq("uid", uid).maybeSingle(),
      admin.from("audit_log").select("id").eq("action", "user.plan_cancelled").eq("target_id", uid)
        .gt("created_at", new Date(Date.now() - DAY_MS).toISOString()).limit(1).maybeSingle(),
    ]);
    const readError = accountError ?? profileError ?? planError;
    if (readError) throw new Error(readError.message);

    // An address nobody confirmed may belong to someone else, or to nobody: fake sign-ups
    // would only bring bounces.
    const email = account.user?.email;
    if (!email || !account.user?.email_confirmed_at) return answer("unconfirmed");

    const locale = account.user.user_metadata?.locale;
    const planCancelled = Boolean(cancellation);
    await sendResendEmail({
      to: email,
      replyTo: SUPPORT,
      ...buildSuspensionEmail({
        locale: isLocale(locale) ? locale : DEFAULT_LOCALE,
        name: profile?.display_name ?? "",
        reason,
        isTeacher: Array.isArray(profile?.roles) && profile.roles.includes("teacher"),
        planCancelled,
      }),
      // One email per suspension and content, however many times the button is pressed.
      idempotencyKey: `suspension:${uid}:${String(control.sessions_revoked_before ?? "")}:${reason}:${planCancelled}`,
    });

    // Best effort: the email already left.
    const { error: auditError } = await admin.from("audit_log").insert({
      id: randomUUID(),
      action: "user.suspension_notified",
      actor_id: adminId,
      target_type: "user",
      target_id: uid,
      summary: "Admin emailed a suspended person the reason",
      metadata: { reason },
    });
    if (auditError) console.error("[operations/account-notice] audit_log insert failed", auditError.message);
    return answer("sent");
  } catch (error) {
    if (!(error instanceof PaymentError)) {
      console.error("[operations/account-notice] failed", error instanceof Error ? error.message : "unknown");
    }
    return caughtFailure(error);
  }
}
