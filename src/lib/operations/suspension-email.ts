import type { SuspensionNoticeReason } from "@/domain/suspension-notice";
import type { Locale } from "@/lib/i18n/config";

type Copy = {
  subject: string;
  hello: (name: string) => string;
  opening: string;
  reasons: Record<SuspensionNoticeReason, string>;
  meanwhile: string;
  meanwhileTeacher: string;
  plan: string;
  appeal: string;
  team: string;
};

const COPY: Record<Locale, Copy> = {
  en: {
    subject: "Your SkillsetMind account",
    hello: (name) => (name ? `Hello ${name},` : "Hello,"),
    opening: "We reviewed your SkillsetMind account and suspended it.",
    reasons: {
      off_topic: "What you offer falls outside what we host: SkillsetMind serves coaches, facilitators and personal-development professionals, as stated in Section 5 of our Teacher Terms.",
      terms: "We found activity on it that goes against our Terms of Service.",
      payment: "There is an unresolved problem with a payment on it.",
      security: "We saw unusual activity on it and closed access to protect you and other members.",
    },
    meanwhile: "While it is suspended, you cannot sign in.",
    meanwhileTeacher: "While it is suspended, you cannot sign in and your products are not on sale.",
    plan: "Your plan is cancelled and will not renew. If a charge was already on its way and goes through, we refund it automatically.",
    appeal: "If you believe this is a mistake, reply to this email with the information you would like us to consider, and a person on our team will review it.",
    team: "The SkillsetMind Team",
  },
  es: {
    subject: "Tu cuenta de SkillsetMind",
    hello: (name) => (name ? `Hola, ${name}:` : "Hola:"),
    opening: "Revisamos tu cuenta de SkillsetMind y la suspendimos.",
    reasons: {
      off_topic: "Lo que ofreces queda fuera de lo que alojamos: SkillsetMind es para coaches, facilitadores y profesionales del desarrollo personal, como indica la Sección 5 de nuestros Términos para Profesores.",
      terms: "Encontramos en ella actividad contraria a nuestros Términos de Servicio.",
      payment: "Hay un problema sin resolver con un pago.",
      security: "Vimos actividad inusual y cerramos el acceso para protegerte a ti y a los demás miembros.",
    },
    meanwhile: "Mientras esté suspendida, no puedes iniciar sesión.",
    meanwhileTeacher: "Mientras esté suspendida, no puedes iniciar sesión y tus productos no están a la venta.",
    plan: "Tu plan está cancelado y no se renovará. Si un cobro ya estaba en camino y se completa, lo reembolsamos automáticamente.",
    appeal: "Si crees que es un error, responde a este correo con la información que quieras que tengamos en cuenta y una persona de nuestro equipo la revisará.",
    team: "El equipo de SkillsetMind",
  },
};

const HTML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => HTML_ENTITIES[char]);

/** The person typed their own name: one short line, without links or markup. */
function plainName(value: string): string {
  const name = value.replace(/\s+/g, " ").trim();
  return name.length > 60 || /[<>/:@]|www\./i.test(name) ? "" : name;
}

export function buildSuspensionEmail({ locale, name, reason, isTeacher, planCancelled }: {
  locale: Locale; name: string; reason: SuspensionNoticeReason; isTeacher: boolean; planCancelled: boolean;
}) {
  const copy = COPY[locale];
  const paragraphs = [
    copy.hello(plainName(name)),
    `${copy.opening} ${copy.reasons[reason]}`,
    isTeacher ? copy.meanwhileTeacher : copy.meanwhile,
    ...(planCancelled ? [copy.plan] : []),
    copy.appeal,
    copy.team,
  ];
  return {
    subject: copy.subject,
    text: paragraphs.join("\n\n"),
    html: `<div style="font-family:'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#102a43;max-width:560px;">
${paragraphs.map((paragraph) => `  <p>${escapeHtml(paragraph)}</p>`).join("\n")}
</div>`,
  };
}
