import { sendOpsAlert } from "@/lib/ops/alert";

/**
 * A scheduled job answers 5xx when it could not do its work, and Vercel tells
 * nobody about it. This does. Throws are left alone: instrumentation.ts already
 * reports them.
 */
export function alertOnFailure(job: string, run: (request: Request) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    const response = await run(request);
    if (response.status >= 500) {
      await sendOpsAlert({
        event: `cron.${job}.failed`,
        severity: "warn",
        summary: `The scheduled job "${job}" could not finish. It runs again by itself; if this repeats, check its log on Vercel.`,
        context: { status: response.status },
      });
    }
    return response;
  };
}
