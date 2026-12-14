"use client";

// Mobile swipe navigation (owner request): swipe right/left anywhere on a
// page (outside inputs, modals and horizontal scrollers) to move between
// the main destinations. RTL order: swiping left goes to the next tab.
// Guards: only touch devices, only the tab pages, never while typing or
// when a dialog/modal is open, and long/drag-heavy touches are ignored.

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

/** Tab order as shown in the mobile bottom bar (RTL: first = rightmost). */
export const SWIPE_TABS = ["/", "/day", "/debts", "/goals", "/assistant"] as const;

export type SwipeDirection = "next" | "previous";

/** Pure navigation math (unit-tested): given current path + direction. */
export function swipeTarget(currentPath: string, direction: SwipeDirection): string | null {
  const idx = SWIPE_TABS.indexOf(currentPath as (typeof SWIPE_TABS)[number]);
  if (idx < 0) return null;
  if (direction === "next") {
    return idx < SWIPE_TABS.length - 1 ? SWIPE_TABS[idx + 1] : null;
  }
  return idx > 0 ? SWIPE_TABS[idx - 1] : null;
}

export default function SwipeNav() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    if (SWIPE_TABS.indexOf(pathname as (typeof SWIPE_TABS)[number]) < 0) return;

    let startX: number | null = null;
    let startY: number | null = null;

    const isInteractiveTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return true;
      if (target.closest("input, textarea, select")) return true;
      if (target.closest('[role="dialog"], dialog')) return true;
      // Modals in this app are fixed full-screen overlays — treat a
      // fixed inset-0 ancestor as a modal so swipes never navigate away.
      if (target.closest(".fixed.inset-0")) return true;
      // Horizontal scrollers (quick chips, tables): let them scroll.
      if (target.closest("[data-swipe-nav=\"off\"]")) return true;
      return false;
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      if (isInteractiveTarget(e.target)) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    };

    const onEnd = (e: TouchEvent) => {
      if (startX === null || startY === null) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      startX = null;
      startY = null;
      // Dominant horizontal swipe: at least 72px, mostly horizontal.
      if (Math.abs(dx) < 72 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
      // RTL: swipe left (dx < 0) = next tab, swipe right = previous.
      const direction: SwipeDirection = dx < 0 ? "next" : "previous";
      const target = swipeTarget(pathname, direction);
      if (target) router.push(target);
    };

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchend", onEnd, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchend", onEnd);
    };
  }, [pathname, router]);

  return null;
}
