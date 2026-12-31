import { Check, Play } from "lucide-react";
import Image from "next/image";

// The product, drawn in HTML with a sample course nobody sells. The controls carry
// the labels of the product itself (same dictionary keys), so the drawing cannot promise a
// button that does not exist. Each drawing is one image for a screen reader:
// role="img" with a description, and nothing inside it takes focus.
type T = (key: string) => string;

export const PHOTOS = "/brand/home";
const WEEKS = [1, 2, 3, 4] as const;

const weekLabel = (t: T, week: number) => t("home.sample.week").replace("{number}", () => String(week));
const weekTitle = (t: T, week: number) => `${weekLabel(t, week)}: ${t(`home.sample.week${week}`)}`;

/** Same small file everywhere (covers, list and the school's windows): it downloads once. */
function WeekPhoto({ week }: { week: number }) {
  return <Image src={`${PHOTOS}/week-${week}.webp`} alt="" width={520} height={780} unoptimized />;
}

function CoursePhoto({ sizes }: { sizes: string }) {
  return <Image src={`${PHOTOS}/course-cover.webp`} alt="" width={1500} height={1000} sizes={sizes} />;
}

/** The four vertical covers. In the builder each one drops into place as the page scrolls. */
export function WeekCovers({ t, building = false }: { t: T; building?: boolean }) {
  return (
    <ul className="sh-covers">
      {WEEKS.map((week) => (
        <li key={week} className={building ? "sh-bit sh-bit--drop" : undefined} data-at={building ? (0.3 + week * 0.1).toFixed(1) : undefined}>
          <WeekPhoto week={week} />
          <small>{weekLabel(t, week)}</small>
          <b>{t(`home.sample.week${week}`)}</b>
          {building ? <i>{t("home.sample.edit")}</i> : null}
        </li>
      ))}
    </ul>
  );
}

export function VideoControls() {
  return (
    <>
      <span className="sh-play">
        <Play aria-hidden="true" fill="currentColor" strokeWidth={0} />
      </span>
      <span className="sh-track">
        <i />
      </span>
    </>
  );
}

/** The screen at the top of the page: a lesson, as a learner sees it. */
export function LessonScreen({ t }: { t: T }) {
  const progress = [<Check key="done" aria-hidden="true" strokeWidth={2.4} />, "1/2", "0/2", "0/2"];
  return (
    <div className="sh-ui sh-room" role="img" aria-label={t("home.views.lessonAlt")}>
      <div className="sh-video">
        <Image src={`${PHOTOS}/lesson-still.webp`} alt="" width={1200} height={800} sizes="(min-width: 1000px) 420px, 100vw" loading="eager" />
        <VideoControls />
        <p>
          <small>{t("home.sample.lessonLabel")}</small>
          <b>{t("home.sample.lesson2")}</b>
        </p>
      </div>
      <ul className="sh-weeks">
        {WEEKS.map((week) => (
          <li key={week} className={week === 1 ? "is-done" : week === 2 ? "is-now" : undefined}>
            <WeekPhoto week={week} />
            <span>
              <small>{weekLabel(t, week)}</small>
              <b>{t(`home.sample.week${week}`)}</b>
            </span>
            <em>{progress[week - 1]}</em>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Teacher's side. The pieces marked sh-bit fill in with the scroll (home-scenes.tsx). */
export function BuilderScreen({ t }: { t: T }) {
  const edit = t("creatorEditor.builder.curriculum.editContent");
  return (
    <div className="sh-ui sh-ui--build" role="img" aria-label={t("home.views.buildAlt")}>
      <div className="sh-ui__top">
        <b>{t("creatorEditor.builder.shell.title")}</b>
        <span className="sh-ui__steps">
          <i>{t("creatorEditor.builder.steps.details.tab")}</i>
          <i>{t("creatorEditor.builder.steps.pricing.tab")}</i>
          <i className="is-now">{t("creatorEditor.builder.steps.content.tab")}</i>
          <i>{t("creatorEditor.builder.steps.review.tab")}</i>
        </span>
        <span className="sh-ui__button sh-publish">
          <span>{t("creatorEditor.builder.publish.submit")}</span>
          <span>{t("home.sample.published")}</span>
        </span>
      </div>
      <div className="sh-ui__hero">
        <span className="sh-ui__empty">{t("creatorEditor.members.uploadCover")}</span>
        <span className="sh-ui__photo sh-bit sh-bit--arch" data-at="0.2">
          <CoursePhoto sizes="(min-width: 1000px) 1160px, 100vw" />
        </span>
        <div className="sh-form">
          <small>{t("home.sample.courseTitle")}</small>
          <span className="sh-form__field sh-form__field--title">
            <span className="sh-typed">{t("home.sample.course")}</span>
          </span>
          <small>{t("home.sample.description")}</small>
          <span className="sh-form__field">
            <span className="sh-bit" data-at="0.32">{t("home.sample.subtitle")}</span>
          </span>
        </div>
        <span className="sh-ui__tag sh-bit" data-at="0.28">{t("creatorEditor.members.replaceCover")}</span>
      </div>
      <div className="sh-ui__shelf">
        <WeekCovers t={t} building />
        <ul className="sh-lessons">
          <li className="sh-lessons__head">
            <b>{weekTitle(t, 2)}</b>
            <span>{t("home.sample.lessonCount")}</span>
          </li>
          <li className="sh-bit sh-bit--side" data-at="0.8">
            <span>01</span>
            <b>{t("home.sample.lesson1")}</b>
            <i>{edit}</i>
          </li>
          <li className="sh-bit sh-bit--side" data-at="0.88">
            <span>02</span>
            <b>{t("home.sample.lesson2")}</b>
            <i>{edit}</i>
          </li>
          <li className="sh-lessons__add">+ {t("creatorEditor.builder.curriculum.addLesson")}</li>
        </ul>
      </div>
    </div>
  );
}

/** Learner's side: same measures as the builder, so the gold edge turns one into the other. */
export function LearnerScreen({ t }: { t: T }) {
  return (
    <div className="sh-ui sh-ui--see" role="img" aria-label={t("home.views.seeAlt")}>
      <div className="sh-ui__top">
        <b>{t("home.sample.school")}</b>
        <span className="sh-ui__steps">
          <i className="is-now">{t("creatorEditor.preview.tabs.lesson")}</i>
          <i>{t("creatorEditor.preview.tabs.materials")}</i>
          <i>{t("creatorEditor.preview.tabs.lives")}</i>
          <i>{t("creatorEditor.preview.tabs.community")}</i>
        </span>
      </div>
      <div className="sh-ui__hero">
        <span className="sh-ui__photo">
          <CoursePhoto sizes="(min-width: 1000px) 1160px, 100vw" />
        </span>
        <div className="sh-ui__copy">
          <b>{t("home.sample.course")}</b>
          <p>{t("home.sample.subtitle")}</p>
          <small>
            {t("learn.membersHero.progress")
              .replace("{completed}", () => "3")
              .replace("{total}", () => "8")
              .replace("{percent}", () => "38")}
          </small>
          <span className="sh-ui__progress">
            <i />
          </span>
          <span className="sh-ui__button">
            <Play aria-hidden="true" fill="currentColor" strokeWidth={0} />
            {t("learn.membersHero.continue").replace("{title}", () => t("home.sample.lesson2"))}
          </span>
        </div>
      </div>
      <div className="sh-ui__shelf">
        <WeekCovers t={t} />
        <ul className="sh-lessons">
          <li className="sh-lessons__head">
            <b>{weekTitle(t, 2)}</b>
            <span>1/2</span>
          </li>
          <li className="is-done">
            <span>
              <Check aria-hidden="true" strokeWidth={2.4} />
            </span>
            <b>{t("home.sample.lesson1")}</b>
          </li>
          <li className="is-now">
            <span>
              <Play aria-hidden="true" fill="currentColor" strokeWidth={0} />
            </span>
            <b>{t("home.sample.lesson2")}</b>
            <i>{t("learn.classroom.curriculum.playingNow")}</i>
          </li>
          <li className="sh-lessons__head">
            <b>{weekTitle(t, 3)}</b>
            <span>0/2</span>
          </li>
        </ul>
      </div>
    </div>
  );
}

/** The sales page of the sample course. */
export function SalesScreen({ t }: { t: T }) {
  return (
    <div className="sh-sale">
      <div className="sh-sale__url">
        skillsetmind.com/<b>@your-school</b>
      </div>
      <CoursePhoto sizes="(min-width: 1000px) 340px, 70vw" />
      <b className="sh-sale__title">{t("home.sample.course")}</b>
      <p className="is-on">
        <i />
        {t("home.sample.onePayment")}
        <em translate="no">$129</em>
      </p>
      <p>
        <i />
        {t("home.sample.threePayments")}
        <em translate="no">$43</em>
      </p>
      <span className="sh-ui__button">{t("home.sample.buy")}</span>
    </div>
  );
}
