import { isConnectPayoutCountry } from "@/lib/payments/connect-countries";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * True only when the signed-in person told us, in the welcome interview, that
 * their bank account is in a country where payouts do not work. No answer, no
 * session or a failed read is a "no": this feeds a warning, not a block.
 */
export async function saidPayoutCountryIsUnavailable(): Promise<boolean> {
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return false;
    const { data } = await supabase.from("users").select("onboarding_answers").eq("uid", user.id).maybeSingle();
    const answers = data?.onboarding_answers as { payoutCountry?: unknown } | null | undefined;
    return Boolean(answers?.payoutCountry) && !isConnectPayoutCountry(answers?.payoutCountry);
  } catch {
    return false;
  }
}
