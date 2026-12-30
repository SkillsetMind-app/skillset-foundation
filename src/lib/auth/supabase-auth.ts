"use client";

import type { SupabaseClient, User } from "@supabase/supabase-js";

import type {
  AuthSession,
  EmailPasswordCredentials,
  SignupInput,
  SkillsetUser,
} from "@/domain/auth";
import { getFirstTouch } from "@/lib/attribution/first-touch";
import { mapSupabaseUser } from "@/lib/auth/map-user";
import { assertPasswordNotBreached } from "@/lib/auth/pwned-password";
import { getUserProfile, upsertUserProfile } from "@/lib/data/user-profiles";
import { currentPrivacyVersion, currentTermsVersion } from "@/lib/legal/versions";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Database } from "@/lib/supabase/database.types";

function authCallbackUrl(path: string): string | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  return `${window.location.origin}${path}`;
}

/**
 * Says up front that a throwaway address cannot open an account. The database refuses it
 * anyway, but its refusal reaches the form as a generic error. A check that fails lets
 * the form go on: the database still has the last word.
 */
async function assertPermanentEmail(supabase: SupabaseClient<Database>, email: string): Promise<void> {
  let disposable = false;
  try {
    disposable = (await supabase.rpc("is_disposable_email", { p_email: email })).data === true;
  } catch {
    // Offline or refused: not a reason to stop here.
  }
  if (disposable) throw Object.assign(new Error("Temporary email addresses cannot be used."), { code: "disposable_email" });
}

// A failed claim must not break sign-in. The next auth event/snapshot retries;
// the RPC reads confirmed Auth email and is idempotent, including after MFA.
async function claimCourseAccess(supabase: SupabaseClient<Database>): Promise<void> {
  try {
    await supabase.rpc("claim_my_course_grants");
  } catch {
    // No access is asserted here; enrollment reads remain the authority.
  }
}

/**
 * `seed` is the session the server already resolved for this page load
 * (server-session.ts). With it the listener starts from that answer instead of
 * "loading": the page was rendered signed in, and the browser's own check
 * below still runs and still has the last word.
 */
export function listenToAuthState(
  callback: (session: AuthSession) => void,
  seed: AuthSession | null = null,
) {
  const supabase = getSupabaseBrowserClient();

  if (!seed) callback({ status: "loading", user: null });

  // Monotonic sequence so a slow profile read for an older auth event can never
  // overwrite the state produced by a newer one.
  let eventSeq = 0;
  let active = true;

  // Last session actually emitted, so we do not emit again what did not change.
  //
  // WHY THIS EXISTS
  //
  // `onAuthStateChange` fires on things that change nothing for the app —
  // `TOKEN_REFRESHED` (about every hour), `SIGNED_IN` when the tab regains focus. On each
  // firing, `mapSupabaseUser` returned a NEW OBJECT with exactly the same
  // content. And 41 effects in this app declare `[user]` as a dependency — the
  // object, not the uid.
  //
  // Five of those effects seed EDITABLE fields from the server
  // (profile, storefront, creator verification, events). The teacher was writing
  // the tagline, the token was renewed in the middle, the effect ran again and
  // overwrote everything with the last saved value. Typing lost without a
  // word, and with nothing the user could have done differently.
  //
  // The fix goes at the SOURCE, not in the 41 callers: emit only when the content
  // actually changes. `SkillsetUser` is a shallow object of primitives plus an array
  // of roles, so comparing the JSON is reliable and cheap. A false "changed"
  // just repeats the old behavior — the safe error is on this side.
  const signatureOf = (session: AuthSession) =>
    JSON.stringify({ status: session.status, user: session.user });
  // Seeded: the browser confirming the same session emits nothing.
  let lastEmitted: string | null = seed ? signatureOf(seed) : null;
  let currentSession: AuthSession = seed ?? { status: "loading", user: null };

  function emit(next: AuthSession) {
    if (!active) return;
    const signature = signatureOf(next);

    if (signature === lastEmitted) {
      return;
    }

    lastEmitted = signature;
    currentSession = next;
    callback(next);
  }

  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (!active) return;
    const user = session?.user ?? null;
    const seq = ++eventSeq;

    if (event === "SIGNED_OUT" || !user) {
      emit({ status: "unauthenticated", user: null });
      return;
    }

    if (currentSession.user && currentSession.user.uid !== user.id) {
      // The previous account does not stay accessible while the new one is verified.
      emit({ status: "loading", user: null });
    }
    let mfaApproved = false;

    // Supabase holds its internal auth lock while notifying subscribers, and
    // awaiting other Supabase calls inside this callback can deadlock — the app
    // then hangs on "loading" forever (documented onAuthStateChange gotcha).
    // Defer the profile read to the next tick so it runs outside the lock.
    async function resolveProfile(currentUser: User) {
      // An aal1 session of an account with a verified second factor is NOT a login. The cookie
      // exists since signInWithPassword, before the code — emitting
      // "authenticated" here was what made TOTP decorative (A-17): every
      // guard in the app only looked at `user`. The dedicated state, with a null user, makes the
      // whole app behave as signed out; only the code screen knows how to leave it.
      const secondFactorPending = await isSecondFactorPending(supabase, true).catch(async (error) => {
        // A page the server sent signed in may already hold typed text: one more
        // try before a lost request closes it. Still closed if that fails too.
        if (event !== "INITIAL_SESSION" || currentSession.user?.uid !== currentUser.id) throw error;
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
        return isSecondFactorPending(supabase, true);
      });
      if (secondFactorPending) {
        if (seq === eventSeq) {
          emit({ status: "mfa_required", user: null });
        }
        return;
      }

      if (!active || seq !== eventSeq) return;
      mfaApproved = true;
      await claimCourseAccess(supabase);
      // The on_auth_user_created trigger provisions the profile row
      // at signup, so this only repairs a MISSING row (defensive).
      let profile = await getUserProfile(currentUser.id);

      if (!active || seq !== eventSeq) return;
      if (!profile) {
        await upsertUserProfile({
          uid: currentUser.id,
          email: currentUser.email ?? null,
          displayName:
            (currentUser.user_metadata?.name as string | undefined) ?? null,
          photoURL:
            (currentUser.user_metadata?.avatar_url as string | undefined) ??
            null,
        });
        profile = await getUserProfile(currentUser.id);
      }

      if (seq === eventSeq) {
        emit({
          status: "authenticated",
          user: mapSupabaseUser(currentUser, profile),
        });
      }
    }

    window.setTimeout(() => {
      if (!active || seq !== eventSeq) return;
      void resolveProfile(user).catch(() => {
        // Renewal, focus resume and the first check of a page the server sent
        // signed in may keep the same valid session: a network blip must not
        // close a page someone is already typing in.
        // MFA failure, account switch and initial login stay closed.
        if (active && seq === eventSeq) {
          if (["TOKEN_REFRESHED", "SIGNED_IN", "INITIAL_SESSION"].includes(event) && mfaApproved
            && currentSession.status === "authenticated"
            && currentSession.user?.uid === user.id) return;
          emit({ status: "unauthenticated", user: null });
        }
      });
    }, 0);
  });

  async function refreshUser() {
    if (!active) throw new Error("Auth subscription is inactive");
    // Events and refreshes compete for the same sequence and the same deduplication.
    const seq = ++eventSeq;
    try {
      const next = await getCurrentAuthSession((uid) => {
        if (!active || seq !== eventSeq) throw new Error("Auth refresh was superseded");
        if (currentSession.user && currentSession.user.uid !== uid) {
          emit({ status: "loading", user: null });
        }
      });
      if (!active || seq !== eventSeq) throw new Error("Auth refresh was superseded");
      emit(next);
    } catch (error) {
      // The uid change already closed the previous account. Without a valid session, leaving
      // loading lets a login be attempted; an old generation must not interfere.
      if (active && seq === eventSeq
        && (currentSession.status !== "authenticated" || !currentSession.user)) {
        emit({ status: "unauthenticated", user: null });
      }
      throw error;
    }
  }

  function unsubscribe() {
    active = false;
    eventSeq += 1;
    data.subscription.unsubscribe();
  }

  return Object.assign(unsubscribe, { refreshUser });
}

/**
 * Snapshot of the session without opening a listener, for the provider to re-read after
 * a profile change. Goes through the same second-factor gate as the listener:
 * building "authenticated" by hand here was a parallel path that went back to
 * treating an aal1 session as a login.
 */
export async function getCurrentAuthSession(
  onIdentity?: (uid: string) => void,
): Promise<AuthSession> {
  const supabase = getSupabaseBrowserClient();
  let user: User;
  try {
    const result = await supabase.auth.getUser();
    if (result.error || !result.data.user) {
      return { status: "unauthenticated", user: null };
    }
    user = result.data.user;
    // Closes the previous account before awaiting the profile of another identity.
    onIdentity?.(user.id);

    if (await isSecondFactorPending(supabase, true)) {
      return { status: "mfa_required", user: null };
    }
  } catch {
    // Without confirming authentication/MFA, no snapshot may release the screen.
    return { status: "unauthenticated", user: null };
  }

  await claimCourseAccess(supabase);

  return {
    status: "authenticated",
    user: mapSupabaseUser(user, await getUserProfile(user.id)),
  };
}

export async function signInWithEmail(
  { email, password }: EmailPasswordCredentials,
  captchaToken?: string,
): Promise<SkillsetUser> {
  const supabase = getSupabaseBrowserClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    // Ignored by Supabase unless CAPTCHA is enabled; undefined when the
    // Turnstile widget is off, so this is a no-op on the default free tier.
    options: captchaToken ? { captchaToken } : undefined,
  });

  if (error) {
    throw error;
  }

  await requireSecondFactorIfNeeded(supabase);

  await claimCourseAccess(supabase);

  return mapSupabaseUser(data.user, await getUserProfile(data.user.id));
}

export type SignupResult = {
  user: SkillsetUser;
  /**
   * True when Supabase created the account but returned no session, i.e. the
   * project requires email confirmation. Nothing that needs a signed-in client
   * (profile writes, onboarding) can run yet — RLS filters every row and a
   * zero-row update comes back as a silent success.
   */
  needsEmailConfirmation: boolean;
};

export async function signUpWithEmail(
  { displayName, email, password, locale, acceptedTerms }: SignupInput,
  captchaToken?: string,
  // Where the confirmation link lands. Defaults to onboarding; a signup that
  // started from a deep link (a course page) passes /welcome with the returnTo
  // attached, so the destination travels inside the email itself and survives
  // being opened on another device, where nothing from the original tab exists.
  // /auth/confirm re-checks it is a same-origin path before forwarding.
  confirmNext: string = "/welcome",
): Promise<SignupResult> {
  const supabase = getSupabaseBrowserClient();
  const trimmedName = displayName.trim();

  // Reject passwords known to be compromised in a breach corpus (HIBP) — the
  // guard Supabase reserves for its Pro plan, done here on the free tier.
  await assertPasswordNotBreached(password);
  await assertPermanentEmail(supabase, email);

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      // user_metadata (jsonb, no migration): the name the profile trigger
      // reads, plus the UI language and where the visitor first came from.
      data: {
        ...getFirstTouch(),
        ...(locale ? { locale } : {}),
        ...(trimmedName ? { display_name: trimmedName, name: trimmedName } : {}),
        // The terms checked on the form. Without a session (signup waiting for
        // confirmation) the profile cannot be written yet: the versions wait
        // here and the terms gate writes them on the first page already signed in. Before, the
        // checkbox was lost and the person saw "Legal update" right on arrival.
        ...(acceptedTerms
          ? { terms_version: currentTermsVersion, privacy_version: currentPrivacyVersion }
          : {}),
        // Where the confirmation leads (the course, the teacher path), so the
        // 24 h reminder does not land on the generic start. Capped, like the
        // first touch: the metadata travels inside the session token.
        ...(confirmNext !== "/welcome" && confirmNext.length <= 300
          ? { signup_next: confirmNext }
          : {}),
      },
      emailRedirectTo: authCallbackUrl(
        `/auth/confirm?next=${encodeURIComponent(confirmNext)}`,
      ),
      // No-op unless Supabase CAPTCHA is enabled + the Turnstile widget is on.
      captchaToken: captchaToken || undefined,
    },
  });

  if (error) {
    throw error;
  }

  if (!data.user) {
    throw new Error("Sign up did not return a user.");
  }

  // With email confirmation on, Supabase anti-enumeration returns a FAKE
  // success (a user with empty identities) when the email already has an
  // account — and the existing password is untouched. Without this check the
  // wizard reads as a working signup and the user locks themselves out with a
  // password that was never saved.
  if (data.user.identities && data.user.identities.length === 0) {
    throw Object.assign(
      new Error("An account already exists with this email."),
      { code: "user_already_exists" },
    );
  }

  // The on_auth_user_created trigger provisions public.users (display_name from
  // the metadata above). When email confirmation is required data.session is
  // null and the client can't read the row yet, so a null profile here is
  // expected — the caller shows the confirm-your-email screen instead.
  return {
    user: mapSupabaseUser(data.user, await getUserProfile(data.user.id)),
    needsEmailConfirmation: !data.session,
  };
}

// `next` is where the browser lands after Google: /auth/callback exchanges the
// code and forwards it verbatim. Callers pass a /loading URL (getLoadingRoute)
// so the usual post-auth router decides — a new account goes to onboarding, an
// onboarded one to its deep link or workspace. Without it the callback fell
// back to "/", which skipped onboarding and dropped the deep link for every
// Google sign-in; the code after this call in the forms never runs (see below).
export async function signInWithGoogle(next: string): Promise<SkillsetUser> {
  const supabase = getSupabaseBrowserClient();
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: authCallbackUrl(
        `/auth/callback?next=${encodeURIComponent(next)}`,
      ),
    },
  });

  if (error) {
    throw error;
  }

  // signInWithOAuth navigates the browser to Google; this page is unloading, so
  // the redirect wins and the returned promise never needs to resolve. Callers
  // `await` it purely to keep their loading state until navigation happens.
  return new Promise<SkillsetUser>(() => {});
}

export async function resetPassword(
  email: string,
  captchaToken?: string,
): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    // Lands on the dedicated reset page — /account's change-password form
    // demands the current password, which is exactly what the user forgot.
    // /auth/confirm (verifyOtp), not /auth/callback (PKCE): the recovery email
    // is routinely opened on a different device than the one that asked for it,
    // and PKCE's code_verifier cookie doesn't travel between browsers.
    redirectTo: authCallbackUrl("/auth/confirm?next=/reset-password"),
    // No-op unless Supabase CAPTCHA is enabled + the Turnstile widget is on.
    captchaToken: captchaToken || undefined,
  });

  if (error) {
    throw error;
  }
}

/**
 * Sets a new password for the recovery session established by the reset link
 * (via /auth/callback). No current password required — that's the point.
 */
export async function completePasswordRecovery(
  newPassword: string,
): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error(
      "This reset link is invalid or has expired. Request a new one.",
    );
  }

  await assertPasswordNotBreached(newPassword);

  const { error } = await supabase.auth.updateUser({ password: newPassword });

  if (error) {
    throw error;
  }
}

export async function sendSkillsetEmailVerification(
  captchaToken?: string,
): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user?.email) {
    throw new Error("No authenticated user.");
  }

  const { error } = await supabase.auth.resend({
    type: "signup",
    email: user.email,
    options: {
      emailRedirectTo: authCallbackUrl("/auth/confirm"),
      // Resend is CAPTCHA-guarded like sign-up; undefined when Turnstile is off.
      captchaToken: captchaToken || undefined,
    },
  });

  if (error) {
    throw error;
  }
}

// Terms versions checked at signup (see signUpWithEmail). Read only
// when the profile has none stored yet. acceptedAt is the time the
// account was created, by the server clock: the time of the checkbox, not that of the
// first signed-in page (which can be days later).
export async function getSignupLegalVersions(): Promise<{ terms?: string; privacy?: string; acceptedAt?: string }> {
  const { data } = await getSupabaseBrowserClient().auth.getUser();
  const metadata = data.user?.user_metadata ?? {};
  return {
    terms: typeof metadata.terms_version === "string" ? metadata.terms_version : undefined,
    privacy: typeof metadata.privacy_version === "string" ? metadata.privacy_version : undefined,
    acceptedAt: data.user?.created_at || undefined,
  };
}

export async function refreshCurrentUserEmailVerification(
  // When given, only a session for THIS address counts — a confirmed session
  // of another account signed in elsewhere is not this email being confirmed.
  expectedEmail?: string,
): Promise<boolean> {
  const supabase = getSupabaseBrowserClient();
  // getUser() validates against the server, returning the freshest
  // email_confirmed_at rather than the possibly-stale cached session.
  const { data, error } = await supabase.auth.getUser();

  if (error || !data.user) {
    return false;
  }

  if (
    expectedEmail !== undefined
    && data.user.email?.trim().toLowerCase() !== expectedEmail.trim().toLowerCase()
  ) {
    return false;
  }

  return Boolean(data.user.email_confirmed_at);
}

export async function requestSkillsetEmailChange(
  newEmail: string,
): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  const normalizedEmail = newEmail.trim().toLowerCase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("No authenticated user.");
  }

  if (!normalizedEmail || normalizedEmail === user.email?.toLowerCase()) {
    throw new Error("Use a different valid email address.");
  }
  await assertPermanentEmail(supabase, normalizedEmail);

  const { error } = await supabase.auth.updateUser(
    { email: normalizedEmail },
    { emailRedirectTo: authCallbackUrl("/auth/confirm") },
  );

  if (error) {
    throw error;
  }
}

export async function changeSkillsetPassword(
  currentPassword: string,
  nextPassword: string,
  captchaToken?: string,
): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user?.email) {
    throw new Error("Email/password authentication is required.");
  }

  // Re-authenticate by verifying the current password before allowing a change.
  // Same CAPTCHA contract as signInWithEmail: with Attack Protection on, GoTrue
  // refuses a password sign-in that carries no token — and this is one.
  const { error: reauthError } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
    options: captchaToken ? { captchaToken } : undefined,
  });

  if (reauthError) {
    throw reauthError;
  }

  await assertPasswordNotBreached(nextPassword);

  const { error } = await supabase.auth.updateUser({ password: nextPassword });

  if (error) {
    throw error;
  }
}

export async function signOutOfSkillsetMind(): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  const { error } = await supabase.auth.signOut();

  if (error) {
    throw error;
  }
}

// Shared by getAuthErrorMessage and the flow-specific predicates below, so a
// new GoTrue error shape only has to be taught to one place.
function authErrorMatcher(error: unknown) {
  const details =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown; message?: unknown; status?: unknown })
      : {};
  // Only trust string fields — String(undefined) would leak "undefined" into
  // the UI, which is exactly the invisible/garbage-error class this fixes.
  const code = typeof details.code === "string" ? details.code.toLowerCase() : "";
  const rawMessage =
    typeof details.message === "string" ? details.message.trim() : "";
  const status = typeof details.status === "number" ? details.status : undefined;
  const message = rawMessage.toLowerCase();

  return {
    rawMessage,
    status,
    matches: (needle: string) =>
      code.includes(needle) || message.includes(needle),
  };
}

// The generic copy for this case is "Too many attempts", which reads as "your
// request did not go through". For anything that sends an email, the opposite
// is true: the limit only trips because an earlier send succeeded. Callers that
// know which email they asked for use this to say so.
export function isEmailRateLimitError(error: unknown): boolean {
  const { matches } = authErrorMatcher(error);
  return matches("rate_limit") || matches("rate limit");
}

// Failures that happen before looking up the account (the security check, the
// connection). Showing these tells nobody whether an email has a signup.
export function isAccountNeutralAuthError(error: unknown): boolean {
  const { matches } = authErrorMatcher(error);
  return matches("captcha") || matches("network") || matches("fetch");
}

// Signup can only fail this way because the account is already there, so the
// way forward is signing in, not pressing "Create account" again. Callers that
// know that render the link.
export function isAccountExistsError(error: unknown): boolean {
  const { matches } = authErrorMatcher(error);
  return matches("user_already_exists") || matches("already registered");
}

export function getAuthErrorMessage(error: unknown, t?: (key: string) => string): string {
  const { rawMessage, status, matches } = authErrorMatcher(error);

  if (matches("multi-factor") || matches("aal2")) {
    return t?.("authFlow.errors.mfaRequired") ?? "Enter the code from your authenticator app to finish signing in.";
  }

  if (
    matches("invalid_credentials") ||
    matches("invalid login credentials") ||
    matches("invalid-credential")
  ) {
    return t?.("authFlow.errors.invalidCredentials") ?? "Incorrect email or password.";
  }

  if (matches("email_not_confirmed") || matches("email not confirmed")) {
    return t?.("authFlow.errors.emailNotConfirmed") ?? "Verify your email to finish signing in. Check your inbox for the link.";
  }

  if (isAccountExistsError(error)) {
    return t?.("authFlow.errors.accountExists") ?? "An account already exists with this email.";
  }

  if (matches("disposable_email")) {
    return t?.("authFlow.errors.disposableEmail") ?? "Use a permanent email address. Temporary ones cannot be used here.";
  }

  if (matches("pwned_password")) {
    return t?.("authFlow.errors.pwnedPassword") ?? "This password appeared in a known data breach. Pick a different one to keep the account secure.";
  }

  if (matches("weak_password") || matches("password should be at least")) {
    return t?.("authFlow.errors.weakPassword") ?? "Use a stronger password with at least 8 characters.";
  }

  // Supabase refuses every sign-in/signup when CAPTCHA protection is on in the
  // project but the client sends no token. Raw GoTrue text ("captcha protection:
  // request disallowed") leaks config detail and tells the visitor nothing.
  if (matches("captcha")) {
    return t?.("authFlow.errors.captcha") ?? "The security check did not go through. Reload the page and try again.";
  }

  // Covers over_email_send_rate_limit, over_request_rate_limit and the
  // human-readable "rate limit" variants GoTrue puts in messages.
  if (matches("rate_limit") || matches("rate limit")) {
    return t?.("authFlow.errors.rateLimit") ?? "Too many attempts. Wait a moment and try again.";
  }

  if (matches("otp_expired") || matches("token has expired")) {
    return t?.("authFlow.errors.otpExpired") ?? "That link or code expired. Request a fresh one and try again.";
  }

  if (matches("invalid_otp") || matches("invalid totp") || matches("otp")) {
    return t?.("authFlow.errors.invalidOtp") ?? "That code didn't match. Check your authenticator app and try again.";
  }

  if (matches("user_not_found")) {
    return t?.("authFlow.errors.userNotFound") ?? "We couldn't find an account for that email.";
  }

  if (matches("provider is not enabled") || matches("validation_failed")) {
    return t?.("authFlow.errors.providerUnavailable") ?? "This sign-in method isn't enabled yet.";
  }

  if (matches("email address") && matches("invalid")) {
    return t?.("authFlow.errors.invalidEmail") ?? "Enter a valid email address.";
  }

  if (matches("same_password") || matches("different from the old")) {
    return t?.("authFlow.errors.samePassword") ?? "Your new password must be different from your old password.";
  }

  if (matches("error sending recovery email")) {
    return t?.("authFlow.errors.recoveryEmail") ?? "We could not send the password reset email. Please try again in a few minutes or contact support.";
  }

  // GoTrue signals a broken SMTP pipeline with this exact message and rolls
  // the signup back — surface it as a real failure, never a blank error.
  if (matches("error sending confirmation email")) {
    return t?.("authFlow.errors.confirmationEmail") ?? "We could not send the confirmation email. Please try again in a few minutes or contact support.";
  }

  // Any other unexpected_failure / HTTP 500 is a generic server-side error
  // (this mapper is shared by sign-in, MFA, password change and recovery), so
  // stay operation-neutral instead of guessing which flow broke.
  if (matches("unexpected_failure") || status === 500) {
    return t?.("authFlow.errors.server") ?? "Something went wrong on our end. Please try again in a few minutes.";
  }

  if (matches("network") || matches("fetch")) {
    return t?.("authFlow.errors.network") ?? "Network request failed. Check your connection and try again.";
  }

  // Localized callers use safe generic copy for unknown provider failures;
  // preserve the existing message contract for callers without a translator.
  return t?.("authFlow.errors.unknown") ?? (rawMessage || "Something went wrong. Please try again.");
}

// ---------------------------------------------------------------------------
// Two-factor authentication (TOTP)
//
// Supabase models the second factor as an assurance-level gate rather than a
// thrown error: signInWithPassword succeeds at aal1, and a verified TOTP factor
// means the session must be raised to aal2. To preserve the existing UI's
// error-driven flow (catch -> show code input -> completeMfaSignIn), the sign-in
// helper detects the aal1->aal2 gap and throws MfaRequiredError.
// ---------------------------------------------------------------------------

export class MfaRequiredError extends Error {
  readonly code = "auth/multi-factor-auth-required";
  readonly factorId: string;

  constructor(factorId: string) {
    super("Multi-factor authentication required.");
    this.name = "MfaRequiredError";
    this.factorId = factorId;
  }
}

/** Opaque handle returned by startTotpEnrollment and consumed by finish. */
export type TotpSecret = { factorId: string };

/** A verified authenticator factor on the current user. */
export type EnrolledFactor = {
  uid: string;
  displayName: string;
  enrolledAt: string | null;
};

export function isMultiFactorRequiredError(
  error: unknown,
): error is MfaRequiredError {
  if (error instanceof MfaRequiredError) {
    return true;
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String((error as { code?: unknown }).code).includes("multi-factor")
  );
}

/**
 * An aal1 session on an account that has a verified factor: Supabase answers
 * `nextLevel: "aal2"` with `currentLevel: "aal1"`. Local read — it decodes the
 * stored JWT and looks at the stored user's factors — with no trip to the server.
 * What really decides is the server gate (src/lib/supabase/server.ts);
 * this one is what keeps the interface from opening.
 */
async function isSecondFactorPending(
  supabase: SupabaseClient<Database>,
  failClosed = false,
): Promise<boolean> {
  const { data, error } =
    await supabase.auth.mfa.getAuthenticatorAssuranceLevel();

  if (error || !data) {
    if (failClosed) throw new Error("Auth assurance unavailable");
    return false;
  }

  if (data.currentLevel === "aal2") {
    return false;
  }

  if (data.nextLevel === "aal2") {
    return true;
  }

  // Supabase Auth does not send `user.factors` for the aal1 session, and so
  // `nextLevel` comes out "aal1" even on an account with TOTP. The database knows
  // (session_is_strong reads auth.mfa_factors). "Weak" only becomes "owes the code"
  // if the account is released; a blocked account is another path.
  // Legacy callers keep the fallback; listener and snapshot require positive
  // proof and close the interface if this check fails.
  try {
    const { data: strong, error: strongError } =
      await supabase.rpc("session_is_strong");
    if (failClosed && (strongError || typeof strong !== "boolean")) {
      throw new Error("Auth assurance unavailable");
    }
    if (strongError || strong !== false) {
      return false;
    }

    const { data: allowed, error: allowedError } =
      await supabase.rpc("account_session_allowed");
    if (failClosed && (allowedError || typeof allowed !== "boolean")) {
      throw new Error("Auth assurance unavailable");
    }
    if (failClosed && !allowed) throw new Error("Auth session is not allowed");
    return !allowedError && allowed === true;
  } catch {
    if (failClosed) throw new Error("Auth assurance unavailable");
    return false;
  }
}

type MyFactor = {
  id: string;
  factorType: string;
  status: string;
  friendlyName: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

/**
 * The account's own factors through the server route (admin API),
 * because the client list (`mfa.listFactors`) comes out empty on the aal1 session.
 * null = route unavailable; the caller falls back to the client list.
 */
async function fetchMyFactors(): Promise<MyFactor[] | null> {
  try {
    const response = await fetch("/api/auth/second-factor", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) {
      return null;
    }
    const body = (await response.json()) as { factors?: unknown };
    return Array.isArray(body.factors) ? (body.factors as MyFactor[]) : null;
  } catch {
    return null;
  }
}

async function findVerifiedTotpId(
  supabase: SupabaseClient<Database>,
): Promise<string | null> {
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const fromClient = factors?.totp?.find(
    (factor) => factor.status === "verified",
  );
  if (fromClient) {
    return fromClient.id;
  }

  const fromServer = (await fetchMyFactors())?.find(
    (factor) => factor.factorType === "totp" && factor.status === "verified",
  );
  return fromServer?.id ?? null;
}

async function findPendingSecondFactor(
  supabase: SupabaseClient<Database>,
): Promise<MfaRequiredError | null> {
  if (!(await isSecondFactorPending(supabase))) {
    return null;
  }

  const factorId = await findVerifiedTotpId(supabase);
  if (!factorId) {
    // Owes the code, but the factor did not come (route down): never go on as
    // signed in. Falls to the login network message, and trying again fixes it.
    throw new Error("Could not load your two-factor setup (network). Please try again.");
  }
  return new MfaRequiredError(factorId);
}

async function requireSecondFactorIfNeeded(
  supabase: SupabaseClient<Database>,
): Promise<void> {
  const pending = await findPendingSecondFactor(supabase);

  if (pending) {
    throw pending;
  }
}

/**
 * The aal1 session left in the cookie of someone who closed the code screen. The
 * login screen calls this on mount to resume the challenge instead of asking for the password
 * again — it is the way out of the `mfa_required` state. Null when nothing is pending.
 */
export async function getPendingSecondFactor(): Promise<MfaRequiredError | null> {
  return findPendingSecondFactor(getSupabaseBrowserClient());
}

export async function completeMfaSignIn(
  error: MfaRequiredError,
  code: string,
): Promise<SkillsetUser> {
  const supabase = getSupabaseBrowserClient();

  const { data: challenge, error: challengeError } =
    await supabase.auth.mfa.challenge({ factorId: error.factorId });

  if (challengeError) {
    throw challengeError;
  }

  const { error: verifyError } = await supabase.auth.mfa.verify({
    factorId: error.factorId,
    challengeId: challenge.id,
    code: code.trim(),
  });

  if (verifyError) {
    throw verifyError;
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("No authenticated user after MFA.");
  }

  await claimCourseAccess(supabase);

  return mapSupabaseUser(user, await getUserProfile(user.id));
}

export async function startTotpEnrollment(): Promise<{
  secret: TotpSecret;
  secretKey: string;
  otpauthUrl: string;
  qrCode: string | null;
}> {
  const supabase = getSupabaseBrowserClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("Sign in again before enabling two-factor authentication.");
  }

  // Clear any stale unverified factor so re-enrollment never hits a limit clash.
  const fromServer = await fetchMyFactors();
  const staleIds = fromServer
    ? fromServer
        .filter((factor) => factor.factorType === "totp" && factor.status !== "verified")
        .map((factor) => factor.id)
    : ((await supabase.auth.mfa.listFactors()).data?.all ?? [])
        .filter((factor) => factor.factor_type === "totp" && factor.status !== "verified")
        .map((factor) => factor.id);
  for (const factorId of staleIds) {
    await supabase.auth.mfa.unenroll({ factorId });
  }

  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
  });

  if (error) {
    throw error;
  }

  return {
    secret: { factorId: data.id },
    secretKey: data.totp.secret,
    otpauthUrl: data.totp.uri,
    qrCode: safeQrDataUri(data.totp.qr_code),
  };
}

/**
 * Supabase returns the QR as an SVG in a data URI. It is only drawn through
 * `<img src>`, where an SVG does not run script; even so, only an SVG
 * data URI passes — anything else becomes null and the screen keeps the manual key.
 */
export function safeQrDataUri(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("data:image/svg+xml")
    ? value
    : null;
}

export async function finishTotpEnrollment(
  secret: TotpSecret,
  code: string,
  displayName = "Authenticator app",
): Promise<void> {
  void displayName; // API parity; Supabase names the factor at enroll time.
  const supabase = getSupabaseBrowserClient();

  const { data: challenge, error: challengeError } =
    await supabase.auth.mfa.challenge({ factorId: secret.factorId });

  if (challengeError) {
    throw challengeError;
  }

  const { error } = await supabase.auth.mfa.verify({
    factorId: secret.factorId,
    challengeId: challenge.id,
    code: code.trim(),
  });

  if (error) {
    throw error;
  }
}

export async function listEnrolledTotpFactors(): Promise<EnrolledFactor[]> {
  const fromServer = await fetchMyFactors();
  if (fromServer) {
    return fromServer
      .filter((factor) => factor.factorType === "totp" && factor.status === "verified")
      .map((factor) => ({
        uid: factor.id,
        displayName: factor.friendlyName ?? "Authenticator app",
        enrolledAt: factor.updatedAt ?? factor.createdAt ?? null,
      }));
  }

  const supabase = getSupabaseBrowserClient();
  const { data, error } = await supabase.auth.mfa.listFactors();

  if (error || !data) {
    return [];
  }

  return data.totp
    .filter((factor) => factor.status === "verified")
    .map((factor) => ({
      uid: factor.id,
      displayName: factor.friendly_name ?? "Authenticator app",
      enrolledAt: factor.updated_at ?? factor.created_at ?? null,
    }));
}

export async function unenrollTotpFactor(factorUid: string): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  const { error } = await supabase.auth.mfa.unenroll({ factorId: factorUid });

  if (error) {
    throw error;
  }
}

// "Email not confirmed" on sign-in: the person created the account and did not click the
// link (or it did not arrive). Before, this became a generic error sentence; now
// the login screen shows the same gate as signup, with "resend".
export function isEmailNotConfirmedError(error: unknown): boolean {
  const { matches } = authErrorMatcher(error);
  return matches("email_not_confirmed") || matches("email not confirmed");
}

// Resends the signup confirmation link. The "confirm your email" screen was
// a dead end: if the email did not arrive, the only option was "go to
// login" — which returned "email not confirmed". 5 real accounts were
// stuck like that since Aug 26.
export async function resendSignupConfirmation(
  email: string,
  confirmNext: string = "/welcome",
  captchaToken?: string,
): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  const { error } = await supabase.auth.resend({
    type: "signup",
    email,
    options: {
      emailRedirectTo: authCallbackUrl(
        `/auth/confirm?next=${encodeURIComponent(confirmNext)}`,
      ),
      captchaToken: captchaToken || undefined,
    },
  });
  if (error) {
    throw error;
  }
}
