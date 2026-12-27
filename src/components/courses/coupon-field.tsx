"use client";

import { useState } from "react";

import { useTranslation } from "@/components/i18n/i18n-provider";

/** Coupon out of the way of anyone who does not have one: a link that opens the field. */
export function CouponField({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="mt-3 inline-flex min-h-11 w-full items-center justify-center text-sm font-semibold text-[var(--color-primary)] underline-offset-4 hover:underline"
      >{t("publicCourses.haveCoupon")}</button>
    );
  }
  return (
    <label className="mt-4 block">
      {/* The house label (the one from Field): 14px and in normal case. It was the
          last 12px uppercase label on the buy card. */}
      <span className="text-sm font-semibold text-[var(--color-ink)]">{t("publicCourses.coupon")}</span>
      <input
        value={value}
        autoFocus
        onChange={(event) =>
          onChange(event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 32))
        }
        autoComplete="off"
        placeholder={t("publicCourses.optional")}
        className="field-input mt-2"
      />
    </label>
  );
}
