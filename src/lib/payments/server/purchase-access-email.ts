import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";

export type PurchaseAccessEmail = {
  /** The buyer's account email: the recipient, and the address they sign in with. */
  email: string;
  courseTitle: string;
  /** Plain classroom link: it never expires, and needs the buyer to sign in. */
  courseUrl: string;
  locale: Locale;
  /** The sale's payout_ledger id (order id or invoice id). */
  idempotencyKey: string;
  /**
   * Only on the first charge of a subscription: the email confirms in writing
   * the renewal terms and how to cancel (the "acknowledgment" of the automatic
   * renewal laws). `amountMinor` is the price of each renewal, value x 100.
   */
  renewal?: PurchaseRenewalTerms;
  /**
   * A buyer from the EU, EEA or UK who ticked the immediate-access checkbox:
   * the email confirms the order and the acknowledgment on a durable medium.
   */
  withdrawalConsent?: boolean;
  /** A buyer with no password (guest checkout): the button signs them in. */
  signIn?: PurchaseSignIn | null;
  /** The buyer asked for a new link: not a purchase confirmation. */
  resend?: boolean;
};

export type PurchaseSignIn = {
  /** One-use sign-in link, dead after an hour. Null when it could not be made. */
  url: string | null;
  /** Page that sends a new link. It does not expire. */
  renewUrl: string | null;
};

export type PurchaseRenewalTerms = {
  amountMinor: number;
  currency: string;
  interval: "month" | "year";
};

export type CreatorSaleEmail = {
  /** The course owner's account email. */
  email: string;
  courseTitle: string;
  /** Stored amount: value x 100 for every currency (see currencies.ts). */
  amountMinor: number;
  currency: string;
  /** The creator's sales page. */
  salesUrl: string;
  idempotencyKey: string;
};

const RESEND_URL = "https://api.resend.com/emails";
const FROM = "SkillsetMind <no-reply@skillsetmind.com>";
const SUPPORT = "support@skillsetmind.com";

const COPY: Record<Locale, {
  subject: (title: string) => string;
  intro: string;
  open: string;
  signIn: (email: string) => string;
  resendSubject: (title: string) => string;
  resendIntro: string;
  oneClick: string;
  renew: string;
  getLink: string;
  help: string;
  renewal: (price: string, interval: "month" | "year") => string;
  renewalCancel: string;
  withdrawalConsent: string;
}> = {
  en: {
    subject: (title) => `Your course is ready: ${title}`,
    intro: "Thanks for your purchase. Your course is ready:",
    open: "Open your course",
    signIn: (email) => `Sign in with ${email}, the email on your SkillsetMind account.`,
    resendSubject: (title) => `Your access link: ${title}`,
    resendIntro: "Here is your new access link:",
    oneClick: "No password needed: the button signs you in. It works once and expires after an hour.",
    renew: "Opening this later? Get a new link",
    getLink: "Get your access link",
    help: "Questions? Write to",
    renewal: (price, interval) =>
      `This is a subscription. It renews automatically at ${price} every ${interval === "year" ? "year" : "month"} until you cancel.`,
    renewalCancel:
      "To cancel, open your course and choose \"Cancel subscription\" under Subscription. You keep access until the end of the period you already paid for.",
    withdrawalConsent:
      "At checkout you asked for access to start right away and acknowledged that you lose your 14-day right of withdrawal once access starts.",
  },
  es: {
    subject: (title) => `Tu curso está listo: ${title}`,
    intro: "Gracias por tu compra. Tu curso ya está disponible:",
    open: "Abrir tu curso",
    signIn: (email) => `Inicia sesión con ${email}, el correo de tu cuenta de SkillsetMind.`,
    resendSubject: (title) => `Tu enlace de acceso: ${title}`,
    resendIntro: "Aquí tienes tu nuevo enlace de acceso:",
    oneClick: "No necesitas contraseña: el botón inicia tu sesión. Funciona una sola vez y vence en una hora.",
    renew: "¿Lo abres más tarde? Pide un enlace nuevo",
    getLink: "Recibir tu enlace de acceso",
    help: "¿Preguntas? Escríbenos a",
    renewal: (price, interval) =>
      `Esta compra es una suscripción. Se renueva automáticamente por ${price} cada ${interval === "year" ? "año" : "mes"} hasta que canceles.`,
    renewalCancel:
      "Para cancelar, abre tu curso y elige «Cancelar suscripción» en Suscripción. Conservas el acceso hasta el final del período que ya pagaste.",
    withdrawalConsent:
      "Al comprar pediste que el acceso empezara de inmediato y reconociste que pierdes tu derecho de desistimiento de 14 días cuando empieza el acceso.",
  },
};

const HTML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ENTITIES[char]);
}

// One line: a title with line breaks must not break the subject header.
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const PARAGRAPH = "font-family:'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#102a43;max-width:560px;";
const BUTTON = "display:inline-block;padding:12px 28px;background-color:#102a43;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:bold;";

/** Subject, HTML and plain-text parts. The course title is creator input: escaped in HTML. */
export function buildPurchaseAccessEmail({ email, courseTitle, courseUrl, locale, renewal, withdrawalConsent, signIn, resend }: PurchaseAccessEmail) {
  const copy = COPY[locale] ?? COPY[DEFAULT_LOCALE];
  const title = oneLine(courseTitle);
  const safeTitle = escapeHtml(title);
  // Guest buyer: the button signs them in, or leads to the page that sends the link.
  const buttonUrl = signIn?.url ?? signIn?.renewUrl ?? courseUrl;
  const button = signIn && !signIn.url && signIn.renewUrl ? copy.getLink : copy.open;
  const renewUrl = signIn?.url ? signIn.renewUrl : null;
  const howToEnter = signIn?.url ? copy.oneClick : signIn?.renewUrl ? null : copy.signIn(email);
  const intro = resend ? copy.resendIntro : copy.intro;
  const safeUrl = escapeHtml(buttonUrl);
  // Subscription: price and interval of each renewal, and how to cancel.
  const renewalLines = [
    ...(renewal
      ? [
          copy.renewal(
            new Intl.NumberFormat(locale, { style: "currency", currency: renewal.currency.toUpperCase() })
              .format(renewal.amountMinor / 100),
            renewal.interval,
          ),
          copy.renewalCancel,
        ]
      : []),
    // Immediate access (EU, EEA and UK): the written confirmation.
    ...(withdrawalConsent ? [copy.withdrawalConsent] : []),
  ];

  const text = [
    intro,
    title,
    "",
    `${button}: ${buttonUrl}`,
    "",
    ...(howToEnter ? [howToEnter, ""] : []),
    ...(renewUrl ? [`${copy.renew}: ${renewUrl}`, ""] : []),
    ...renewalLines.flatMap((line) => [line, ""]),
    `${copy.help} ${SUPPORT}.`,
  ].join("\n");

  const html = `<div style="${PARAGRAPH}">
  <p>${intro}</p>
  <p style="font-size:18px;font-weight:bold;">${safeTitle}</p>
  <p><a href="${safeUrl}" style="${BUTTON}">${button}</a></p>${signIn ? "" : `
  <p style="font-size:13px;word-break:break-all;"><a href="${safeUrl}" style="color:#102a43;">${safeUrl}</a></p>`}${howToEnter ? `
  <p>${escapeHtml(howToEnter)}</p>` : ""}${renewUrl ? `
  <p><a href="${escapeHtml(renewUrl)}" style="color:#102a43;font-weight:bold;">${copy.renew}</a></p>` : ""}${renewalLines.map((line) => `\n  <p>${escapeHtml(line)}</p>`).join("")}
  <p>${copy.help} <a href="mailto:${SUPPORT}" style="color:#102a43;font-weight:bold;">${SUPPORT}</a>.</p>
</div>`;

  return { subject: resend ? copy.resendSubject(title) : copy.subject(title), html, text };
}

/**
 * The creator's "new sale" email. Carries nothing about the buyer: "a new
 * student", the course, the amount and the sales page.
 *
 * ponytail: English only. The app stores no language for creators; give this
 * a COPY map like the buyer's once it does.
 */
export function buildCreatorSaleEmail({ courseTitle, amountMinor, currency, salesUrl }: CreatorSaleEmail) {
  const title = oneLine(courseTitle);
  // House convention: every stored amount is value x 100, and Intl drops the
  // fraction for zero-decimal currencies (JPY 100000 -> ¥1,000).
  const amount = new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);
  const intro = "A new student just bought your course:";
  const open = "See your sales";
  const payout = "Stripe pays this sale out to your own Stripe account.";
  const safeUrl = escapeHtml(salesUrl);

  const text = [intro, title, `Amount: ${amount}`, "", `${open}: ${salesUrl}`, "", payout].join("\n");

  const html = `<div style="${PARAGRAPH}">
  <p>${intro}</p>
  <p style="font-size:18px;font-weight:bold;">${escapeHtml(title)}</p>
  <p>Amount: <strong>${escapeHtml(amount)}</strong></p>
  <p><a href="${safeUrl}" style="${BUTTON}">${open}</a></p>
  <p>${payout}</p>
</div>`;

  return { subject: `New sale: ${title}`, html, text };
}

/**
 * Resend's HTTP API — the provider behind the project's Auth SMTP, sending from
 * the already-verified domain. Plain fetch: no SDK, no dependency. It does not
 * touch Supabase Auth, so it spends none of the project-wide auth email quota.
 *
 * Skips with one warning when RESEND_API_KEY is unset. Throws on a non-2xx or
 * a network error so the caller can log and alert. Also used by the signup
 * confirmation reminder (src/app/api/cron/confirmation-reminder).
 */
export async function sendResendEmail({ to, subject, html, text, idempotencyKey, replyTo }: {
  to: string; subject: string; html: string; text: string; idempotencyKey: string;
  /** Where an answer goes, for the emails that invite one. */
  replyTo?: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn("RESEND_API_KEY is not set; email skipped.");
    return;
  }

  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      // Resend answers a repeat of the same key without sending again (24 h
      // window), so even a double queue for one email delivers it once.
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({ from: FROM, to: [to], subject, html, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  // Status only: the response body is not worth echoing into logs.
  if (!response.ok) throw new Error(`Resend answered ${response.status}.`);
}

export type PlanTrialEndingEmail = {
  /** The creator's account email. */
  email: string;
  locale: Locale;
  trialEnd: Date;
  /** Next invoice amount_due in Stripe's smallest unit, including discounts. */
  amountMinor: number;
  currency: string;
  /** Billing page, where "Cancel plan" lives. */
  billingUrl: string;
};

const TRIAL_COPY: Record<Locale, {
  subject: (date: string) => string;
  body: (date: string, price: string) => string;
  cancel: string;
}> = {
  en: {
    subject: (date) => `Your free trial ends on ${date}`,
    body: (date, price) => `Your free trial ends on ${date}. Your next payment is ${price}.`,
    cancel: "Cancel here",
  },
  es: {
    subject: (date) => `Tu prueba gratis termina el ${date}`,
    body: (date, price) => `Tu prueba gratis termina el ${date}. Tu próximo pago es de ${price}.`,
    cancel: "Cancela aquí",
  },
};

/**
 * The reminder before a plan trial converts: "Your free trial ends on {date}.
 * Your next payment is {price}. Cancel here: {link}". The date uses the same
 * UTC−12 calendar as the checkout disclosure, so it is never later than the
 * real conversion anywhere. The preview describes only the next payment:
 * temporary discounts must not be presented as the ongoing renewal price.
 */
export function buildPlanTrialEndingEmail({ locale, trialEnd, amountMinor, currency, billingUrl }: PlanTrialEndingEmail) {
  const copy = TRIAL_COPY[locale] ?? TRIAL_COPY[DEFAULT_LOCALE];
  const date = trialDate(locale, trialEnd);
  const price = trialAmount(locale, amountMinor, currency);
  return planTrialEmail(locale, copy.subject(date), copy.body(date, price), copy.cancel, billingUrl);
}

/** Days sales stay open after a refused plan charge: creator_has_current_plan (SQL) decides. */
export const PLAN_PAYMENT_GRACE_DAYS = 7;

const PAYMENT_FAILED_COPY: Record<Locale, { subject: string; body: (price: string) => string; action: string }> = {
  en: {
    subject: "Your plan payment did not go through",
    body: (price) => `We could not charge ${price} for your SkillsetMind plan. Your products keep selling for ${PLAN_PAYMENT_GRACE_DAYS} days, at the Basic commission. After that, new sales stop until the payment goes through. Your products and students stay as they are.`,
    action: "Update your card",
  },
  es: {
    subject: "El pago de tu plan no se completó",
    body: (price) => `No pudimos cobrar ${price} por tu plan de SkillsetMind. Tus productos se siguen vendiendo durante ${PLAN_PAYMENT_GRACE_DAYS} días, con la comisión del plan Basic. Después, las ventas nuevas se detienen hasta que el pago se complete. Tus productos y estudiantes quedan como están.`,
    action: "Actualizar tu tarjeta",
  },
};

/** To the creator, on the first refusal of a plan charge. */
export function buildPlanPaymentFailedEmail({ locale, amountMinor, currency, billingUrl }: Pick<PlanTrialEndingEmail, "locale" | "amountMinor" | "currency" | "billingUrl">) {
  const copy = PAYMENT_FAILED_COPY[locale] ?? PAYMENT_FAILED_COPY[DEFAULT_LOCALE];
  return planTrialEmail(locale, copy.subject, copy.body(trialAmount(locale, amountMinor, currency)), copy.action, billingUrl);
}

export type PlanTrialStartedEmail = PlanTrialEndingEmail & { trialDays: number };

const TRIAL_STARTED_COPY: Record<Locale, {
  subject: (days: number) => string;
  body: (days: number, date: string, price: string) => string;
  cancel: string;
}> = {
  en: {
    subject: (days) => `Your ${days}-day free trial started`,
    body: (days, date, price) =>
      `Your ${days}-day free trial started. It ends on ${date}. Your next payment is ${price}. Your subscription renews until you cancel.`,
    cancel: "Cancel anytime",
  },
  es: {
    subject: (days) => `Tu prueba gratis de ${days} días empezó`,
    body: (days, date, price) =>
      `Tu prueba gratis de ${days} días empezó. Termina el ${date}. Tu próximo pago es de ${price}. Tu suscripción se renueva automáticamente hasta que canceles.`,
    cancel: "Cancela cuando quieras",
  },
};

/**
 * The acknowledgement right after a plan checkout opens a trial: "Your 14-day
 * free trial started. It ends on {date}. Your next payment is {price}."
 * Includes renewal and cancellation information. Same date and price rules as the
 * reminder above.
 */
export function buildPlanTrialStartedEmail({ locale, trialDays, trialEnd, amountMinor, currency, billingUrl }: PlanTrialStartedEmail) {
  const copy = TRIAL_STARTED_COPY[locale] ?? TRIAL_STARTED_COPY[DEFAULT_LOCALE];
  const price = trialAmount(locale, amountMinor, currency);
  const body = copy.body(trialDays, trialDate(locale, trialEnd), price);
  return planTrialEmail(locale, copy.subject(trialDays), body, copy.cancel, billingUrl);
}

export function buildPlanTrialEmailPayload(input: PlanTrialEndingEmail | PlanTrialStartedEmail): string {
  const content = "trialDays" in input ? buildPlanTrialStartedEmail(input) : buildPlanTrialEndingEmail(input);
  return JSON.stringify({ from: FROM, to: [input.email], ...content });
}

function trialDate(locale: Locale, date: Date): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "Etc/GMT+12" }).format(date);
}

function trialAmount(locale: Locale, amountMinor: number, currency: string): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: currency.toUpperCase() }).format(amountMinor / 100);
}

function planTrialEmail(locale: Locale, subject: string, body: string, cancel: string, billingUrl: string) {
  const safeUrl = escapeHtml(billingUrl);
  const help = (COPY[locale] ?? COPY[DEFAULT_LOCALE]).help;
  const text = [body, "", `${cancel}: ${billingUrl}`, "", `${help} ${SUPPORT}.`].join("\n");
  const html = `<div style="${PARAGRAPH}">
  <p>${escapeHtml(body)}</p>
  <p><a href="${safeUrl}" style="${BUTTON}">${cancel}</a></p>
  <p style="font-size:13px;word-break:break-all;"><a href="${safeUrl}" style="color:#102a43;">${safeUrl}</a></p>
  <p>${help} <a href="mailto:${SUPPORT}" style="color:#102a43;font-weight:bold;">${SUPPORT}</a>.</p>
</div>`;
  return { subject, html, text };
}

export async function sendPurchaseAccessEmail(input: PurchaseAccessEmail): Promise<void> {
  const message = { to: input.email, ...buildPurchaseAccessEmail(input), idempotencyKey: input.idempotencyKey };
  try {
    await sendResendEmail(message);
  } catch (error) {
    // For a buyer with no password this e-mail is the only way in, and nothing
    // sends it later. One more try, unless the provider refused the message:
    // same body and same key, so it never arrives twice.
    if (error instanceof Error && /answered 4(?!29)/.test(error.message)) throw error;
    await sendResendEmail(message);
  }
}

export async function sendCreatorSaleEmail(input: CreatorSaleEmail): Promise<void> {
  await sendResendEmail({ to: input.email, ...buildCreatorSaleEmail(input), idempotencyKey: input.idempotencyKey });
}
