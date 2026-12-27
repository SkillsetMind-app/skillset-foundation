import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const { crons } = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };

describe("scheduled jobs", () => {
  it("schedules every cron route, once, and none that does not exist", () => {
    const routes = readdirSync("src/app/api/cron").filter((name) => existsSync(`src/app/api/cron/${name}/route.ts`));
    expect(crons.map((cron) => cron.path).sort()).toEqual(routes.map((name) => `/api/cron/${name}`).sort());
  });

  // The alert windows and the 12:00 UTC reminder count on one run every hour.
  it.each(["stripe-attention", "ops-inbox", "confirmation-reminder", "notification-digest"])("runs %s every hour", (name) => {
    expect(crons.find((cron) => cron.path === `/api/cron/${name}`)?.schedule).toMatch(/^\d{1,2} \* \* \* \*$/);
  });
});
