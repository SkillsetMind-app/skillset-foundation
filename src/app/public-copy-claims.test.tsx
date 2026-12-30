// Public www copy: no earnings claims on /pricing, psychologists named on the
// home only (decision of 2026-09-25; the footer and /for-creators still do not),
// payout countries disclosed on /for-creators and /fees-and-payouts exactly as
// the teacher terms state them (legalPages.teacherTerms.text5), and no
// activation fee anywhere: the plans are the whole price.
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PricingPage, { generateMetadata as pricingMetadata } from "@/app/pricing/page";
import CreatorsPage, { generateMetadata as creatorsMetadata } from "@/app/for-creators/page";
import FeesPage, { generateMetadata as feesMetadata } from "@/app/fees-and-payouts/page";
import HelpPage, { generateMetadata as helpMetadata } from "@/app/help/page";
import { generateMetadata as homeMetadata } from "@/app/page";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import { CapabilitiesGrid } from "@/components/site/capabilities-grid";
import { ForCreatorsBand } from "@/components/site/for-creators-band";
import { HomeFactsBand } from "@/components/site/home-facts-band";
import { HomeFaq } from "@/components/site/home-faq";
import { HomeWhoFor } from "@/components/site/home-who-for";
import { HowItWorksStrip } from "@/components/site/how-it-works-strip";
import { MarketingHero } from "@/components/site/marketing-hero";
import { PromisePreviewBand } from "@/components/site/promise-preview-band";
import { helpFaqCategories } from "@/data/help-faq";
import en from "@/data/i18n/en.json";
import es from "@/data/i18n/es.json";
import { plans } from "@/data/plans";
import { buildAssistantKnowledge } from "@/lib/assistant/knowledge";

const state = vi.hoisted(() => ({ locale: "en" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: state.locale }) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/site/site-nav", () => ({ SiteNav: () => null }));
vi.mock("@/components/site/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/assistant/config", () => ({ isAssistantEnabled: true }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ refreshUser: vi.fn(), status: "unauthenticated", user: null, signOut: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  state.locale = "en";
});

const incomeClaims =
  /\$3,500|\$11,000|\$400|\$380|Worth it from|Conviene a partir de|earning around|creators earning|ingresan|break-even|punto(s)? de equilibrio/i;

// Any mention of a fee to activate or switch on a creator storefront, EN and ES:
// the words, a US${amount} placeholder next to "fee", and an "active storefront"
// that something else has to unlock.
const activationFee =
  /activation fee|activat\w* (your |the )?storefront|storefront activation|activation (charge|cost|payment)|one-time (US\$\S+ )?(activation|fee)|(setup|publishing) fee|US\$\s?\{amount\}[^"]{0,80}\bfee|\bfee\b[^"]{0,80}US\$\s?\{amount\}|US\$\s?25\b|\$25(?!\d)|active storefront|tarifa (única )?de activación|tarifa única|(cuota|cargo|costo|coste|pago) (único )?de activación|activación única|activación de (la|tu) tienda|activ\w* (de )?tu tienda|activar tienda|tienda activa/i;

const dictionaries = [["en", en], ["es", es]] as const;

// The only "free" the house accepts: the name of the 7-day trial, EN and ES.
// On /for-creators the number comes in one paragraph and the label in the next
// ("7" + "Day free trial"), so the label goes in whole.
const freeTrialWording =
  /(\d+|\{days\})-day free trial|Day free trial|prueba gratis de (\d+|\{days\}) días|Días de prueba gratis/gi;

describe("public pricing makes no earnings claims", () => {
  it.each(["en", "es"])("the %s /pricing page shows fees, never income bands or break-even points", async (locale) => {
    state.locale = locale;
    const { container } = render(await PricingPage());
    expect(container.textContent).not.toMatch(incomeClaims);
    // The fee facts stay: each plan's percent + $0.30 and the $100 sample sale.
    for (const percent of ["10%", "4.9%", "2.9%"]) expect(container.textContent).toContain(percent);
    expect(container.textContent).toContain("$0.30");
    expect(container.textContent).toContain("$100");
  });

  it.each(dictionaries)("the %s dictionary drops the break-even keys and income-band audiences", (_locale, dict) => {
    expect(dict.publicPages.pricing).not.toHaveProperty("worth_it_from");
    expect(dict.publicPages.pricing).not.toHaveProperty("mo_in_sales");
    for (const plan of Object.values(dict.publicPages.plans)) expect(plan.audience).not.toMatch(/\$/);
    expect(dict.publicPages.fees.full_plan_comparison_sample_breakdowns_and).not.toMatch(incomeClaims);
    expect(JSON.stringify(dict.publicPages.helpFaq)).not.toMatch(incomeClaims);
  });

  it("the plan data behind the pricing page and the assistant carries no income band", () => {
    for (const plan of plans) {
      expect(plan).not.toHaveProperty("breakEvenGmvUsd");
      expect(plan.audience).not.toMatch(/\$/);
    }
  });
});

describe("www positioning", () => {
  // 2026-11-13: one audience line everywhere — coaches and personal-development
  // professionals — and the brand phrase (the founder's) opens the home.
  const audience = /coaches (and|y) (personal-development professionals|profesionales del desarrollo personal)/;
  it.each(dictionaries)("the %s home, footer and /for-creators copy names the same audience", (_locale, dict) => {
    expect(JSON.stringify([dict.footer, dict.publicPages.creators])).not.toMatch(/psycholog|psicólog/i);
    for (const text of [dict.home.hero.support, dict.footer.tagline, dict.publicPages.creators.skillsetmind_is_designed_for_experts_who]) {
      expect(text).toMatch(audience);
      expect(text).not.toMatch(/facilitators and mentors|facilitadores y mentores/);
    }
    expect(dict.footer.tagline).toMatch(/Education, not therapy\.|Educación, no terapia\./);
    expect(dict.home.hero.alsoFor).toMatch(/Education, not therapy\.$|Educación, no terapia\.$/);
  });

  it.each([
    ["en", "Turn your knowledge into cash through a digital business."],
    ["es", "Convierte tu conocimiento en dinero a través de un negocio digital."],
  ] as const)("the %s home opens with the brand phrase as its headline", async (locale, brand) => {
    state.locale = locale;
    const { container } = render(await MarketingHero());
    expect(container.querySelector("h1")?.textContent).toBe(brand);
    expect(container.textContent).not.toMatch(incomeClaims);
  });
});

// Plans differ by commission and a few paid extras; accounts without a plan
// have daily caps (video uploads, advisor, manual access). Published products, active students,
// video storage and team seats are not enforced, so no public line may sell
// them as limits, and "same features, only the commission changes" is false.
describe("plan copy states only rules the product applies", () => {
  const unenforcedLimits = /published products|active students|students, video storage|team seats|within its limits|already applied|productos publicados|alumnos activos|alumnos, almacenamiento|miembros del equipo|dentro de sus límites|ya se aplicaban/i;
  const sameFeatures = /same features|same toolset|no locked features|every feature|only changes the commission|mismas funciones|mismo conjunto|sin funciones bloqueadas|todas las funciones|solo cambia la comisión/i;

  it.each(dictionaries)("the %s Promise, changelog and plan lines claim no unenforced limit and no feature parity", (_locale, dict) => {
    const copy = JSON.stringify([dict.home.promise, dict.home.capabilities, dict.publicPages.promise, dict.promiseChangelog, dict.publicPages.pricing, dict.publicPages.fees, dict.accountPlansPage]);
    expect(copy).not.toMatch(unenforcedLimits);
    expect(copy).not.toMatch(sameFeatures);
  });

  // There is no Free plan on offer: the Promise names Basic, never Free.
  it.each(dictionaries)("the %s Promise 02 says every plan sells, Basic included, and never mentions Free", (_locale, dict) => {
    expect(dict.publicPages.promise.no_plan_ever_blocks_you_from).toMatch(/^(Every plan can publish and sell|Todos los planes pueden publicar y vender)$/);
    expect(dict.publicPages.promise.the_selling_engine_is_on_every).toMatch(/Basic/);
    expect(dict.publicPages.promise.basic_publishes_and_sells).toMatch(/commission|comisión/);
    expect(JSON.stringify(dict.publicPages.promise)).not.toMatch(/\bFree\b/);
  });

  // No Free plan is on offer. Only the changelog, which records history, may
  // still name it.
  it.each(dictionaries)("the %s dictionary never offers a Free plan outside the changelog", (_locale, dict) => {
    const rest = Object.entries(dict).filter(([section]) => section !== "promiseChangelog");
    expect(JSON.stringify(rest)).not.toMatch(/Free plan|plan Free|Free included|incluido Free|costs nothing per month|sin costo mensual|on Free\b|en Free\b/);
  });

  // Every sale pays percent + fixed fee, so the 24-month lock covers both.
  it.each(dictionaries)("the %s Promise 01 locks the commission and the fixed fee for 24 months, with 90 days' notice", (_locale, dict) => {
    const lock = dict.publicPages.promise.the_commission_rate_of_the_plan;
    expect(lock).toMatch(/commission and the fixed per-sale fee|comisión y la tarifa fija por venta/);
    expect(lock).toMatch(/24 months from your subscription date|24 meses desde la fecha de tu suscripción/);
    expect(lock).toMatch(/90 days' notice|90 días de aviso/);
    expect(lock).toMatch(/export|exportarlo/);
  });

  // Promise 01 protects the rate; it must not assume the creator will sell.
  it.each(dictionaries)("the %s Promise 01 does not assume the creator will sell", (_locale, dict) => {
    expect(dict.publicPages.promise.the_rate_you_subscribe_at_is_the_one_you_keep).not.toMatch(/sell|selling|vender|venta/i);
  });

  // The offer is Starter and Pro, each with a trial. The internal free tier and
  // the retired Plus are not something the assistant may sell.
  it("the assistant's plan summary names the trial, the two plans and no feature parity", () => {
    const knowledge = buildAssistantKnowledge();
    expect(knowledge).not.toMatch(sameFeatures);
    expect(knowledge).not.toMatch(unenforcedLimits);
    expect(knowledge).toMatch(/7-day free trial/);
    expect(knowledge.replace(freeTrialWording, "")).not.toMatch(/free trial/i);
    expect(knowledge).not.toMatch(/Free plan|- Free:|Plus/);
  });
});

describe("creator payout-country disclosure", () => {
  const expected = {
    en: ["United States", "Canada", "United Kingdom", "Switzerland", "European Union", "Liechtenstein", "Norway", "Brazil"],
    es: ["Estados Unidos", "Canadá", "Reino Unido", "Suiza", "Unión Europea", "Liechtenstein", "Noruega", "Brasil"],
  } as const;

  it.each([
    ["en", "/for-creators", CreatorsPage],
    ["es", "/for-creators", CreatorsPage],
    ["en", "/fees-and-payouts", FeesPage],
    ["es", "/fees-and-payouts", FeesPage],
  ] as const)("%s %s states the payout countries", async (locale, _path, Page) => {
    state.locale = locale;
    const { container } = render(await Page());
    for (const text of expected[locale]) expect(container.textContent).toContain(text);
  });

  // "Immediately" and "start free" oversell: publishing needs the launch checks
  // and, where required, verification. Since 2026-10-06 no public plan is
  // free of a monthly fee: the page offers the 7-day free trial instead.
  it.each(["en", "es"])("%s /for-creators never promises immediate drafting or a free start", async (locale) => {
    state.locale = locale;
    const { container } = render(await CreatorsPage());
    const { description } = await creatorsMetadata();
    for (const text of [container.textContent, String(description)]) {
      expect(text).not.toMatch(/draft courses immediately|preparar cursos de inmediato|Start free|Empieza gratis/i);
    }
    expect(container.textContent).not.toMatch(/no monthly fee|sin mensualidad/);
    expect(container.textContent).toMatch(/7-day free trial|prueba gratis de 7 días/);
  });
});

// One guard over every public entry page. Production truth it defends:
// drafting is open; where verification is required it is approved before
// publishing; publishing passes launch checks; Starter and Pro each start with
// a 7-day free trial; there is no activation fee.
describe("public copy guard: home, /pricing, /fees-and-payouts, /for-creators, /help", () => {
  const falseClaims: ReadonlyArray<readonly [string, RegExp]> = [
    ["an earnings claim", incomeClaims],
    [
      "publishing or selling immediately",
      /publish[^.]{0,100}immediately|immediately[^.]{0,20}(publish|sell)|publica[^.]{0,100}de inmediato|de inmediato[^.]{0,20}(publica|vend)/i,
    ],
    [
      "drafting before verification or activation",
      /before (professional )?verification is complete|draft courses immediately|antes de completar la verificación|preparar cursos de inmediato/i,
    ],
    // Paid plans bill monthly whether or not you sell.
    ["paying only when you sell", /only pay when you sell|solo pagas cuando vendes/i],
    [
      "a free start",
      /\bstart(ing)? (teaching )?free\b|get started free|teach(ing)? free|free to start|free, takes minutes|empieza (a enseñar )?gratis|enseñar gratis|gratis para empezar|es gratis y toma/i,
    ],
    // House rule since 2026-11-13: SkillsetMind never calls itself free. Since
    // 2026-11-21 there is a single exception, decided by the owner: the 14-day
    // trial is always called "7-day free trial" (freeTrialWording, taken out of
    // the text before this check). Any other "free" is still barred.
    [
      "calling the platform free",
      /free trial|\d+ days free|days of free|account is free|free preview slot|prueba gratis|días gratis|cuenta es gratis/i,
    ],
  ];

  function expectNoFalseClaim(where: string, text: string) {
    const withoutTrialName = text.replace(freeTrialWording, "");
    for (const [claim, pattern] of falseClaims) {
      expect(withoutTrialName, `${where} carries ${claim}`).not.toMatch(pattern);
    }
  }

  // The owner's rule (2026-11-21): every mention of the 14 days carries the word
  // "free". The webinar promises a "7-day free trial"; the screen cannot say
  // just "trial".
  it.each(dictionaries)("the %s dictionary never names the trial without the word free", (_locale, dict) => {
    expect(JSON.stringify(dict)).not.toMatch(
      /(\d+|\{days\})-day trial|prueba de (\d+|\{days\}) días|"Day trial|"Días de prueba,|"Trial — ends|"Prueba — termina/i,
    );
  });

  // Since 2026-09-25 the home names psychologists as part of its audience (a
  // decision of the owner). Every other public entry page still does not.
  const psychologistFraming = /psycholog|psicólog/i;

  const wrap = (locale: string, node: ReactNode) => <I18nProvider initialLocale={locale as "en" | "es"}>{node}</I18nProvider>;

  async function home() {
    return (
      <>
        {await MarketingHero()}
        {await HomeFactsBand()}
        {await HowItWorksStrip()}
        {await CapabilitiesGrid()}
        {await HomeWhoFor()}
        {await PromisePreviewBand()}
        {await HomeFaq()}
        {await ForCreatorsBand()}
      </>
    );
  }

  const pages = [
    ["home", home, homeMetadata],
    ["/pricing", PricingPage, pricingMetadata],
    ["/fees-and-payouts", FeesPage, feesMetadata],
    ["/for-creators", CreatorsPage, creatorsMetadata],
    ["/help", HelpPage, helpMetadata],
  ] as const;

  const cases = (["en", "es"] as const).flatMap((locale) =>
    pages.map(([path, Page, metadata]) => [locale, path, Page, metadata] as const),
  );

  it.each(cases)("%s %s renders no false claim and no activation fee", async (locale, path, Page, metadata) => {
    state.locale = locale;
    const { container } = render(wrap(locale, await Page()));
    const meta = await metadata();
    const text = `${container.textContent} ${String(meta.title)} ${String(meta.description)}`;
    expectNoFalseClaim(`${locale} ${path}`, text);
    expect(text, `${locale} ${path} mentions an activation fee`).not.toMatch(activationFee);
    if (path !== "home") expect(text, `${locale} ${path} carries psychologist framing`).not.toMatch(psychologistFraming);
  });

  it.each(dictionaries)("the %s copy behind those pages (nav, home, plans, fees, creators, help) carries no false claim", (locale, dict) => {
    const p = dict.publicPages;
    expectNoFalseClaim(`${locale} dictionary`, JSON.stringify([dict.nav, dict.home, dict.footer, p.pricing, p.plans, p.fees, p.creators, p.help, p.helpFaq]));
    expect(JSON.stringify([dict.nav, dict.footer, p.pricing, p.plans, p.fees, p.creators, p.help, p.helpFaq])).not.toMatch(psychologistFraming);
  });

  it("the English sources shared with the assistant carry no false claim", () => {
    expectNoFalseClaim("help-faq.ts", JSON.stringify(helpFaqCategories));
    expectNoFalseClaim("plans.ts", JSON.stringify(plans));
    expect(JSON.stringify([helpFaqCategories, plans])).not.toMatch(psychologistFraming);
  });

  // No string a visitor, invitee or creator reads with the activation flag off
  // may mention an activation fee: the public namespaces, the legal pages, sign
  // up, onboarding, invitations, the studio (teach.*), and the English sources
  // the assistant quotes. activationCheckout.* and the other dormant fee strings
  // live in namespaces this guard does not read, and only render while
  // platform_settings.require_activation_fee is on.
  const scanned = ["nav", "footer", "home", "siteMetadata", "publicCourses", "publicPages", "legalPages", "promiseChangelog", "platformInvites", "auth", "onboarding", "teach"] as const;
  // Dormant keys inside scanned namespaces, each unreachable with the flag off:
  const dormant = new Set([
    // Ops-only invite manager and role manager (admin, AAL2): the waiver switch
    // for the dormant fee. The invitee's screen no longer shows any of them.
    // waiveTitle/requireTitle: titles of the dialog that asks before the waiver.
    ...["waive", "require", "waived", "notWaived", "waiveConfirm", "requireConfirm", "waiveTitle", "requireTitle", "waiverSaved", "requireSaved", "waiverError"].map((key) => `platformInvites.${key}`),
    // The 402 claim_custom_domain raises only while the gate holds a creator back.
    "teach.customDomains.errors.activation",
  ]);
  const strings = (node: unknown, path: string): Array<[string, string]> => typeof node === "string"
    ? [[path, node]]
    : Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => strings(value, `${path}.${key}`));

  it.each(dictionaries)("no %s string shown with the flag off mentions an activation fee or activating a storefront", (_locale, dict) => {
    const offenders = scanned
      .flatMap((namespace) => strings(dict[namespace], namespace))
      .filter(([path, value]) => !dormant.has(path) && activationFee.test(value))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
    expect(JSON.stringify([helpFaqCategories, plans])).not.toMatch(activationFee);
  });

  // The exclusions stay honest: each dormant key still names the fee in at least
  // one language, so a key that stops needing the exemption leaves the list.
  it("every dormant exclusion still names the fee", () => {
    for (const path of dormant) {
      const values = dictionaries.map(([, dict]) => path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], dict));
      expect(values.some((value) => typeof value === "string" && activationFee.test(value)), path).toBe(true);
    }
  });
});

// Production order: free signup, drafting and Stripe; professional verification
// where required; launch checks; publish. Verification is not universal.
describe("creator path order and conditions", () => {
  const whereRequired = /where required|cuando se requiere/i;
  const at = (dict: object, path: string) => path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], dict);

  // Every key here is rendered: the home strips, /teach, /for-creators, /help,
  // the footer, /trust, the instructor directory, onboarding, the
  // create-course start and the course builder.
  it.each(dictionaries)("the %s lines that describe verification say it applies where required", (_locale, dict) => {
    for (const path of [
      "home.hero.trust1Desc",
      "home.how.step3Desc",
      "home.marketplace.sub",
      "footer.tagline",
      "teach.page.description",
      "publicPages.creators.professional_verification_up_front_then_automated",
      "publicPages.creators.creators_can_draft_after_verification",
      "publicPages.helpFaq.course-creation.items.4.a",
      "publicPages.trust.skillsetmind_verifies_professional_eligibility_before_publication",
      "publicPages.directory.course_pages_still_show_verified_instructor",
      "onboarding.pathTeachDesc",
      "courseCreation.privateDraft",
      "creatorPanel.products.description",
      "creatorEditor.builder.publish.help",
    ]) {
      expect(at(dict, path), path).toMatch(whereRequired);
    }
    expect(at(dict, "creatorEditor.builder.publish.help")).not.toMatch(/approved creator|creador aprobado/i);
  });

  // Decision of 2026-10-06: every teacher with a complete signup has a public
  // profile and only the badge says who was verified. No public sentence calls
  // the instructors verified, reviewed or evaluated as a group — singular or
  // plural, in both orders, in EN and ES. Left out are the badge name in quotes
  // and the sentence with the "where required" qualifier.
  describe("no group verification claim", () => {
    const enNoun = String.raw`(?:instructor|teacher|creator|professional|educator|expert)s?`;
    const enAdj = String.raw`(?:verified|vetted|reviewed)`;
    const esNoun = String.raw`(?:instructor(?:a|es|as)?|profesor(?:a|es|as)?|creador(?:a|es|as)?|educador(?:a|es|as)?|profesional(?:es)?|expert[oa]s?|docentes?)`;
    const esAdj = String.raw`(?:verificad|evaluad|revisad)[oa]s?`;
    const groupClaim = new RegExp([
      // "verified experts", "reviewed creator profiles" (not "reviewed professional evidence")
      String.raw`\b${enAdj}\s+${enNoun}\b(?![-\s]+(?:evidence|badge|license|credentials?)\b)`,
      // "instructors are vetted", "every teacher is verified"
      String.raw`\b${enNoun}\s+(?:(?:are|is|were|was|get|gets|been|being|all)\s+)*${enAdj}\b`,
      String.raw`\b${esAdj}\s+${esNoun}\b`,
      // "expertos evaluados", "creadores son revisados" (not "evidencia profesional revisada")
      String.raw`(?<!(?:evidencia|licencia)\s)\b${esNoun}\s+(?:(?:son|es|fueron|fue|están|está)\s+)?${esAdj}\b`,
    ].join("|"), "i");
    const badgeName = /["“«]\s*(?:verified professional|profesional verificad[oa])\s*["”»]/gi;
    const qualified = /where required|cuando se requiere/i;
    const claimsGroup = (text: string) => text.replace(badgeName, "").split(/(?<=[.!?;])\s+/)
      .some((sentence) => !qualified.test(sentence) && groupClaim.test(sentence));
    const strings = (node: unknown, path: string): Array<[string, string]> => typeof node === "string"
      ? [[path, node]]
      : node && typeof node === "object"
        ? Object.entries(node).flatMap(([key, value]) => strings(value, `${path}.${key}`))
        : [];

    it.each([
      "Courses by verified experts, ready to learn.",
      "Learn from reviewed experts.",
      "Every instructor is vetted by our team.",
      "Built around reviewed creator profiles.",
      "Our teachers are verified before they publish.",
      "Learn from a verified professional.",
      "Aprende de expertos evaluados.",
      "Cursos de instructores verificados.",
      "Los creadores son revisados por SkillsetMind.",
      "Clases de profesionales verificados.",
    ])("catches %s", (text) => {
      expect(claimsGroup(text)).toBe(true);
    });

    it.each([
      "Experts verified where required, no platform hold on your money, verifiable certificates.",
      "Where required, professionals are verified before they can publish.",
      "Expertos verificados cuando se requiere, sin retención de la plataforma sobre tu dinero.",
      "Every course is built by an independent professional, verified by SkillsetMind where required.",
      'Otherwise it is optional: a "Verified professional" badge means our team checked a license, or reviewed professional evidence, on the date shown.',
      "En los demás casos es opcional: el sello «Profesional verificado» indica que nuestro equipo comprobó una licencia, o revisó evidencia profesional.",
      'Meet the independent creators teaching on SkillsetMind. The "Verified professional" badge marks the ones our team has reviewed.',
      "Add the verified-professional badge to your profile.",
    ])("lets through %s", (text) => {
      expect(claimsGroup(text)).toBe(false);
    });

    it.each(dictionaries)("the %s public copy never calls instructors verified or reviewed as a group", (_locale, dict) => {
      const offenders = (["home", "footer", "publicPages", "publicCourses", "siteMetadata"] as const)
        .flatMap((namespace) => strings(dict[namespace], namespace))
        .filter(([, value]) => claimsGroup(value))
        .map(([path]) => path);
      expect(offenders).toEqual([]);
    });

    // The directory does not promise a checked identity: "real" is gone from the sentences.
    it.each(dictionaries)("the %s /instructors copy makes no identity claim", (_locale, dict) => {
      const { instructors, directory } = dict.publicPages;
      for (const text of [
        instructors.meet_independent_creators_whose_public_profiles,
        directory.skillsetmind_only_lists_real_published_profiles,
        directory.this_instructor_has_published_their_profile,
      ]) {
        expect(text).not.toMatch(/\breal(?:es)?\b|published their profile|ha publicado su perfil/i);
      }
    });
  });

  // The home lists the three plans with their monthly and yearly price, the
  // trial, and Pro at 0% with the Stripe caveat.
  it.each(["en", "es"] as const)("the %s home shows the three plans with prices", async (locale) => {
    state.locale = locale;
    const dict = locale === "en" ? en : es;
    const text = render(await ForCreatorsBand()).container.textContent ?? "";
    for (const price of ["$9", "$90", "$19", "$190", "$89", "$890"]) expect(text).toContain(price);
    expect(text).toContain(dict.home.creators.planFeeZero);
    expect(text).toContain(dict.home.creators.plansNote);
    expect(dict.home.creators.plansNote).toMatch(/Stripe/);
    expect(text).not.toMatch(/no monthly fee|sin mensualidad/i);
  });

  // The owner's rule (2026-12-29): the pages that present the platform do not
  // say the trial asks for a card; the places where a person picks a plan, signs
  // up or looks for help always do, because those are the terms of the renewal.
  // Nothing may say the opposite: the trial does ask for a card.
  describe("the card notice lives where people subscribe, not where we advertise", () => {
    const cardNotice = /card (is )?required|con tarjeta|(requiere|se pide) tarjeta/i;

    it.each(dictionaries)("the %s advertising copy leaves it out", (_locale, dict) => {
      const { creators, pricing } = dict.publicPages;
      expect(JSON.stringify([dict.home, dict.siteMetadata, creators])).not.toMatch(cardNotice);
      // What Google shows for /pricing; the page itself keeps the notice.
      expect(pricing.plans_with_a_free_trial).not.toMatch(cardNotice);
    });

    it.each(dictionaries)("the %s plans, sign-up and help copy keeps it", (_locale, dict) => {
      for (const text of [
        dict.publicPages.pricing.every_plan_can_sell_paid_plans,
        dict.publicPages.fees.plan_based_every_plan_includes_the,
        dict.publicPages.helpFaq.plans.items[0].a,
        dict.auth.signup.introEducator,
        dict.planTrial.disclosurePublic,
        dict.planTrial.publicNote,
      ]) {
        expect(text).toMatch(cardNotice);
      }
    });

    it.each(dictionaries)("the %s dictionary never claims the opposite", (_locale, dict) => {
      expect(JSON.stringify(dict)).not.toMatch(/no (credit )?card (is )?(required|needed)|without a (credit )?card|sin (necesidad de )?tarjeta/i);
    });
  });

  it("the help FAQ answer shared with the assistant says verification applies where required", () => {
    const answer = helpFaqCategories.flatMap((category) => category.items).find((item) => item.id === "course-publishing")?.a;
    expect(answer).toMatch(whereRequired);
    expect(answer).not.toMatch(/Approved creators/);
  });

  it.each(dictionaries)("the %s /teach description opens drafting and asks for nothing to pay", (_locale, dict) => {
    expect(dict.teach.page.description).toMatch(/^(Drafting is open from the start\.|La preparación de cursos está abierta desde el principio\.)/);
    expect(dict.teach.page.description).not.toMatch(/pay|pagar|activation|activación/i);
    expect(dict.teach.page.description).not.toMatch(/while SkillsetMind verifies|mientras SkillsetMind verifica/i);
  });

  it.each([
    ["en", en],
    ["es", es],
  ] as const)("%s home step 1 and /for-creators describe the path with no fee", async (locale, dict) => {
    state.locale = locale;
    expect(render(await HowItWorksStrip()).container.textContent).toContain(dict.home.how.step1Desc);
    cleanup();
    const creators = render(await CreatorsPage()).container.textContent;
    expect(creators).toContain(dict.publicPages.creators.draft_then_publish);
    expect(creators).toContain(dict.publicPages.creators.creators_can_draft_after_verification);
    expect(dict.publicPages.creators.creators_can_draft_after_verification).toMatch(
      /^(Drafting courses in the studio is open\. Publishing needs|La preparación de cursos en el estudio está abierta\. Para publicar necesitas)/,
    );
  });
});
