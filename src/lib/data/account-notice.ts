"use client";

import type { SuspensionNoticeReason, SuspensionNoticeResult } from "@/domain/suspension-notice";
import { postPaymentRoute } from "@/lib/payments/client-fetch";

/** Emails a suspended person why, with one of the fixed reasons. */
export async function sendSuspensionNotice(uid: string, reason: SuspensionNoticeReason): Promise<SuspensionNoticeResult> {
  return (await postPaymentRoute<{ result: SuspensionNoticeResult }>("/api/operations/account-notice", { uid, reason })).result;
}
