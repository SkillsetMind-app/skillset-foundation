"use client";

import Link from "next/link";
import { createContext, useContext, type ReactNode } from "react";

// Is the store open? The server decides (isMarketplaceOpen, read once in the root
// layout); every client door to the store — menus, search, learner screens, hero,
// certificate verification — only reads from here, fetching nothing in the browser. Without a provider the value is
// "no", the same answer as a failed read: the store stays hidden.
const RealCoursesContext = createContext(false);

export function RealCoursesProvider({ value, children }: { value: boolean; children: ReactNode }) {
  return <RealCoursesContext value={value}>{children}</RealCoursesContext>;
}

export function useHasRealCourses() {
  return useContext(RealCoursesContext);
}

/** A door to the store. Nothing while the store is closed. */
export function MarketplaceLink({ className, children }: { className?: string; children: ReactNode }) {
  return useHasRealCourses() ? <Link href="/courses" className={className}>{children}</Link> : null;
}
