"use client";

import { Ban, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useTranslation } from "@/components/i18n/i18n-provider";
import { StatusChip } from "@/components/shared/status-chip";
import { Button, Field, InlineAlert } from "@/components/ui";
import { suspensionNoticeReasons, type SuspensionNoticeReason, type SuspensionNoticeResult } from "@/domain/suspension-notice";
import { cn } from "@/lib/cn";
import { getAccountControl, setAccountControl, type AccountAction, type AccountControl } from "@/lib/data/account-controls";
import { sendSuspensionNotice } from "@/lib/data/account-notice";
import { cancelAccountPlan, getAccountPlan, type AccountPlan, type PlanCharge } from "@/lib/data/account-plan";
import { formatMoneyBreakdown } from "@/lib/format-money";

const errors: Record<string, string> = {
  ACCOUNT_CONTROL_ADMIN_MFA_REQUIRED: "mfaRequired",
  ACCOUNT_CONTROL_SELF: "self",
  ACCOUNT_CONTROL_LAST_ADMIN: "lastAdmin",
  ACCOUNT_CONTROL_USER_MISSING: "userMissing",
  ACCOUNT_CONTROL_EMAIL_MISSING: "emailMissing",
  ACCOUNT_CONTROL_EMAIL_CONFLICT: "emailConflict",
  ACCOUNT_CONTROL_INVALID_INPUT: "invalidInput",
};

// The button says what will happen; "Confirm account change" served for all three.
const confirmKeys: Record<AccountAction, string> = {
  suspend: "confirmSuspend",
  block: "confirmBlock",
  restore: "confirmRestore",
};

function accountState(control: AccountControl) {
  return control.blockedEmail ? "blocked" : control.suspended ? "suspended" : "active";
}

export function AccountControlDialog({ uid, label, onClose }: { uid: string; label: string; onClose: () => void }) {
  const { t, locale } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [control, setControl] = useState<AccountControl | null>(null);
  // Opens with nothing selected: suspend used to come pre-selected on an active account (I-02).
  const [action, setAction] = useState<AccountAction | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  // Suspending does not reach Stripe: the plan is a second step, on by default because
  // charging someone who cannot get in ends in a dispute.
  const [plan, setPlan] = useState<AccountPlan | null>(null);
  const [planUnknown, setPlanUnknown] = useState(false);
  const [withPlan, setWithPlan] = useState(true);
  const [unstoppable, setUnstoppable] = useState<PlanCharge[] | null>(null);
  // What the person is told by email. Starts empty: telling or not is a choice, never a slip.
  const [notice, setNotice] = useState<SuspensionNoticeReason | "none" | "">("");
  const [noticeResult, setNoticeResult] = useState<SuspensionNoticeResult | "failed" | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    let current = true;
    void getAccountControl(uid).then(value => {
      if (current) setControl(value);
    }).catch(caught => {
      if (!current) return;
      const message = caught && typeof caught === "object" && "message" in caught ? caught.message : null;
      setError(typeof message === "string" ? errors[message] ?? "loadError" : "loadError");
    });
    void getAccountPlan(uid).then(value => {
      if (current) { setPlan(value); setPlanUnknown(false); }
    }).catch(() => { if (current) setPlanUnknown(true); });
    return () => { current = false; };
  }, [uid, reload]);

  async function cancelPlan() {
    try {
      setUnstoppable(await cancelAccountPlan(uid));
      setPlan(null);
    } catch {
      setError("planError");
    }
  }

  async function tellPerson(reasonToTell: SuspensionNoticeReason) {
    try {
      setNoticeResult(await sendSuspensionNotice(uid, reasonToTell));
    } catch {
      setNoticeResult("failed");
    }
  }

  async function tellAgain() {
    if (pending.current || !notice || notice === "none") return;
    pending.current = true;
    setBusy(true);
    await tellPerson(notice);
    pending.current = false;
    setBusy(false);
  }

  async function cancelPlanOnly() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    await cancelPlan();
    pending.current = false;
    setBusy(false);
  }

  const asksNotice = (action === "suspend" || action === "block") && control?.suspended === false;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !control || control.isSelf || !action || reason.trim().length < 3 || (asksNotice && !notice)) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      setControl(await setAccountControl(uid, action, reason));
      setSaved(true);
      // Access first: if the plan fails, the person is already out and the button below retries.
      // Only where the box was on screen: blocking the email of someone already suspended is not it.
      if (plan && withPlan && action !== "restore" && !control.suspended) await cancelPlan();
      // Last, so the email can say that the plan is cancelled.
      if (asksNotice && notice && notice !== "none") await tellPerson(notice);
    } catch (caught) {
      const message = caught && typeof caught === "object" && "message" in caught ? caught.message : null;
      setError(typeof message === "string" ? errors[message] ?? "saveError" : "saveError");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  // Only the actions that change something: the database ignores suspending someone already
  // suspended and restoring someone who is active, so they do not even appear.
  const options = control
    ? (["suspend", "block", "restore"] as const).filter(value => control.suspended ? value !== "suspend" : value !== "restore")
    : [];
  const close = () => dialog.current?.close();
  // The amount stays out of the browser's translator, which swaps the currency symbol.
  const withAmount = (key: string, charges: PlanCharge[]) => {
    const [before, after] = t(`accountControls.${key}`).split("{amount}");
    return <><span>{before}</span><span translate="no" className="tabular-nums">{formatMoneyBreakdown(charges, locale, null)}</span><span>{after}</span></>;
  };

  return <dialog ref={dialog} aria-labelledby="account-control-title" aria-describedby="account-control-person"
    onCancel={event => { if (pending.current) event.preventDefault(); }} onClose={onClose}
    className="modal-panel modal-panel-scroll m-auto w-[calc(100%_-_2rem)] max-w-lg rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5 text-[var(--color-ink)] backdrop:bg-[rgba(16,42,67,0.5)] sm:p-6">
    <div className="flex items-start justify-between gap-3">
      <h2 id="account-control-title" className="text-lg font-bold">{t("accountControls.title")}</h2>
      <Button variant="ghost" className="h-11 w-11 shrink-0 p-0" disabled={busy}
        aria-label={t("accountControls.close")} title={t("accountControls.close")} onClick={close}><X size={18} aria-hidden /></Button>
    </div>
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <p id="account-control-person" className="min-w-0 break-all text-sm text-[var(--color-ink-soft)]">{label}</p>
      {/* Same rule as the table and the record: a blocked email is "blocked" (red). */}
      {control ? <StatusChip status={accountState(control)} label={t(`accountControls.${accountState(control)}`)} /> : null}
    </div>
    {error ? <InlineAlert tone="error" className="mt-4">{t(`accountControls.${error}`)}</InlineAlert> : null}
    {!control ? error ? <Button variant="outline" className="mt-4 min-h-11" onClick={() => { setError(null); setReload(value => value + 1); }}>{t("authFlow.loading.retry")}</Button>
      : <p role="status" className="mt-4 text-sm">{t("accountControls.loading")}</p> : <>
      {control.blockedEmail ? <p className="mt-2 break-all text-sm">{t("accountControls.blockedEmail")}: {control.blockedEmail}</p> : null}
      {control.isSelf ? <InlineAlert tone="warning" className="mt-4">{t("accountControls.self")}</InlineAlert> : null}
      {planUnknown ? <InlineAlert tone="warning" className="mt-4">{t("accountControls.planUnknown")}</InlineAlert> : null}
      {unstoppable ? <InlineAlert tone={unstoppable.length ? "warning" : "success"} className="mt-4">
        <p>{t("accountControls.planCancelled")}</p>
        {unstoppable.length ? <p className="mt-1">{withAmount("planUnstoppable", unstoppable)}</p> : null}
      </InlineAlert> : null}
      {plan && control.suspended && !busy ? <InlineAlert tone="warning" className="mt-4">
        <p>{t("accountControls.planActive").replace("{plan}", () => plan.name)}</p>
        {plan.openCharges.length ? <p className="mt-1">{withAmount("planOpen", plan.openCharges)}</p> : null}
        <Button variant="danger" className="mt-3" onClick={cancelPlanOnly}>{t("accountControls.planCancel")}</Button>
      </InlineAlert> : null}
      {saved ? <div className="mt-5 grid gap-4">
        <InlineAlert tone="success">{t("accountControls.saved")}</InlineAlert>
        {noticeResult ? <InlineAlert tone={noticeResult === "sent" ? "success" : "warning"}>
          <p>{t(`accountControls.noticeResult.${noticeResult}`)}</p>
          {noticeResult === "failed" ? <Button variant="outline" className="mt-3" loading={busy} onClick={tellAgain}>{t("accountControls.noticeAgain")}</Button> : null}
        </InlineAlert> : null}
        <Button className="justify-self-end" loading={busy} onClick={close}>{t("accountControls.done")}</Button>
      </div> : <form onSubmit={submit} className="mt-5 space-y-4">
        <fieldset disabled={busy || control.isSelf} className="grid gap-2">
          <legend className="mb-2 text-sm font-semibold">{t("accountControls.action")}</legend>
          {options.map(value => <div key={value} className={cn("rounded-md border px-3.5 py-1",
            action === value ? "border-[1.5px] border-[var(--color-primary)] bg-[var(--color-surface-soft)]" : "border-[var(--color-line)]")}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold">
              <input type="radio" name="account-action" value={value} checked={action === value} onChange={() => setAction(value)}
                aria-describedby={action === value ? "account-control-impact" : undefined}
                className="h-[18px] w-[18px] shrink-0 accent-[var(--color-primary)]" />
              <span>{t(`accountControls.${value}`)}</span>
            </label>
            {action === value ? <p id="account-control-impact" className="mb-2 pl-[30px] text-[13px] leading-5 text-[var(--color-ink-soft)]">
              {t(`accountControls.${value}Impact`)}
            </p> : null}
          </div>)}
        </fieldset>
        {plan && (action === "suspend" || action === "block") && !control.suspended ? <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
          <input type="checkbox" checked={withPlan} disabled={busy} onChange={event => setWithPlan(event.target.checked)}
            className="mt-0.5 size-5 shrink-0 accent-[var(--color-primary)]" />
          <span className="grid gap-1">
            <span className="font-semibold">{t("accountControls.planAlso").replace("{plan}", () => plan.name)}</span>
            {plan.openCharges.length ? <span>{withAmount("planOpen", plan.openCharges)}</span> : null}
            <span className="text-[13px] leading-5 text-[var(--color-ink-soft)]">{t("accountControls.planAlsoHint")}</span>
          </span>
        </label> : null}
        {asksNotice ? <Field id="account-control-notice" label={t("accountControls.notice")} hint={t("accountControls.noticeHint")}>
          {a11y => <select {...a11y} required disabled={busy} value={notice}
            onChange={event => setNotice(event.target.value as typeof notice)}
            className="field-input min-h-11 min-w-0 disabled:cursor-not-allowed disabled:opacity-60">
            <option value="">{t("accountControls.noticeChoose")}</option>
            {suspensionNoticeReasons.map(value => <option key={value} value={value}>{t(`accountControls.noticeReasons.${value}`)}</option>)}
            <option value="none">{t("accountControls.noticeNone")}</option>
          </select>}
        </Field> : null}
        <Field id="account-control-reason" label={t("accountControls.reason")} hint={t("accountControls.reasonHint")}>
          {a11y => <textarea {...a11y} required minLength={3} maxLength={500} rows={3} disabled={busy || control.isSelf}
            value={reason} onChange={event => setReason(event.target.value)}
            className="field-input resize-y disabled:cursor-not-allowed disabled:opacity-60" />}
        </Field>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button variant="outline" disabled={busy} onClick={close}>{t("accountControls.cancel")}</Button>
          {/* Blocking the email is the most serious: solid red. Suspend, red outline. Restore, blue. */}
          <Button type="submit" variant={action === "restore" ? "solid" : action ? "danger" : "outline"}
            className={cn("whitespace-normal", action === "block" && "button-danger-solid")} loading={busy}
            icon={action === "restore" ? <ShieldCheck size={18} className="shrink-0" aria-hidden /> : action ? <Ban size={18} className="shrink-0" aria-hidden /> : null}
            disabled={!action || control.isSelf || reason.trim().length < 3 || (asksNotice && !notice)}>
            {t(action ? `accountControls.${confirmKeys[action]}` : "accountControls.chooseAction")}
          </Button>
        </div>
      </form>}
    </>}
  </dialog>;
}
