// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cursor: vi.fn(), save: vi.fn(), records: vi.fn(), courses: vi.fn(), after: vi.fn(), alert: vi.fn(),
}));
vi.mock("@/lib/ops/alert", () => ({ sendOpsAlert: mocks.alert }));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        gt: (_: string, value: string) => { mocks.after(value); return query; },
        order: () => query,
        maybeSingle: mocks.cursor,
        limit: mocks.records,
        in: mocks.courses,
        upsert: (row: unknown) => mocks.save(table, row),
      };
      return query;
    },
  }),
}));

import { GET } from "./route";

const call = (token = "cron-token") => GET(new Request("https://app.example.test/api/cron/new-products", {
  headers: { authorization: `Bearer ${token}` },
}));
const SEEN = "2026-12-30T10:00:00.123456+00:00";
const record = (id: string, at: string) => ({ target_id: id, created_at: at, metadata: {} });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", "cron-token");
  vi.stubEnv("SKILLSET_APP_URL", "https://app.example.test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.cursor.mockResolvedValue({ data: { value: SEEN }, error: null });
  mocks.save.mockResolvedValue({ error: null });
  mocks.records.mockResolvedValue({ data: [record("a", "2026-12-30T10:05:00.5+00:00"), record("b", "2026-12-30T10:06:00.654321+00:00")], error: null });
  mocks.courses.mockResolvedValue({ data: [
    { id: "a", slug: "calm-focus", title: "Calm *focus*\n<b>now</b>", status: "published", product_format: "ebook" },
    { id: "b", slug: "gone", title: "Paused", status: "inactive", product_format: "live_event" },
  ], error: null });
  mocks.alert.mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("new products alert", () => {
  it("refuses whoever is not the schedule", async () => {
    expect((await call("other")).status).toBe(401);
    expect(mocks.cursor).not.toHaveBeenCalled();
  });

  it("tells about each new product and remembers exactly where it stopped", async () => {
    expect(await (await call()).json()).toEqual({ ok: true, products: 2 });
    expect(mocks.after).toHaveBeenCalledWith(SEEN);
    const { event, summary } = mocks.alert.mock.calls[0][0];
    expect(event).toBe("product.published");
    // A stranger's title: one line and no markup.
    expect(summary).toContain('"Calm focus b now /b" (ebook): https://app.example.test/courses/calm-focus');
    expect(summary).toContain('"Paused" (live event): no longer on sale');
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("platform_settings", expect.objectContaining({
      key: "product_alert_cursor", value: "2026-12-30T10:06:00.654321+00:00",
    }));
  });

  it("does not move on when nobody was told, so the next run repeats it", async () => {
    mocks.alert.mockResolvedValue(false);
    expect((await call()).status).toBe(500);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("stays quiet with nothing new", async () => {
    mocks.records.mockResolvedValue({ data: [], error: null });
    expect(await (await call()).json()).toEqual({ ok: true, products: 0 });
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("starts from now on the first run instead of announcing old products", async () => {
    mocks.cursor.mockResolvedValue({ data: null, error: null });
    expect(await (await call()).json()).toEqual({ ok: true, started: true });
    expect(mocks.records).not.toHaveBeenCalled();
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.save).toHaveBeenCalledOnce();
  });

  it.each([
    ["the cursor", () => mocks.cursor.mockResolvedValue({ data: null, error: { message: "timeout" } })],
    ["the records", () => mocks.records.mockResolvedValue({ data: null, error: { message: "timeout" } })],
    ["the products", () => mocks.courses.mockResolvedValue({ data: null, error: { message: "timeout" } })],
  ])("fails instead of passing for quiet when it cannot read %s", async (_name, arrange) => {
    arrange();
    expect((await call()).status).toBe(500);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.alert).not.toHaveBeenCalledWith(expect.objectContaining({ event: "product.published" }));
  });
});
