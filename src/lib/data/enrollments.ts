"use client";

import {
  createEnrollmentSnapshot,
  getEnrollmentId,
  type Enrollment,
  type EnrollmentSource,
  type EnrollmentStatus,
} from "@/domain/enrollment";
import type { Course } from "@/domain/learning";
import type { TeacherCourse } from "@/domain/teacher-course";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Database } from "@/lib/supabase/database.types";

type EnrollmentRow = Database["public"]["Tables"]["enrollments"]["Row"];

function nowIso(): string {
  return new Date().toISOString();
}

// Exported for the rows the server sends with /learn (see
// lib/data/server/learner-enrollments): one mapper for both ways in.
export function rowToEnrollment(row: EnrollmentRow): Enrollment {
  return {
    id: row.id,
    userId: row.user_id,
    courseId: row.course_id,
    courseSlug: row.course_slug,
    courseTitle: row.course_title,
    courseCategory: row.course_category,
    courseImage: row.course_image,
    status: row.status as EnrollmentStatus,
    source: row.source as EnrollmentSource,
    subscriptionId: row.subscription_id,
    progressPercent: row.progress_percent,
    lastLessonId: row.last_lesson_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function byCourseTitle(left: Enrollment, right: Enrollment): number {
  return left.courseTitle.localeCompare(right.courseTitle);
}

export async function createManualEnrollment(userId: string, course: Course) {
  const supabase = getSupabaseBrowserClient();
  const enrollmentId = getEnrollmentId(userId, course.slug);

  const { data: existing, error: readError } = await supabase
    .from("enrollments")
    .select("id")
    .eq("id", enrollmentId)
    .maybeSingle();

  if (readError) {
    throw readError;
  }

  if (existing) {
    return enrollmentId;
  }

  const snapshot = createEnrollmentSnapshot(course);
  const timestamp = nowIso();

  const { error } = await supabase.from("enrollments").insert({
    id: enrollmentId,
    user_id: userId,
    course_id: snapshot.courseId,
    course_slug: snapshot.courseSlug,
    course_title: snapshot.courseTitle,
    course_category: snapshot.courseCategory,
    course_image: snapshot.courseImage,
    status: "active",
    source: "manual_demo",
    progress_percent: 0,
    last_lesson_id: null,
    created_at: timestamp,
    updated_at: timestamp,
  });

  if (error) {
    throw error;
  }

  return enrollmentId;
}

export async function createAdminEnrollmentForTeacherCourse(
  userId: string,
  course: TeacherCourse,
) {
  const supabase = getSupabaseBrowserClient();
  const enrollmentId = getEnrollmentId(userId, course.id);

  const { data: existing, error: readError } = await supabase
    .from("enrollments")
    .select("id")
    .eq("id", enrollmentId)
    .maybeSingle();

  if (readError) {
    throw readError;
  }

  if (existing) {
    return enrollmentId;
  }

  const timestamp = nowIso();

  const { error } = await supabase.from("enrollments").insert({
    id: enrollmentId,
    user_id: userId,
    course_id: course.id,
    course_slug: course.id,
    course_title: course.title,
    course_category: course.category,
    course_image: course.coverImageUrl || "/brand/logo-mark.png",
    status: "active",
    source: "admin",
    progress_percent: 0,
    last_lesson_id: null,
    created_at: timestamp,
    updated_at: timestamp,
  });

  if (error) {
    throw error;
  }

  return enrollmentId;
}

export type CourseStudent = {
  enrollmentId: string;
  courseId: string;
  courseTitle: string;
  uid: string;
  displayName: string;
  email: string;
  photoUrl: string;
  status: EnrollmentStatus;
  source: EnrollmentSource;
  progressPercent: number;
  enrolledAt: string;
  /** Last lesson opened or completed. */
  lastSeenAt?: string | null;
};

/**
 * Every student enrolled in a course the caller owns.
 *
 * Not a plain SELECT on purpose: `enrollments` RLS only lets the STUDENT read
 * their own row, and `public.users` only lets you read yourself -- a teacher
 * querying either one gets zero rows, silently. This RPC is SECURITY DEFINER
 * with no arguments, so the caller can only ask "who is in my courses", never
 * "who is user X". Same shape as `getMySubscriberProfiles`.
 *
 * Returns every course at once; the per-course screen filters client-side.
 */
export async function getMyCourseStudents(): Promise<CourseStudent[]> {
  const supabase = getSupabaseBrowserClient();
  const { data, error } = await supabase.rpc("get_my_course_students");

  if (error) throw error;
  return (data ?? []).map((row) => ({
    enrollmentId: row.enrollment_id ?? "",
    courseId: row.course_id ?? "",
    courseTitle: row.course_title ?? "",
    uid: row.uid ?? "",
    displayName: row.display_name ?? "",
    email: row.email ?? "",
    photoUrl: row.photo_url ?? "",
    status: (row.status ?? "active") as EnrollmentStatus,
    source: (row.source ?? "payment") as EnrollmentSource,
    progressPercent: row.progress_percent ?? 0,
    enrolledAt: row.enrolled_at ?? "",
    lastSeenAt: row.last_seen_at ?? null,
  }));
}

export function subscribeToUserEnrollments(
  userId: string,
  callback: (enrollments: Enrollment[]) => void,
  onError: (error: Error) => void,
): (() => void) & { reload: () => Promise<void> } {
  const supabase = getSupabaseBrowserClient();
  // Only the newest read delivers: a "Try again" that comes back after the
  // re-read of a new enrollment would bring the list without it.
  let active = true;
  let latestLoad = 0;

  const load = async () => {
    const thisLoad = ++latestLoad;
    const { data, error } = await supabase
      .from("enrollments")
      .select("*")
      .eq("user_id", userId);

    if (!active || thisLoad !== latestLoad) {
      return;
    }
    if (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    callback((data ?? []).map(rowToEnrollment).sort(byCourseTitle));
  };

  void load();

  // Re-fetch on any change to the caller's rows so sort/ordering stays exact,
  // like Firestore onSnapshot re-emitting the full query result. RLS scopes the
  // filter to the caller's own enrollments.
  const channel = supabase
    .channel(`enrollments:user:${userId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "enrollments",
        filter: `user_id=eq.${userId}`,
      },
      () => {
        void load();
      },
    )
    .subscribe();

  // `reload()` reads again WITHOUT touching the channel (the "Try again" of the panel and of
  // the community): without the gap between leaving and rejoining Realtime.
  return Object.assign(
    () => {
      active = false;
      void supabase.removeChannel(channel);
    },
    { reload: load },
  );
}

export function subscribeToAdminGrantedEnrollments(
  callback: (enrollments: Enrollment[]) => void,
  onError: (error: Error) => void,
): (() => void) & { reload: () => Promise<void> } {
  const supabase = getSupabaseBrowserClient();

  const load = async () => {
    const { data, error } = await supabase
      .from("enrollments")
      .select("*")
      .in("source", ["admin", "manual_demo"]);

    if (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    callback((data ?? []).map(rowToEnrollment).sort(byCourseTitle));
  };

  void load();

  // Realtime server filters only support a single-column eq, not `in`, so watch
  // the whole table and re-run the filtered query on any change.
  // ponytail: table-wide change fan-in; fine for the admin-only granted list.
  const channel = supabase
    .channel("enrollments:granted")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "enrollments" },
      () => {
        void load();
      },
    )
    .subscribe();

  // `reload()` (the "Try again") reads again without touching the channel.
  return Object.assign(
    () => {
      void supabase.removeChannel(channel);
    },
    { reload: load },
  );
}

/**
 * Revoke an admin/demo-granted enrollment. Hard-deletes the enrollment row
 * (admin only via RLS enrollments delete == is_admin()), the inverse of
 * createManualEnrollment / createAdminEnrollmentForTeacherCourse.
 */
export async function revokeEnrollment(enrollmentId: string) {
  const supabase = getSupabaseBrowserClient();
  const { error } = await supabase
    .from("enrollments")
    .delete()
    .eq("id", enrollmentId);

  if (error) {
    throw error;
  }
}

export function subscribeToEnrollment(
  userId: string,
  courseSlug: string,
  callback: (enrollment: Enrollment | null) => void,
  onError: (error: Error) => void,
): (() => void) & { reload: () => Promise<void> } {
  const supabase = getSupabaseBrowserClient();
  const enrollmentId = getEnrollmentId(userId, courseSlug);
  // `reload()` (the "Try again") repeats this read without touching the channel. The
  // initial one goes out as before (the same chain, at the same instant) and delivers as
  // before, only yielding to a newer reload; what the reload started does not
  // deliver after shutting down or on top of a newer read.
  let active = true;
  let latestLoad = 0;
  let latestReload = 0;

  const load = (fromReload = false): Promise<void> => {
    const thisLoad = ++latestLoad;
    if (fromReload) latestReload = thisLoad;
    return Promise.resolve(
      supabase
        .from("enrollments")
        .select("*")
        .eq("id", enrollmentId)
        .maybeSingle()
        .then(({ data, error }) => {
          if (fromReload ? !active || thisLoad !== latestLoad : thisLoad < latestReload) {
            return;
          }
          if (error) {
            onError(error instanceof Error ? error : new Error(String(error)));
            return;
          }
          callback(data ? rowToEnrollment(data) : null);
        }),
    );
  };

  void load();

  const channel = supabase
    .channel(`enrollments:one:${enrollmentId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "enrollments",
        filter: `id=eq.${enrollmentId}`,
      },
      (payload) => {
        if (payload.eventType === "DELETE") {
          callback(null);
          return;
        }
        callback(rowToEnrollment(payload.new as unknown as EnrollmentRow));
      },
    )
    .subscribe();

  // `reload()` reads again WITHOUT touching the channel (the "Try again" of the room and of
  // the community).
  return Object.assign(
    () => {
      active = false;
      void supabase.removeChannel(channel);
    },
    { reload: () => load(true) },
  );
}

/** Of the given courses, the ones with the community turned ON. The learner's
 *  "Communities" list showed a course card with the community turned off
 *  (the card led to a tab that the room does not even show). The learner reads the courses they
 *  are enrolled in (courses_select_enrolled), the same open-enrollment rule
 *  the list uses. */
export async function getCommunityCourseIds(courseIds: string[]): Promise<Set<string>> {
  if (!courseIds.length) {
    return new Set();
  }

  const { data, error } = await getSupabaseBrowserClient()
    .from("courses")
    .select("id")
    .in("id", courseIds)
    .eq("community_enabled", true);

  if (error) {
    throw error;
  }
  return new Set((data ?? []).map((row) => row.id));
}
