import { beforeEach, describe, expect, it, vi } from "vitest";

const sendOpsAlert = vi.hoisted(() => vi.fn(async (_alert: unknown) => true));
vi.mock("@/lib/ops/alert", () => ({ sendOpsAlert }));

import { alertOnFailure } from "@/lib/cron/alert-on-failure";

const request = new Request("https://www.skillsetmind.com/api/cron/job");

describe("alertOnFailure", () => {
  beforeEach(() => sendOpsAlert.mockClear());

  it("tells operations when the job answers 5xx, and passes the answer on", async () => {
    const response = await alertOnFailure("digest", async () => new Response("no", { status: 500 }))(request);
    expect(response.status).toBe(500);
    expect(sendOpsAlert).toHaveBeenCalledWith(expect.objectContaining({ event: "cron.digest.failed", context: { status: 500 } }));
  });

  it.each([200, 401])("stays quiet on %i", async (status) => {
    await alertOnFailure("digest", async () => new Response("", { status }))(request);
    expect(sendOpsAlert).not.toHaveBeenCalled();
  });
});
