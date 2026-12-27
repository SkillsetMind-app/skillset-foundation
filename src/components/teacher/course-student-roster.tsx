"use client";

import { useTranslation } from "@/components/i18n/i18n-provider";
import type { Locale } from "@/lib/i18n/config";
import { MessageSquare } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { ExportTableButton } from "@/components/shared/export-table-button";
import { StatusChip } from "@/components/shared/status-chip";
import { TableSkeleton } from "@/components/teacher/builder-skeleton";
import { PanelCard } from "@/components/teacher/course-commerce-panels";
import { MetricCard } from "@/components/teacher/metric-card";
import { CourseAccessPanel } from "@/components/teacher/course-access-panel";
import { CourseShareLink } from "@/components/teacher/course-share-link";
import { BusyLabel, Button, EmptyState, InlineAlert } from "@/components/ui";
import { SpotArt } from "@/components/ui/spot-art";
import { isCourseStudentComplete } from "@/domain/course-overview";
import { sendCourseMessage } from "@/lib/data/course-messages";
import { getMyCourseStudents, type CourseStudent } from "@/lib/data/enrollments";

// Who bought this course. Hotmart calls this tab "Alunos"; before this the hub
// had 11 tabs and none of them answered "who is in my course" -- the sales tab
// only carries an order id, never a name or an e-mail.
//
// Data comes from the `get_my_course_students` RPC, not a table read: RLS on
// `enrollments` only lets the STUDENT read their own row, so a teacher SELECT
// returns zero rows with no error. See the migration for the full reasoning.
//
// What was missing after that: the table came alone. In a class of 40 people
// you could not find anyone, nor separate who finished from who had not even started,
// nor talk to a learner without leaving the screen.

const sourceLabels: Record<string, string> = {
  payment: "One-time purchase",
  subscription: "Subscription",
  free_course: "Free enrollment",
  admin: "Granted by support",
  creator: "Granted by creator",
  manual_demo: "Demo",
};

const progressFilters = [
  { value: "all", label: "courseRoster.progressAll" },
  { value: "not_started", label: "courseRoster.notStarted" },
  { value: "in_progress", label: "courseRoster.inProgress" },
  { value: "completed", label: "courseRoster.completed" },
] as const;

const statusFilters = [
  { value: "all", label: "courseRoster.accessAll" },
  { value: "active", label: "courseRoster.active" },
  { value: "completed", label: "courseRoster.completed" },
  { value: "refunded", label: "courseRoster.refunded" },
  { value: "revoked", label: "courseRoster.revoked" },
  { value: "expired", label: "courseRoster.expired" },
] as const;

type ProgressFilter = (typeof progressFilters)[number]["value"];
type StatusFilter = (typeof statusFilters)[number]["value"];

const messageErrorKeys: Record<string, string> = {
  "Sign in before sending a message.": "courseRoster.signInError",
  "A valid course id is required.": "courseRoster.courseIdError",
  "A valid student id is required.": "courseRoster.studentIdError",
  "Message cannot be empty.": "courseRoster.emptyMessage",
  "Course not found.": "courseRoster.courseNotFound",
  "You can only send messages in your own thread.": "courseRoster.ownThread",
  "You cannot message yourself.": "courseRoster.selfMessage",
  "Only enrolled students can use course messages.": "courseRoster.enrolledOnly",
  "This enrollment does not match the thread.": "courseRoster.threadMismatch",
  "This enrollment cannot send messages.": "courseRoster.inactiveMessage",
};

/** Translated reason for a failed course message; shared with the teacher inbox. */
export function courseMessageErrorKey(error: unknown, fallback: string): string {
  const message = error && typeof error === "object" && "message" in error
    && typeof error.message === "string" ? error.message : "";
  if (message.startsWith("RATE_LIMIT")) return "courseRoster.rateError";
  return Object.hasOwn(messageErrorKeys, message) ? messageErrorKeys[message] : fallback;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function formatDate(value: string, locale: Locale): string {
  if (!value) return "--";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "--"
    : date.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
}

function matchesProgress(student: CourseStudent, filter: ProgressFilter): boolean {
  if (filter === "all") return true;
  if (filter === "completed") return isCourseStudentComplete(student);
  // Opened counts as started: an e-book stays at 0% until the reader marks it
  // complete, and many never do.
  const started = student.progressPercent > 0 || Boolean(student.lastSeenAt);
  if (filter === "not_started") return !started;
  return started && !isCourseStudentComplete(student);
}

function selectClasses() {
  return "field-input field-input--inline";
}

/**
 * Per-learner message composer.
 *
 * `send_course_message` is the SAME door the learner uses: SECURITY DEFINER,
 * it checks the enrollment and rate-limits per sender. That is why there is no
 * "message everyone" button here — there is no bulk send on the other side, and
 * a loop on the client would hit the rate limit on the third learner.
 */
function MessageComposer({
  courseId,
  student,
  onClose,
}: {
  courseId: string;
  student: CourseStudent;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  // Once open, focus goes to the box: before, it appeared without notice and the keyboard
  // stayed on the "Message" button.
  useEffect(() => {
    fieldRef.current?.focus();
  }, []);

  // Sent: the "Send" leaves the screen and focus would fall on the page body, where the
  // box's Esc no longer reaches. It goes to "Close".
  useEffect(() => {
    if (sent) document.getElementById(`message-close-${student.enrollmentId}`)?.focus();
  }, [sent, student.enrollmentId]);

  const handleSend = async () => {
    setSending(true);
    setError("");
    try {
      await sendCourseMessage({ courseId, studentId: student.uid, body });
      setSent(true);
      setBody("");
    } catch (sendError) {
      setError(courseMessageErrorKey(sendError, "courseRoster.sendError"));
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <InlineAlert tone="success" title={t("courseRoster.sent").replace("{name}", () => student.displayName || t("courseRoster.theStudent"))}>
        <Button id={`message-close-${student.enrollmentId}`} variant="outline" size="sm" onClick={onClose}>
          {t("courseRoster.close")}
        </Button>
      </InlineAlert>
    );
  }

  return (
    <div className="grid gap-2">
      <label
        htmlFor={`message-${student.enrollmentId}`}
        className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--color-ink-muted)]"
      >
        {t("courseRoster.messageLabel").replace("{name}", () => student.displayName || t("courseRoster.student"))}
      </label>
      <textarea
        ref={fieldRef}
        id={`message-${student.enrollmentId}`}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={3}
        className="field-input"
        placeholder={t("courseRoster.messagePlaceholder")}
      />
      {error ? (
        <InlineAlert tone="error">{t(error)}</InlineAlert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => void handleSend()}
          disabled={sending || !body.trim()}
        >
          <BusyLabel busy={sending} idle={t("courseRoster.send")} busyText={t("courseRoster.sending")} />
        </Button>
        <Button variant="outline" size="sm" onClick={onClose}>
          {t("courseRoster.cancel")}
        </Button>
      </div>
    </div>
  );
}

export function CourseStudentRosterView({
  state,
  students,
  courseId,
  now,
  share,
  onRetry,
  retrying = false,
}: {
  state: "loading" | "ready" | "error";
  students: CourseStudent[];
  courseId: string;
  now?: Date;
  /** Published product: the empty list offers "Copy my page link". */
  share?: { title: string };
  /** Reads the list again after a failure; `retrying` locks the button. */
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t, locale } = useTranslation();
  const [search, setSearch] = useState("");
  const [progress, setProgress] = useState<ProgressFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [openThread, setOpenThread] = useState<string | null>(null);
  // Closing (Cancel, Close or Esc) returns focus to that learner's "Message",
  // which is still on screen: the keyboard does not fall to the top of the page.
  const closeComposer = (enrollmentId: string) => {
    setOpenThread(null);
    document.getElementById(`message-toggle-${enrollmentId}`)?.focus();
  };
  // A single "now" per mount: `new Date()` in the prop's default value creates
  // a new dependency on every render, and the "this week" window moved
  // on its own between one render and the next.
  const [mountedAt] = useState(() => new Date());
  const clock = now ?? mountedAt;

  const stats = useMemo(() => {
    const cutoff = clock.getTime() - WEEK_MS;
    const completed = students.filter(isCourseStudentComplete).length;
    return {
      total: students.length,
      newThisWeek: students.filter((student) => {
        const at = new Date(student.enrolledAt).getTime();
        return Number.isFinite(at) && at >= cutoff;
      }).length,
      completed,
      averageProgress: students.length
        ? Math.round(
            students.reduce((sum, student) => sum + student.progressPercent, 0) /
              students.length,
          )
        : 0,
    };
  }, [clock, students]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return students.filter((student) => {
      if (status !== "all" && student.status !== status) return false;
      if (!matchesProgress(student, progress)) return false;
      if (!needle) return true;
      return (
        student.displayName.toLowerCase().includes(needle) ||
        student.email.toLowerCase().includes(needle)
      );
    });
  }, [progress, search, status, students]);

  const exportRows = useMemo(
    () =>
      visible.map((student) => ({
        name: student.displayName,
        email: student.email,
        access: student.status,
        progressPercent: student.progressPercent,
        certificate: isCourseStudentComplete(student) ? "Ready" : "In progress",
        source: sourceLabels[student.source] ?? student.source,
        enrolledAt: student.enrolledAt,
      })),
    [visible],
  );

  if (state === "loading") {
    return (
      <PanelCard title={t("courseRoster.title")} description={t("courseRoster.description")}>
        {/* The four frames, search + two filters + export, and the rows. */}
        <div className="mt-5">
          <TableSkeleton label={t("courseRoster.loading")} tiles={4} controls={4} />
        </div>
      </PanelCard>
    );
  }

  if (state === "error") {
    // The error in the house red, announced, and with a way out: before it was a
    // gray sentence and the only way to try again was to reload the page.
    return (
      <PanelCard title={t("courseRoster.title")} description={t("courseRoster.description")}>
        <InlineAlert tone="error" className="mt-5">{t("courseRoster.loadError")}</InlineAlert>
        {onRetry ? (
          <Button variant="outline" className="mt-3" loading={retrying} busyLabel={t("appErrors.retry")} onClick={onRetry}>
            {t("appErrors.retry")}
          </Button>
        ) : null}
      </PanelCard>
    );
  }

  if (students.length === 0) {
    return (
      <PanelCard title={t("courseRoster.title")} description={t("courseRoster.description")}>
        <EmptyState
          as="h3"
          art={<SpotArt scene="noStudents" />}
          title={t("courseRoster.emptyTitle")}
          className="mt-5"
        />
        {/* The page link only works after publishing: a draft has no
            open page to send to anyone. */}
        {share ? (
          <CourseShareLink
            label={t("creatorPanel.hub.sections.page")}
            path={`/courses/${encodeURIComponent(courseId)}`}
            title={share.title}
            copyLabel={t("creatorPanel.shareLink.copyMyPage")}
          />
        ) : null}
      </PanelCard>
    );
  }

  const active = students.filter((s) => s.status === "active" || s.status === "completed").length;

  return (
    <PanelCard
      title={t("courseRoster.title")}
      description={t("courseRoster.count")
        .replace("{total}", () => String(students.length)).replace("{active}", () => String(active))}
    >
      <dl data-testid="roster-summary" className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: "courseRoster.enrolled", value: String(stats.total) },
          { label: "courseRoster.new", value: String(stats.newThisWeek) },
          { label: "courseRoster.completed", value: String(stats.completed) },
          { label: "courseRoster.average", value: `${stats.averageProgress}%` },
        ].map((stat) => (
          <MetricCard key={stat.label} labelAs="dt" label={t(stat.label)} value={stat.value} />
        ))}
      </dl>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <label htmlFor="roster-search" className="sr-only">
          {t("courseRoster.search")}
        </label>
        <input
          id="roster-search"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("courseRoster.searchPlaceholder")}
          className="field-input field-input--inline min-w-[12rem] flex-1"
        />
        <label htmlFor="roster-progress" className="sr-only">
          {t("courseRoster.progressFilter")}
        </label>
        <select
          id="roster-progress"
          value={progress}
          onChange={(event) => setProgress(event.target.value as ProgressFilter)}
          className={selectClasses()}
        >
          {progressFilters.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
        <label htmlFor="roster-status" className="sr-only">
          {t("courseRoster.accessFilter")}
        </label>
        <select
          id="roster-status"
          value={status}
          onChange={(event) => setStatus(event.target.value as StatusFilter)}
          className={selectClasses()}
        >
          {statusFilters.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
        <ExportTableButton rows={exportRows} filename={`students-${courseId}`} />
      </div>

      {visible.length === 0 ? (
        <p className="mt-5 text-sm leading-6 text-[var(--color-ink-soft)]">
          {t("courseRoster.noMatches")}
        </p>
      ) : (
        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b fine-rule">
                {[t("courseRoster.studentHead"), t("courseRoster.access"), t("courseRoster.progress"), t("courseRoster.certificate"), t("courseRoster.source"), t("courseRoster.joined"), ""].map(
                  (head, index) => (
                    <th
                      key={head || `actions-${index}`}
                      className="py-2 pr-4 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--color-ink-muted)]"
                    >
                      {head || <span className="sr-only">{t("courseRoster.actions")}</span>}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {visible.map((student) => (
                <Fragment key={student.enrollmentId}>
                <tr className="border-b fine-rule last:border-b-0">
                  <td className="py-3 pr-4">
                    <strong className="block font-medium text-[var(--color-ink)]">
                      {student.displayName || t("courseRoster.unnamed")}
                    </strong>
                    {student.email ? (
                      <a
                        href={`mailto:${student.email}`}
                        // Navy, as it always looked: `underline` does not apply on a
                        // link (global text-decoration) and the color is the only signal.
                        className="text-xs text-[var(--color-primary)] underline"
                      >
                        {student.email}
                      </a>
                    ) : null}
                  </td>
                  <td className="py-3 pr-4">
                    <StatusChip status={student.status} />
                  </td>
                  <td className="py-3 pr-4 tabular-nums text-[var(--color-ink)]">
                    {student.progressPercent}%
                    {student.progressPercent === 0 && student.lastSeenAt ? (
                      <span className="block text-xs text-[var(--color-ink-soft)]">
                        {t("courseRoster.openedOn").replace("{date}", () => formatDate(student.lastSeenAt ?? "", locale))}
                      </span>
                    ) : null}
                  </td>
                  {/* "Issued" cannot be known from here: the certificates table
                      is only readable by the certificate's owner. This is eligibility,
                      the same rule as the issuing flow, and the label says so. */}
                  <td className="py-3 pr-4 text-xs text-[var(--color-ink-soft)]">
                    {isCourseStudentComplete(student) ? t("courseRoster.ready") : t("courseRoster.inProgress")}
                  </td>
                  <td className="py-3 pr-4 text-xs text-[var(--color-ink-soft)]">
                    {Object.hasOwn(sourceLabels, student.source) ? t(`courseRoster.source_${student.source}`) : student.source}
                  </td>
                  <td className="py-3 pr-4 text-xs text-[var(--color-ink-soft)]">
                    {formatDate(student.enrolledAt, locale)}
                  </td>
                  <td className="py-3 pr-4">
                    <Button
                      id={`message-toggle-${student.enrollmentId}`}
                      variant="outline"
                      size="sm"
                      // The learner's name goes in the label, not in the visible text:
                      // in a list of 40 rows, "Message" alone leaves 40
                      // buttons with the same accessible name.
                      aria-label={t("courseRoster.messageLabel").replace("{name}", () => student.displayName || t("courseRoster.student"))}
                      aria-expanded={openThread === student.enrollmentId}
                      aria-controls={openThread === student.enrollmentId ? `message-row-${student.enrollmentId}` : undefined}
                      onClick={() =>
                        setOpenThread((current) =>
                          current === student.enrollmentId ? null : student.enrollmentId,
                        )
                      }
                    >
                      <MessageSquare aria-hidden="true" size={14} strokeWidth={1.9} />
                      {t("courseRoster.message")}
                    </Button>
                  </td>
                </tr>
                {/* The box on its own row, right below the learner: inside the
                    name cell it stretched the row ~170px, loosened the other
                    columns and, on a phone, was half hidden behind the side
                    scroll. The `sticky` pins it to the visible corner of the table. */}
                {openThread === student.enrollmentId ? (
                  <tr id={`message-row-${student.enrollmentId}`} className="border-b fine-rule last:border-b-0">
                    <td colSpan={7} className="bg-[var(--color-surface-soft)] px-4 py-3">
                      <div
                        className="sticky left-4 w-full max-w-[min(28rem,calc(100vw_-_6rem))]"
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.stopPropagation();
                            closeComposer(student.enrollmentId);
                          }
                        }}
                      >
                        <MessageComposer
                          courseId={courseId}
                          student={student}
                          onClose={() => closeComposer(student.enrollmentId)}
                        />
                      </div>
                    </td>
                  </tr>
                ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </PanelCard>
  );
}

export function CourseStudentRoster({ courseId, share }: { courseId: string; share?: { title: string } }) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [students, setStudents] = useState<CourseStudent[]>([]);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let current = true;
    // ponytail: the RPC returns every course the teacher owns and this filters
    // client-side. One round trip serves any course tab; add `p_course_id` when
    // a single teacher's total roster gets big enough to notice.
    void getMyCourseStudents()
      .then((rows) => {
        if (!current) return;
        setStudents(rows.filter((row) => row.courseId === courseId));
        setState("ready");
      })
      .catch(() => {
        if (!current) return;
        setState("error");
      })
      .finally(() => {
        if (current) setRetrying(false);
      });
    return () => {
      current = false;
    };
  }, [courseId, revision]);

  return <div className="grid min-w-0 gap-5">
    <CourseAccessPanel key={courseId} courseId={courseId} onChange={() => setRevision((value) => value + 1)} />
    <CourseStudentRosterView
      state={state}
      students={students}
      courseId={courseId}
      share={share}
      retrying={retrying}
      onRetry={() => {
        // The same read as when an access changes: only the effect runs again.
        setRetrying(true);
        setRevision((value) => value + 1);
      }}
    />
  </div>;
}
