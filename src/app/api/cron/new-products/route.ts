import { NextResponse } from "next/server";

import { alertOnFailure } from "@/lib/cron/alert-on-failure";
import { isCronRequest } from "@/lib/cron/authorized";
import { sendOpsAlert } from "@/lib/ops/alert";
import { getAppUrl } from "@/lib/payments/server/app-url";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

// GET /api/cron/new-products — tells a human about each product a teacher puts on sale.
// Approval covers the person, not what they publish later, so somebody should look at a
// new product soon after it goes live. Nothing is held back.
//
// Reads the publication records (audit_log), which the publish function writes itself, not
// the teacher's browser. (That write is best effort: if it fails, the product goes live
// without an alert.) The place it stopped at is saved only after the alert was delivered,
// so a failed run is repeated.

export const dynamic = "force-dynamic";

const CURSOR_KEY = "product_alert_cursor";
const BATCH = 10;
const TITLE_MAX = 80;

/** Public text, but written by a stranger and read in a chat app: one line, no markup. */
function plainTitle(value: unknown): string {
  const title = String(value ?? "").replace(/[<>*_`[\]()~|\\]/g, " ").replace(/\s+/g, " ").trim();
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX)}…` : title || "Untitled";
}

export const GET = alertOnFailure("new-products", run);

async function run(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  let admin;
  try {
    admin = getSupabaseAdminClient();
  } catch {
    return NextResponse.json({ ok: false, reason: "service_role_missing" }, { status: 500 });
  }
  const failed = (reason: string, detail?: string) => {
    console.error("New products check stopped", reason, detail ?? "");
    return NextResponse.json({ ok: false, reason }, { status: 500 });
  };
  const saveCursor = (value: string) => admin.from("platform_settings")
    .upsert({ key: CURSOR_KEY, value, updated_at: new Date().toISOString() });

  const { data: saved, error: cursorError } = await admin
    .from("platform_settings").select("value").eq("key", CURSOR_KEY).maybeSingle();
  if (cursorError) return failed("cursor_unreadable", cursorError.message);
  if (typeof saved?.value !== "string") {
    // First run: what is already on sale was seen. Starts from now.
    const { error } = await saveCursor(new Date().toISOString());
    return error ? failed("cursor_not_saved", error.message) : NextResponse.json({ ok: true, started: true });
  }

  const { data: records, error } = await admin
    .from("audit_log")
    .select("target_id, created_at, metadata")
    .eq("action", "COURSE_PUBLISHED_BY_CREATOR")
    .gt("created_at", saved.value)
    .order("created_at", { ascending: true })
    .limit(BATCH);
  if (error) return failed("records_unreadable", error.message);
  const last = records?.at(-1)?.created_at;
  if (!records?.length || !last) return NextResponse.json({ ok: true, products: 0 });

  const { data: courses, error: coursesError } = await admin
    .from("courses").select("id, slug, title, status, product_format").in("id", records.map((record) => record.target_id));
  if (coursesError) return failed("products_unreadable", coursesError.message);

  const byId = new Map((courses ?? []).map((course) => [course.id, course]));
  const lines = [...new Set(records.map((record) => record.target_id))].map((id) => {
    const course = byId.get(id);
    if (!course) return "A product already deleted";
    const place = course.status === "published" ? `${getAppUrl()}/courses/${encodeURIComponent(course.slug ?? "")}` : "no longer on sale";
    return `"${plainTitle(course.title)}" (${plainTitle(course.product_format ?? "course")}): ${place}`;
  });

  const delivered = await sendOpsAlert({
    event: "product.published",
    severity: "warn",
    summary: `New on sale, check that it fits the platform. ${lines.join(" · ")}`,
    context: { products: lines.length },
  });
  if (!delivered) return failed("alert_not_delivered");

  const { error: saveError } = await saveCursor(last);
  if (saveError) return failed("cursor_not_saved", saveError.message);
  return NextResponse.json({ ok: true, products: lines.length });
}
