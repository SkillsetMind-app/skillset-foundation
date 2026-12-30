"use client";

import {
  Award,
  BadgeCheck,
  Bookmark,
  ChevronDown,
  Eye,
  FileText,
  GraduationCap,
  Heart,
  LayoutDashboard,
  LogOut,
  Presentation,
  Settings,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { useTranslation } from "@/components/i18n/i18n-provider";
import { UserAvatar } from "@/components/shared/user-avatar";
import { planById, type PlanId } from "@/data/plans";
import { primaryRoleKey, type SkillsetUser } from "@/domain/auth";
import { getPrimaryWorkspaceHref } from "@/lib/auth/routing";
import { hasPermission } from "@/lib/permissions";
import { subscribeToUserProfile } from "@/lib/data/user-profiles";
import { useHasRealCourses } from "@/components/site/real-courses";

type AccountMenuProps = {
  user: SkillsetUser;
  onSignOut: () => Promise<void>;
  /** Room with the teacher's brand: no doors into SkillsetMind
   *  ("Become a teacher", "Go to dashboard"). */
  branded?: boolean;
  /** Inside the platform the top bar already has the switch-sides button:
   *  the same destination here was the same action twice, side by side. The public
   *  site passes nothing and keeps the switch in the menu. */
  topBarSwitchHref?: string;
};

function useDismissableLayer(
  ref: RefObject<HTMLElement | null>,
  triggerRef: RefObject<HTMLButtonElement | null>,
  isOpen: boolean,
  onDismiss: () => void,
) {
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handleMouseDown(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        onDismiss();
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onDismiss();
        if (ref.current?.contains(event.target as Node)) {
          event.preventDefault();
          event.stopPropagation();
          triggerRef.current?.focus({ preventScroll: true });
        }
      }
    }

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen, onDismiss, ref, triggerRef]);
}

export function AccountMenu({ onSignOut, user, branded = false, topBarSwitchHref }: AccountMenuProps) {
  const { t } = useTranslation();
  const storeOpen = useHasRealCourses();
  const [isOpen, setIsOpen] = useState(false);
  const [currentPlanId, setCurrentPlanId] = useState<PlanId>("free");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname() ?? "";
  const moneyHref = user.roles.includes("teacher")
    ? "/account/payments"
    : "/account/billing";
  // Plans are what a creator pays to sell; same gate as /teach.
  const canTeach = hasPermission({ roles: user.roles }, "teacherStudio.access");
  // One name for the teacher's money page, the same as the bar's.
  const moneyLabel = user.roles.includes("teacher")
    ? t("platform.nav.earnings")
    : canTeach
      ? t("account.billing")
      : t("platform.nav.myPurchases");
  const currentPlanName = currentPlanId === "free" ? t("accountPlans.withoutSubscription") : planById(currentPlanId).name;
  const accountRoleLabel = t(primaryRoleKey(user.roles));
  const memberFallback = t("account.memberFallback");
  // One account, several workspaces. Everyone signed in has the classroom; a
  // teacher also has the studio; an admin also has operations. The menu lists
  // every workspace this account can actually enter and hides the one it is
  // already in, so it reads as a toggle rather than a pile of links.
  //
  // This is NOT the admin preview in /ops. That one only narrows what the
  // interface offers, to answer "what does a learner see". This switches
  // between workspaces the account genuinely holds, so the person can do the
  // work, not just look at it.
  //
  // Staff used to be excluded outright, which is why the founder — admin and
  // teacher on the same account — never saw a way to reach his own studio.
  const workspaces = [
    { href: "/learn", label: t("account.studentView"), icon: GraduationCap },
    ...(user.roles.includes("teacher")
      ? [{ href: "/teach", label: t("account.teacherView"), icon: Presentation }]
      : []),
    ...(hasPermission({ roles: user.roles }, "platform.accessAdmin")
      ? [{ href: "/ops", label: t("account.opsView"), icon: ShieldCheck }]
      : []),
  ];
  const otherWorkspaces = workspaces.filter(
    (workspace) =>
      workspace.href !== topBarSwitchHref &&
      pathname !== workspace.href && !pathname.startsWith(`${workspace.href}/`),
  );
  // The admin looked for "view as" here, next to the space switch; it lives in the
  // access queue of /ops. A shortcut, not a reimplementation (Ops reanalysis 5).
  const canViewAs = hasPermission({ roles: user.roles }, "platform.accessAdmin");

  // Someone with no studio yet gets the application instead, in the SAME tab:
  // a new tab reads as "the site vanished" to people new to the web.
  const becomeTeacher = user.roles.includes("teacher") || branded
    ? null
    : {
        href: "/onboarding?path=teacher",
        label: t("account.becomeTeacher"),
        icon: Presentation,
      };

  useDismissableLayer(wrapperRef, triggerRef, isOpen, () => setIsOpen(false));

  useLayoutEffect(() => {
    if (!isOpen) return;
    const wrapper = wrapperRef.current;
    const panel = panelRef.current;
    if (!wrapper || !panel) return;

    // Same viewport clamp as ExportTableButton, but keep the panel beside
    // its trigger in the DOM so links retain their native Tab order.
    function position() {
      const viewport = window.visualViewport;
      const width = viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth);
      const height = viewport?.height ?? window.innerHeight;
      const leftEdge = (viewport?.offsetLeft ?? 0) + 8;
      const topEdge = (viewport?.offsetTop ?? 0) + 8;
      const rightEdge = leftEdge + width - 16;
      const bottomEdge = topEdge + height - 16;
      const anchor = wrapper!.getBoundingClientRect();
      const top = Math.max(topEdge, Math.min(anchor.bottom + 8, bottomEdge - 44));
      panel!.style.maxWidth = `${Math.max(1, width - 16)}px`;
      panel!.style.maxHeight = `${Math.max(1, bottomEdge - top)}px`;
      panel!.style.overflowY = "auto";
      const bounds = panel!.getBoundingClientRect();
      const left = Math.max(leftEdge, Math.min(anchor.right - bounds.width, rightEdge - bounds.width));
      panel!.style.right = "auto";
      panel!.style.left = `${left - anchor.left}px`;
      panel!.style.top = `${top - anchor.top}px`;
    }
    position();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
    observer?.observe(wrapper);
    observer?.observe(panel);
    const viewport = window.visualViewport;
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    viewport?.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      viewport?.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
    };
  }, [isOpen]);

  useEffect(() => {
    return subscribeToUserProfile(
      user.uid,
      (profile) => {
        setCurrentPlanId(profile?.currentPlanId ?? "free");
      },
      () => {
        setCurrentPlanId("free");
      },
    );
  }, [user.uid]);

  return (
    <div ref={wrapperRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        aria-controls="account-menu-panel"
        aria-label={t("account.openMenu")}
        className="account-menu-trigger"
        onClick={() => setIsOpen((current) => !current)}
      >
        <UserAvatar
          name={user.displayName || user.email}
          photoURL={user.photoURL}
          size="sm"
        />
        <span className="account-menu-trigger__who">
          <span className="account-menu-trigger__name">
            {user.displayName || user.email || memberFallback}
          </span>
          <span className="account-menu-trigger__role">
            {accountRoleLabel}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          size={12}
          strokeWidth={1.8}
          className={isOpen ? "rotate-180 transition-transform duration-200" : "transition-transform duration-200"}
        />
      </button>

      {isOpen ? (
        <div ref={panelRef} id="account-menu-panel" className="account-menu-panel">
          <div className="account-menu-head">
            <UserAvatar
              name={user.displayName || user.email}
              photoURL={user.photoURL}
              size="md"
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-[var(--color-ink)]">
                {user.displayName || memberFallback}
              </p>
              <p className="mt-0.5 truncate text-xs text-[var(--color-ink-soft)]">
                {user.email}
              </p>
              <p className="account-menu-context-chip">{accountRoleLabel}</p>
            </div>
          </div>

          {branded ? null : (
            <div className="py-1">
              <MenuLink
                href={getPrimaryWorkspaceHref(user)}
                icon={LayoutDashboard}
                label={t("nav.goToDashboard")}
                onNavigate={() => setIsOpen(false)}
              />
            </div>
          )}

          {otherWorkspaces.length > 0 || becomeTeacher || canViewAs ? (
            <>
              {branded ? null : <div className="account-menu-separator" />}
              <div className="py-1">
                <p className="account-menu-section-label">
                  {t("account.switchView")}
                </p>
                {otherWorkspaces.map((workspace) => (
                  <MenuLink
                    key={workspace.href}
                    href={workspace.href}
                    icon={workspace.icon}
                    label={workspace.label}
                    onNavigate={() => setIsOpen(false)}
                  />
                ))}
                {canViewAs ? (
                  <MenuLink
                    href="/ops?tab=access"
                    icon={Eye}
                    label={t("account.viewAs")}
                    onNavigate={() => setIsOpen(false)}
                  />
                ) : null}
                {becomeTeacher ? (
                  <MenuLink
                    href={becomeTeacher.href}
                    icon={becomeTeacher.icon}
                    label={becomeTeacher.label}
                    onNavigate={() => setIsOpen(false)}
                  />
                ) : null}
              </div>
            </>
          ) : null}

          <div className="account-menu-separator" />

          <div className="py-1">
            <p className="account-menu-section-label">
              {t("account.sectionAccount")}
            </p>
            {canTeach ? (
              <MenuLink
                href="/account/plans"
                icon={Award}
                label={
                  user.roles.includes("teacher")
                    ? t("account.creatorPlan")
                    : t("account.subscription")
                }
                chip={currentPlanName}
                onNavigate={() => setIsOpen(false)}
              />
            ) : null}
            <MenuLink
              href="/account"
              icon={Settings}
              label={t("account.settings")}
              onNavigate={() => setIsOpen(false)}
            />
            <MenuLink
              href={moneyHref}
              icon={FileText}
              label={moneyLabel}
              onNavigate={() => setIsOpen(false)}
            />
            {/* The teacher's tools that are not day-to-day work leave the
                sidebar and live here. */}
            {user.roles.includes("teacher") ? (
              <MenuLink
                href="/teach/verification"
                icon={BadgeCheck}
                label={t("platform.nav.verification")}
                onNavigate={() => setIsOpen(false)}
              />
            ) : null}
            <MenuLink
              href="/learn/credentials"
              icon={Bookmark}
              label={t("account.myCredentials")}
              onNavigate={() => setIsOpen(false)}
            />
            {/* Courses are saved from the store: closed, there is nothing to save. */}
            {storeOpen && !user.roles.includes("teacher") ? (
              <MenuLink
                href="/learn/wishlist"
                icon={Heart}
                label={t("account.wishlist")}
                onNavigate={() => setIsOpen(false)}
              />
            ) : null}
          </div>

          {/* Help does not live here: one per screen, in the sidebar (or at the
              top of the classroom, which has no bar). */}
          <div className="account-menu-separator" />
          <button
            type="button"
            onClick={() => {
              setIsOpen(false);
              void onSignOut();
            }}
            className="account-menu-item account-menu-item--danger"
          >
            <span className="account-menu-icon account-menu-icon--danger">
              <LogOut aria-hidden="true" size={14} strokeWidth={1.8} />
            </span>
            {t("account.signOut")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function MenuLink({
  chip,
  href,
  icon: Icon,
  label,
  onNavigate,
}: {
  chip?: string;
  href: string;
  icon: LucideIcon;
  label: string;
  onNavigate: () => void;
}) {
  return (
    <Link href={href} className="account-menu-item" onClick={onNavigate}>
      <span className="account-menu-icon">
        <Icon aria-hidden="true" size={14} strokeWidth={1.9} />
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {chip ? <span className="account-menu-chip">{chip}</span> : null}
    </Link>
  );
}
