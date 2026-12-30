"use client";

import { useEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";

import { ConfirmActionDialog } from "@/components/admin/confirm-action-dialog";
import { useTranslation } from "@/components/i18n/i18n-provider";
import { BusyLabel, Button, Field, InlineAlert } from "@/components/ui";
import type { CreatorAccess } from "@/domain/access-signal";
import type { CreatorVerificationCase } from "@/domain/creator-verification";
import {
  reviewCreatorVerification,
  getVerificationEvidenceDownload,
  subscribeToVerificationQueue,
} from "@/lib/data/creator-verification";

type ReviewDecision = "approved" | "needs_changes" | "rejected";

const decisions: ReviewDecision[] = ["approved", "needs_changes", "rejected"];
const copy = "platform.ops.verificationQueue";

function professionLabel(verificationCase: CreatorVerificationCase, t: (key: string) => string) {
  const kind = verificationCase.verificationKind;
  // Only application-generated values are labels; custom and legacy text stays literal.
  const canonical = { psychologist: "Psychologist", coach: "Coach", holistic: "Holistic practitioner" };
  return kind && kind !== "other" && kind !== "legacy" && verificationCase.profession === canonical[kind]
    ? t(`professionalBadge.professions.${kind}`)
    : verificationCase.profession;
}

function EvidenceDocument({ path }: { path: string }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return <div>
    <button type="button" disabled={busy} className="button-outline inline-flex items-center gap-2 px-3 py-2 text-sm"
      onClick={async () => {
        setBusy(true);
        setFailed(false);
        try { window.location.assign(await getVerificationEvidenceDownload(path)); }
        catch { setFailed(true); }
        finally { setBusy(false); }
      }}>
      <Download size={16} aria-hidden="true" />
      <BusyLabel busy={busy} idle={t(`${copy}.document`)} busyText={t(`${copy}.openingDocument`)} />
    </button>
    {failed ? <InlineAlert tone="error">{t(`${copy}.documentError`)}</InlineAlert> : null}
  </div>;
}

const warningKeys = {
  unknown: "accessUnknown", networkUnknown: "accessNetworkUnknown", hosting: "accessHosting", country: "accessCountry",
} as const;

/** Where the request came from. Shown always; the notice only with something to check. */
function AccessOrigin({ access }: { access: CreatorAccess }) {
  const { locale, t } = useTranslation();
  const names = new Intl.DisplayNames(locale, { type: "region" });
  const country = (code: string | null) => (code ? names.of(code) ?? code : "");
  return <div className="mt-4 grid gap-2">
    {access.warnings.length ? <InlineAlert tone="warning" title={t(`${copy}.accessTitle`)}>
      <ul className="mt-1 list-disc pl-4">
        {access.warnings.map((warning) => <li key={warning}>
          {t(`${copy}.${warningKeys[warning]}`)
            .replace("{country}", () => country(access.country))
            .replace("{stripeCountry}", () => country(access.stripeCountry))}
        </li>)}
      </ul>
      <p className="mt-2">{t(`${copy}.accessAdvice`)}</p>
    </InlineAlert> : null}
    {access.country || access.networkAsn ? <p className="flex flex-wrap items-center gap-x-3 text-xs text-[var(--color-ink-soft)]">
      {access.country ? <span>{t(`${copy}.accessFrom`).replace("{country}", () => country(access.country))}</span> : null}
      {access.networkAsn ? <a href={`https://stat.ripe.net/AS${access.networkAsn}`} target="_blank" rel="noopener noreferrer"
        className="inline-flex min-h-6 items-center font-semibold text-[var(--color-primary)] underline">
        {t(`${copy}.accessNetwork`).replace("{network}", () => `AS${access.networkAsn}`)}
      </a> : null}
    </p> : null}
  </div>;
}

function formatSubmittedAt(iso: string, locale: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function CreatorVerificationQueue({ query = "" }: { query?: string }) {
  const { locale, t } = useTranslation();
  const [cases, setCases] = useState<CreatorVerificationCase[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reviewError, setReviewError] = useState(false);
  const [success, setSuccess] = useState<ReviewDecision | null>(null);
  const [invalidNoteCaseId, setInvalidNoteCaseId] = useState<string | null>(null);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  // Which decision was pressed: only it spins, the others only lock (I-08).
  const [activeDecision, setActiveDecision] = useState<ReviewDecision | null>(null);
  const [confirmingRejectId, setConfirmingRejectId] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const normalizedQuery = query.toLowerCase().trim();
  const visibleCases = useMemo(
    () => cases.filter((verificationCase) => [
      verificationCase.id, verificationCase.creatorId, verificationCase.applicantName,
      verificationCase.applicantEmail, verificationCase.profession,
      professionLabel(verificationCase, t),
      verificationCase.registrationType, verificationCase.registrationId,
      verificationCase.registrationRegion, verificationCase.note,
      ...verificationCase.evidenceLinks,
    ].join(" ").toLowerCase().includes(normalizedQuery)),
    [cases, normalizedQuery, t],
  );

  useEffect(() => {
    return subscribeToVerificationQueue(
      (nextCases) => {
        setCases(nextCases);
        setLoadError(false);
        setIsLoading(false);
      },
      () => {
        setLoadError(true);
        setIsLoading(false);
      },
    );
  }, []);

  // Without a date, a whole sentence: "Submitted Pending timestamp" did not read well.
  function submittedLine(iso: string) {
    const date = formatSubmittedAt(iso, locale);
    return date ? t(`${copy}.submitted`).replace("{date}", () => date) : t(`${copy}.submittedUnknown`);
  }

  async function handleReview(caseId: string, decision: ReviewDecision, confirmed = false) {
    const note = reviewNotes[caseId]?.trim() ?? "";
    setReviewError(false);
    setSuccess(null);

    if (decision !== "approved" && note.length < 12) {
      setInvalidNoteCaseId(caseId);
      return;
    }

    setInvalidNoteCaseId(null);
    // Rejecting is final: asks first, after the note is already valid.
    if (decision === "rejected" && !confirmed) {
      setConfirmingRejectId(caseId);
      return;
    }
    setActiveCaseId(caseId);
    setActiveDecision(decision);

    try {
      await reviewCreatorVerification(caseId, decision, note || null);
      // The reviewed row leaves the pending realtime filter, so the change
      // event may not reach this channel — drop it locally.
      setCases((currentCases) =>
        currentCases.filter((currentCase) => currentCase.id !== caseId),
      );
      setSuccess(decision);
    } catch {
      setReviewError(true);
    } finally {
      setActiveCaseId(null);
      setActiveDecision(null);
    }
  }

  return (
    <section className="min-w-0 break-words rounded-lg border border-[var(--color-line)] bg-white p-4 sm:p-6 shadow-[var(--shadow-soft)]">
      {confirmingRejectId ? (
        <ConfirmActionDialog
          title={t(`${copy}.rejectTitle`)}
          body={t(`${copy}.rejectBody`)}
          confirmLabel={t(`${copy}.decisions.rejected`)}
          onConfirm={() => handleReview(confirmingRejectId, "rejected", true)}
          onClose={() => setConfirmingRejectId(null)}
        />
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-[var(--color-ink)]">
            {t(`${copy}.title`)}
          </h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-[var(--color-ink-soft)]">
            {t(`${copy}.description`)}
          </p>
        </div>
        <span className="rounded-md bg-[var(--color-surface-soft)] px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--color-primary)]">
          {isLoading ? t("platform.queueCount.loading") : loadError ? t("platform.queueCount.unavailable")
            : t(`${copy}.${cases.length === 1 ? "countOne" : "count"}`).replace("{count}", String(cases.length))}
        </span>
      </div>

      {loadError ? <InlineAlert tone="error" className="mt-5">{t(`${copy}.loadError`)}</InlineAlert> : null}
      {/* Reserved place for the decision result, the size of the notice: it
          appears without pushing the list below the pointer (I-17), for the
          same reason as the fixed-place buttons of the other queues (#586). The
          longest sentence (~56 characters) takes three lines up to ~370px (reserved up to
          400px, with room to spare), two up to 640px and one above; each line of the notice
          is 24px, plus 26px of frame. */}
      <div data-result-slot="" className="mt-5 min-h-[98px] min-[400px]:min-h-[74px] sm:min-h-[50px]">
        {reviewError ? <InlineAlert tone="error">{t(`${copy}.reviewError`)}</InlineAlert>
          : success ? <InlineAlert tone="success">{t(`${copy}.success.${success}`)}</InlineAlert> : null}
      </div>

      <div className="mt-1 grid gap-3">
        {isLoading ? (
          <p role="status" className="text-sm text-[var(--color-ink-soft)]">
            {t(`${copy}.loading`)}
          </p>
        ) : loadError ? null : visibleCases.length === 0 ? (
          <p className="rounded-lg border fine-rule bg-[var(--color-surface-soft)] p-4 text-sm leading-6 text-[var(--color-ink-soft)]">
            {t(`${copy}.${cases.length === 0 ? "empty" : "noResults"}`)}
          </p>
        ) : (
          visibleCases.map((verificationCase) => (
            <article
              key={verificationCase.id}
              className="min-w-0 rounded-lg border fine-rule bg-[var(--color-surface-soft)] p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--color-accent-fg)]">
                    {professionLabel(verificationCase, t)}
                  </p>
                  <h4 className="mt-2 text-base font-semibold text-[var(--color-ink)]">
                    {verificationCase.applicantName
                      ?? verificationCase.applicantEmail
                      ?? verificationCase.creatorId}
                  </h4>
                  {verificationCase.applicantEmail ? (
                    <p className="text-xs text-[var(--color-ink-soft)]">
                      {verificationCase.applicantEmail}
                    </p>
                  ) : null}
                </div>
                {/* Date as plain text: the uppercase pill, in the place where the
                    other queues put the status, was read as status (I-17). */}
                <p className="text-xs tabular-nums text-[var(--color-ink-soft)]">
                  {submittedLine(verificationCase.createdAt)}
                </p>
              </div>

              <div className="mt-4 grid min-w-0 gap-2 rounded-lg border fine-rule bg-white p-4">
                {/* Only the filled parts: with no region the line ended in "()" (I-17). */}
                {verificationCase.registrationId ? <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--color-ink-soft)]">
                  {[verificationCase.registrationType, verificationCase.registrationId, verificationCase.registrationRegion]
                    .filter(Boolean).join(" · ")}
                </p> : null}
                {verificationCase.documentPath ? <EvidenceDocument path={verificationCase.documentPath} /> : null}
                {verificationCase.evidenceLinks.length > 0 ? (
                  verificationCase.evidenceLinks.map((link) => (
                    <a
                      key={link}
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-all text-xs font-semibold text-[var(--color-primary)] underline"
                    >
                      {link}
                    </a>
                  ))
                ) : !verificationCase.documentPath ? (
                  <p className="text-xs text-[var(--color-ink-soft)]">
                    {t(`${copy}.noEvidence`)}
                  </p>
                ) : null}
                {verificationCase.note ? (
                  <p className="text-xs leading-5 text-[var(--color-ink-soft)]">
                    {t(`${copy}.applicantNote`).replace("{note}", () => verificationCase.note ?? "")}
                  </p>
                ) : null}
              </div>

              {verificationCase.access ? <AccessOrigin access={verificationCase.access} /> : null}

              <Field
                id={`verification-note-${verificationCase.id}`}
                label={t(`${copy}.reviewLabel`)}
                hint={t(`${copy}.reviewHint`)}
                error={invalidNoteCaseId === verificationCase.id ? t(`${copy}.noteRequired`) : undefined}
                className="mt-4 min-w-0"
              >
                {(a11y) => <textarea
                  {...a11y}
                  value={reviewNotes[verificationCase.id] ?? ""}
                  onChange={(event) =>
                    setReviewNotes((currentNotes) => ({
                      ...currentNotes,
                      [verificationCase.id]: event.target.value,
                    }))
                  }
                  rows={3}
                  placeholder={t(`${copy}.reviewPlaceholder`)}
                  className="field-input min-w-0 resize-none"
                />}
              </Field>

              <div className="mt-4 flex flex-wrap gap-2">
                {decisions.map(
                  (decision) => (
                    // Reject in red: it was the same outline as "Request changes" (I-04).
                    <Button
                      key={decision}
                      variant={decision === "approved" ? "solid" : decision === "rejected" ? "danger" : "outline"}
                      size="sm"
                      onClick={() =>
                        handleReview(verificationCase.id, decision)
                      }
                      disabled={activeCaseId === verificationCase.id}
                      loading={activeCaseId === verificationCase.id && activeDecision === decision}
                      className="min-h-11 max-w-full whitespace-normal px-4 py-2"
                    >
                      {t(`${copy}.decisions.${decision}`)}
                    </Button>
                  ),
                )}
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
