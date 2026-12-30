/**
 * What a suspended person is told. Fixed sentences, chosen from a list: the reason typed
 * by the team stays internal, and nobody gets accused in free text.
 */
export const suspensionNoticeReasons = ["off_topic", "terms", "payment", "security"] as const;

export type SuspensionNoticeReason = (typeof suspensionNoticeReasons)[number];

export function isSuspensionNoticeReason(value: unknown): value is SuspensionNoticeReason {
  return (suspensionNoticeReasons as readonly unknown[]).includes(value);
}

/** "unconfirmed": the address was never confirmed, so nothing was sent to it. */
export type SuspensionNoticeResult = "sent" | "unconfirmed";
