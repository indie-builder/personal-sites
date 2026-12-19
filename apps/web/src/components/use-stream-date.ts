"use client";

import { useEffect, useState, type RefObject } from "react";

export function useStickyToolbarOffset(streamRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const mobileNav = document.querySelector<HTMLElement>("[data-mobile-navigation]");
    const desktopNav = stream.closest(".site-section-motion")?.querySelector<HTMLElement>(":scope > nav");
    const media = window.matchMedia("(max-width: 900px)");
    const measure = () => {
      const nav = media.matches ? mobileNav : desktopNav;
      stream.style.setProperty("--stream-toolbar-top", `${nav?.getBoundingClientRect().height ?? 0}px`);
    };
    const observer = new ResizeObserver(measure);
    if (mobileNav) observer.observe(mobileNav);
    if (desktopNav) observer.observe(desktopNav);
    media.addEventListener("change", measure);
    measure();
    return () => {
      observer.disconnect();
      media.removeEventListener("change", measure);
      stream.style.removeProperty("--stream-toolbar-top");
    };
  }, [streamRef]);
}

/** 四个阅读栏目共用：工具栏跟随导航停靠，日期随当前可见分组更新。 */
export function useStreamDate(streamRef: RefObject<HTMLElement | null>, revision: unknown) {
  const [visibleDay, setVisibleDay] = useState<string | null>(null);
  useStickyToolbarOffset(streamRef);

  useEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    let frame = 0;
    let toolbar = stream.querySelector<HTMLElement>(".stream-date-toolbar");
    let sections = Array.from(stream.querySelectorAll<HTMLElement>("[data-stream-date]"));
    let activeIndex = 0;
    let currentDay: string | null | undefined;

    const findActiveIndex = (edge: number): number => {
      const count = sections.length;
      if (count <= 1) return 0;

      // 常规连续滚动时，当前行大概率仍在 activeIndex 或紧邻的前后一项：O(1) 命中。
      if (activeIndex < count) {
        const curTop = sections[activeIndex].getBoundingClientRect().top;
        if (curTop <= edge) {
          if (activeIndex + 1 >= count || sections[activeIndex + 1].getBoundingClientRect().top > edge) {
            return activeIndex;
          }
          if (activeIndex + 2 >= count || sections[activeIndex + 2].getBoundingClientRect().top > edge) {
            return activeIndex + 1;
          }
        } else if (activeIndex > 0 && sections[activeIndex - 1].getBoundingClientRect().top <= edge) {
          return activeIndex - 1;
        }
      }

      // 大跨度跳转（回顶、拖滚动条、快照恢复）退回二分查找：O(log N)。
      if (sections[0].getBoundingClientRect().top > edge) return 0;
      let lo = 0;
      let hi = count - 1;
      let best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (sections[mid].getBoundingClientRect().top <= edge) {
          best = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return best;
    };

    const updateDay = () => {
      frame = 0;
      if (!toolbar || !toolbar.isConnected || (sections.length > 0 && !sections[0].isConnected)) {
        toolbar = stream.querySelector<HTMLElement>(".stream-date-toolbar");
        sections = Array.from(stream.querySelectorAll<HTMLElement>("[data-stream-date]"));
        activeIndex = 0;
      }
      if (!toolbar) return;
      if (sections.length === 0) {
        if (currentDay !== null) {
          currentDay = null;
          setVisibleDay(null);
        }
        return;
      }
      const edge = toolbar.getBoundingClientRect().bottom + 1;
      activeIndex = findActiveIndex(edge);
      const next = sections[activeIndex]?.dataset.streamDate ?? null;
      if (next !== currentDay) {
        currentDay = next;
        setVisibleDay(next);
      }
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(updateDay);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (
        target !== document
        && target !== window
        && target !== stream
        && !(target instanceof Node && target.contains(stream))
      ) {
        return;
      }
      schedule();
    };
    // 捕获桌面内容栏及手机页面的滚动，切换断点后也不遗留旧滚动容器。
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(stream);
    schedule();
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", schedule);
    };
  }, [revision, streamRef]);

  return visibleDay;
}
