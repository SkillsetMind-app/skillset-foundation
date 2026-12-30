"use client";

import { Undo2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@/components/i18n/i18n-provider";
import { Button, InlineAlert } from "@/components/ui";
import { CONFIRM_GUARD_MS } from "@/components/ui/confirm-dialog";
import { refundableMinor, type Order } from "@/domain/order";
import { refundErrorKey, refundOrder } from "@/lib/data/order-refund";
import { formatMoney } from "@/lib/format-money";

const copy = "platform.ops.paymentsPanel";

export function RefundOrderDialog({ order, onClose, onRefunded }: { order: Order; onClose: () => void; onRefunded: () => void }) {
  const { t, locale } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const openedAt = useRef(Number.POSITIVE_INFINITY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    openedAt.current = Date.now();
  }, []);

  async function confirm() {
    // Same double-tap guard as ConfirmDialog: the 2nd tap that opened this must not confirm it.
    if (pending.current || Date.now() - openedAt.current < CONFIRM_GUARD_MS) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await refundOrder(order.id);
      if (result === "failed" || result === "canceled") setError("refundRefused");
      else {
        setStatus(result);
        onRefunded();
      }
    } catch (caught) {
      setError(refundErrorKey(caught));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const close = () => dialog.current?.close();

  return <dialog ref={dialog} aria-labelledby="refund-order-title" aria-describedby="refund-order-product refund-order-amount refund-order-impact"
    onCancel={event => { if (pending.current) event.preventDefault(); }} onClose={onClose}
    className="modal-panel modal-panel-scroll m-auto w-[calc(100%_-_2rem)] max-w-lg rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5 text-left text-[var(--color-ink)] backdrop:bg-[rgba(16,42,67,0.5)] sm:p-6">
    <div className="flex items-start justify-between gap-3">
      <h2 id="refund-order-title" className="text-lg font-bold">{t(`${copy}.refundTitle`)}</h2>
      <Button variant="ghost" className="h-11 w-11 shrink-0 p-0" disabled={busy}
        aria-label={t("accountControls.close")} title={t("accountControls.close")} onClick={close}><X size={18} aria-hidden /></Button>
    </div>
    <p id="refund-order-product" className="mt-1 break-words text-sm text-[var(--color-ink-soft)]">{order.courseTitle}</p>
    {/* Out of the browser's translator, which swaps the currency symbol. */}
    <p id="refund-order-amount" translate="no" className="mt-3 text-2xl font-bold tabular-nums text-[var(--color-primary)]">
      {formatMoney(refundableMinor(order), order.currency, locale)}
    </p>
    <p id="refund-order-impact" className="mt-3 text-sm leading-6 text-[var(--color-ink-soft)]">{t(`${copy}.refundImpact`)}</p>
    {error ? <InlineAlert tone="error" className="mt-4">{t(`${copy}.${error}`)}</InlineAlert> : null}
    {status ? <InlineAlert tone={status === "succeeded" ? "success" : "warning"} className="mt-4">
      {t(`${copy}.${status === "succeeded" ? "refundDone" : "refundPending"}`)}
    </InlineAlert> : null}
    <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
      {status ? <Button onClick={close}>{t("accountControls.done")}</Button> : <>
        <Button variant="outline" disabled={busy} onClick={close}>{t("accountControls.cancel")}</Button>
        <Button variant="danger" loading={busy} icon={<Undo2 size={18} className="shrink-0" aria-hidden />} onClick={confirm}>
          {t(`${copy}.refundConfirm`)}
        </Button>
      </>}
    </div>
  </dialog>;
}
