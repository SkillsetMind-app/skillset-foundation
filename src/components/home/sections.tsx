import Image, { getImageProps } from "next/image";
import Link from "next/link";

import { BuilderScreen, LearnerScreen, LessonScreen, PHOTOS, SalesScreen, VideoControls, WeekCovers } from "@/components/home/course-screens";
import { HomeDoors } from "@/components/home/home-doors";
import { KeepCalculator } from "@/components/home/keep-calculator";
import { Amounts } from "@/components/shared/amounts";
import { HeroCtas } from "@/components/site/hero-ctas";
import { formatPlanCommission, PER_SALE_FIXED_FEE_USD, publicPlans, RECOMMENDED_PLAN_ID } from "@/data/plans";
import { formatUsdWhole } from "@/data/platform";
import { getServerTranslation } from "@/lib/i18n/server";
import { supportedStripeCurrencies } from "@/lib/payments/currencies";

// The home (2026-12-31): a course seen from both sides of the desk, four doors for what
// can be sold, a school whose windows fill with people, and the money going straight
// to the teacher. Server components with translated text; what moves lives in
// home-scenes.tsx and home.css. The people were made by AI and do not exist.

const SIGNUP_HREF = "/auth?mode=signup&path=teacher";
export const MASTERCLASS_URL = "https://lp.skillsetmind.com/masterclass";
/** The live class ends at 9 PM ET on January 14, 2027; the bar leaves by itself. */
const MASTERCLASS_ENDS_AT = Date.parse("2027-01-15T02:00:00Z");

export function isMasterclassAhead(now: number = Date.now()): boolean {
  return now < MASTERCLASS_ENDS_AT;
}

// A transparent pixel: below 1000px the hero has no portrait, so the phone downloads none.
const NO_PHOTO = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

export async function HomeNews() {
  const { t } = await getServerTranslation();
  return (
    <p className="sh-news">
      <a href={MASTERCLASS_URL} target="_blank" rel="noopener noreferrer">
        <b>{t("home.news.title")}</b> <span>{t("home.news.body")}</span> <u>{t("home.news.cta")}</u>
      </a>
    </p>
  );
}

export async function HomeHero() {
  const { t } = await getServerTranslation();
  const photo = getImageProps({ src: `${PHOTOS}/hero-teacher.webp`, alt: "", width: 1536, height: 1024, sizes: "100vw", quality: 90 }).props;
  return (
    <section className="sh-hero">
      <picture>
        <source media="(min-width: 1000px)" srcSet={photo.srcSet} sizes="100vw" />
        {/* Art direction: next/image has no <source>. */}
        <img className="sh-hero__photo" src={NO_PHOTO} alt="" width={1536} height={1024} fetchPriority="high" />
      </picture>
      <div className="sh-wrap sh-hero__copy">
        {/* The brand phrase comes first (the owner's phrase, mandatory). */}
        <h1>{t("home.hero.brand")}</h1>
        <p>{t("home.hero.support")}</p>
        <HeroCtas />
        <small>{t("home.hero.alsoFor")}</small>
      </div>
      <figure className="sh-hero__window">
        <figcaption>
          <i aria-hidden="true" />
          {t("home.sample.school")}
        </figcaption>
        <LessonScreen t={t} />
      </figure>
    </section>
  );
}

export async function HomeViews() {
  const { t } = await getServerTranslation();
  return (
    <section className="sh-views" aria-labelledby="home-views-title">
      <div className="sh-pin">
        <div className="sh-wrap">
          <h2 id="home-views-title">{t("home.views.title")}</h2>
          <div className="sh-compare">
            <p>
              <b>{t("home.views.buildTitle")}</b> {t("home.views.buildBody")}
            </p>
            <p>
              <b>{t("home.views.seeTitle")}</b> {t("home.views.seeBody")}
            </p>
            <div className="sh-glass">
              <BuilderScreen t={t} />
              <LearnerScreen t={t} />
              <span className="sh-edge" aria-hidden="true" />
              <input type="range" min={0} max={100} defaultValue={50} aria-label={t("home.views.slider")} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export async function HomeDoorsSection() {
  const { t } = await getServerTranslation();
  const doors = (["courses", "events", "communities", "ebooks"] as const).map((door) => ({
    src: `${PHOTOS}/door-${door}.webp`,
    name: t(`home.doors.${door}`),
    body: t(`home.doors.${door}Body`),
  }));
  return (
    <section className="sh-doors" aria-labelledby="home-doors-title">
      <div className="sh-wrap">
        <h2 id="home-doors-title">{t("home.doors.title")}</h2>
        <HomeDoors doors={doors} />
      </div>
    </section>
  );
}

// Where each window stands in the drawing, and how far its photo slides so the crop
// keeps one whole face.
const WINDOWS = [
  { x: 60, week: 1, shift: 16 },
  { x: 148, week: 2, shift: 16 },
  { x: 336, week: 3, shift: 16 },
  { x: 424, week: 4, shift: 0 },
] as const;
const arch = (x: number) => `M${x} 408V288a38 38 0 0 1 76 0V408Z`;
const LINES = [
  "M10 480H550",
  "M42 456V206H518V456",
  "M34 206H526V166H34Z",
  "M34 166L280 70L526 166",
  "M70 166L280 86L490 166",
  "M222 480V468H338V480M230 468V456H330V468M42 456H230M330 456H518",
  "M280 70V18",
  "M52 418H232M328 418H508",
  "M265 132a15 15 0 1 0 30 0a15 15 0 1 0 -30 0",
  "M280 122V132L287 137",
];

export async function HomeSchool() {
  const { t } = await getServerTranslation();
  return (
    <section className="sh-school" id="school" aria-labelledby="home-school-title">
      <div className="sh-pin">
        <div className="sh-wrap sh-school__grid">
          <div className="sh-school__copy">
            <h2 id="home-school-title">{t("home.school.title")}</h2>
            <p>{t("home.school.lead")}</p>
            <ol className="sh-lights">
              {[1, 2, 3, 4].map((point) => (
                <li key={point} className="is-lit">
                  {t(`home.school.point${point}`)}
                </li>
              ))}
            </ol>
            <Link className="sh-button sh-button--gold" href={SIGNUP_HREF}>
              {t("home.hero.ctaTeach")}
            </Link>
          </div>
          <svg className="sh-facade" viewBox="0 10 560 480" role="img" aria-label={t("home.school.drawingAlt")}>
            <defs>
              <linearGradient id="sh-lamp" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#f7dfa9" />
                <stop offset="1" stopColor="#c99a46" />
              </linearGradient>
              <radialGradient id="sh-halo">
                <stop offset="0" stopColor="#e9bf6c" stopOpacity=".55" />
                <stop offset="1" stopColor="#e9bf6c" stopOpacity="0" />
              </radialGradient>
              {WINDOWS.map(({ x }) => (
                <clipPath key={x} id={`sh-window-${x}`}>
                  <path d={arch(x)} />
                </clipPath>
              ))}
            </defs>
            {WINDOWS.map(({ x }) => (
              <ellipse key={x} className="sh-halo is-lit" cx={x + 38} cy="330" rx="98" ry="140" fill="url(#sh-halo)" />
            ))}
            <g className="sh-lines">
              {LINES.map((d) => (
                <path key={d} pathLength="1" d={d} />
              ))}
            </g>
            <g className="sh-inside">
              <path className="sh-flag" d="M280 20C296 12 306 28 324 20V42C306 50 296 34 280 42Z" />
              {WINDOWS.map(({ x, week, shift }) => (
                <g key={x} className="sh-window is-lit">
                  <image
                    href={`${PHOTOS}/week-${week}.webp`}
                    x={x - shift}
                    y="246"
                    width="110"
                    height="165"
                    preserveAspectRatio="xMidYMin slice"
                    clipPath={`url(#sh-window-${x})`}
                  />
                  <path d={arch(x)} />
                </g>
              ))}
              <path className="sh-hall" d="M242 456V308a38 38 0 0 1 76 0V456Z" />
              <path className="sh-leaf" d="M242 456V308a38 38 0 0 1 38-38V456Z" />
              <path className="sh-leaf sh-leaf--right" d="M318 456V308a38 38 0 0 0-38-38V456Z" />
              <text x="280" y="194" textAnchor="middle">
                {t("home.sample.school").toUpperCase()}
              </text>
            </g>
          </svg>
        </div>
      </div>
    </section>
  );
}

export async function HomeBlocks() {
  const { t } = await getServerTranslation();
  const currencies = String(supportedStripeCurrencies.length);
  const blocks = [
    {
      key: "method",
      points: ["method1", "method2", "method3"],
      scene: (
        <div className="sh-scene sh-scene--fan" role="img" aria-label={t("home.blocks.methodAlt")}>
          <WeekCovers t={t} />
        </div>
      ),
    },
    {
      key: "lesson",
      points: ["lesson1", "lesson2", "lesson3"],
      scene: (
        <div className="sh-scene sh-scene--film" role="img" aria-label={t("home.blocks.lessonAlt")}>
          <Image src={`${PHOTOS}/lesson-still.webp`} alt="" width={1200} height={800} sizes="(min-width: 1000px) 640px, 100vw" />
          <VideoControls />
          <span className="sh-chip sh-chip--free">
            <i />
            {t("creatorEditor.builder.curriculum.previewChip")}
          </span>
          <span className="sh-chip sh-chip--file">
            <b>PDF</b>
            <span>
              {t("home.sample.worksheet")}
              <small>{t("home.sample.worksheetName")}</small>
            </span>
          </span>
        </div>
      ),
    },
    {
      key: "price",
      points: ["price1", "price2", "price3"],
      scene: (
        <div className="sh-scene sh-scene--shop" role="img" aria-label={t("home.blocks.priceAlt")}>
          <SalesScreen t={t} />
        </div>
      ),
    },
    {
      key: "certificate",
      points: ["certificate1", "certificate2"],
      scene: (
        <div className="sh-scene sh-scene--paper">
          <div className="sh-cert">
            <div>
              <em>
                <Image src="/brand/logo-mark-navy.svg" alt="" width={34} height={34} unoptimized />
                SkillsetMind
              </em>
              <strong>{t("home.sample.certificate")}</strong>
              <span>{t("home.sample.awardedTo")}</span>
              <b>{t("home.sample.learner")}</b>
              <span>{t("home.sample.completed").replace("{course}", () => t("home.sample.course"))}</span>
              <span>{t("home.sample.signature")}</span>
              <small>{t("home.sample.verify")}</small>
            </div>
          </div>
        </div>
      ),
    },
  ];
  return (
    <section className="sh-blocks" aria-label={t("home.blocks.label")}>
      <div className="sh-wrap">
        {blocks.map((block) => (
          <article key={block.key} className="sh-block">
            <div>
              <h3>{t(`home.blocks.${block.key}Title`)}</h3>
              <p>{t(`home.blocks.${block.key}Body`)}</p>
              <ul>
                {block.points.map((point) => (
                  <li key={point}>{t(`home.blocks.${point}`).replace("{count}", () => currencies)}</li>
                ))}
              </ul>
            </div>
            {block.scene}
          </article>
        ))}
      </div>
    </section>
  );
}

// The sample sale of $100 paid with a US card: Stripe's 2.9% + $0.30.
const SAMPLE_SALE = 100;
const STRIPE_PROCESSING = 3.2;

export async function HomeMoney() {
  const { t } = await getServerTranslation();
  const plans = publicPlans.map((plan) => {
    const fee = plan.commissionPercent ? (SAMPLE_SALE * plan.commissionPercent) / 100 + PER_SALE_FIXED_FEE_USD : 0;
    return { id: plan.id, name: plan.name, fee, net: SAMPLE_SALE - fee - STRIPE_PROCESSING };
  });
  return (
    <section className="sh-money" id="money" aria-labelledby="home-money-title">
      <div className="sh-wrap">
        <div className="sh-money__head">
          <h2 id="home-money-title">{t("home.money.title")}</h2>
          <p>{t("home.money.body")}</p>
        </div>
        <ol className="sh-path">
          {[1, 2, 3].map((step) => (
            <li key={step} className="is-hit">
              <b>{t(`home.money.step${step}`)}</b>
              <span>{t(`home.money.step${step}Body`)}</span>
            </li>
          ))}
        </ol>
        <KeepCalculator
          plans={plans}
          initialId={RECOMMENDED_PLAN_ID}
          processing={STRIPE_PROCESSING}
          labels={{
            plan: t("home.money.plan"),
            keep: t("home.money.keep"),
            you: t("home.money.you"),
            commission: t("home.money.commission"),
            processing: t("home.money.processing"),
            note: t("home.money.note"),
          }}
        />
      </div>
    </section>
  );
}

/** The six commitments of /promise, in its order. */
export async function HomePromise() {
  const { t } = await getServerTranslation();
  return (
    <section className="sh-promise" id="promise" aria-labelledby="home-promise-title">
      <div className="sh-wrap">
        <div>
          <h2 id="home-promise-title">{t("home.promise.title")}</h2>
          <p>{t("home.promise.sub")}</p>
          <Link className="sh-button sh-button--line" href="/promise">
            {t("home.promise.readFull")}
          </Link>
        </div>
        <ul>
          {[1, 2, 3, 4, 5, 6].map((clause) => (
            <li key={clause}>{t(`home.promise.clause${clause}`)}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** The plans with their monthly and yearly price (owner's decision, 2026-11-13). */
export async function HomePlans() {
  const { t } = await getServerTranslation();
  return (
    <section className="sh-plans" id="plans" aria-labelledby="home-plans-title">
      <div className="sh-wrap">
        <h2 id="home-plans-title">{t("home.plans.title")}</h2>
        <ul>
          {publicPlans.map((plan) => {
            const recommended = plan.id === RECOMMENDED_PLAN_ID;
            return (
              <li key={plan.id} className={recommended ? "is-best" : undefined}>
                <h3>
                  {plan.name}
                  {recommended ? <i>{t("home.plans.recommended")}</i> : null}
                </h3>
                <p className="sh-plans__price">
                  <span translate="no">{formatUsdWhole(plan.monthlyUsd)}</span> <small>{t("home.plans.month")}</small>
                </p>
                <p>
                  <Amounts>{t("home.plans.year").replace("{yearly}", () => formatUsdWhole(plan.yearlyUsd))}</Amounts>
                </p>
                <p>
                  <b>
                    <Amounts>
                      {plan.commissionPercent === 0
                        ? t("home.plans.feeZero")
                        : t("home.plans.fee").replace("{fee}", () => formatPlanCommission(plan))}
                    </Amounts>
                  </b>
                </p>
                <p>{t(`publicPages.plans.${plan.id}.audience`)}</p>
                <Link
                  className={`sh-button ${recommended ? "sh-button--navy" : "sh-button--outline"}`}
                  href="/pricing"
                  aria-label={`${t("home.hero.ctaTeach")}: ${plan.name}`}
                >
                  {t("home.hero.ctaTeach")}
                </Link>
              </li>
            );
          })}
        </ul>
        <p className="sh-plans__note">
          {t("home.plans.note")} <Link href="/pricing">{t("home.plans.compare")}</Link>
        </p>
      </div>
    </section>
  );
}

export async function HomeFinal() {
  const { t } = await getServerTranslation();
  return (
    <section className="sh-final" aria-labelledby="home-final-title">
      <div className="sh-pin">
        <Image src={`${PHOTOS}/doors-open.webp`} alt={t("home.final.photoAlt")} width={1536} height={1024} sizes="100vw" quality={90} />
        <div className="sh-wrap">
          <h2 id="home-final-title">{t("home.final.title")}</h2>
          <Link className="sh-button sh-button--gold" href={SIGNUP_HREF}>
            {t("home.hero.ctaTeach")}
          </Link>
        </div>
      </div>
    </section>
  );
}
