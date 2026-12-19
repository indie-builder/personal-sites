"use client";

import { useLayoutEffect, useRef, useState } from "react";

/** 按折行边界二分查找（O(lines · log N)），替代逐字符 Range.getBoundingClientRect()。 */
export function splitWrappedTextLines(
  text: string,
  charTop: (index: number) => number,
): string[] {
  const len = text.length;
  if (len === 0) return [];
  const next: string[] = [];
  const endTop = len > 1 ? charTop(len - 1) : 0;
  let start = 0;
  let lineTop = charTop(0);

  while (start < len) {
    if (start === len - 1 || Math.abs(endTop - lineTop) <= 2) {
      next.push(text.slice(start));
      break;
    }
    let lo = start;
    let hi = len - 1;
    let hiTop = endTop;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      const midTop = charTop(mid);
      if (Math.abs(midTop - lineTop) <= 2) {
        lo = mid;
      } else {
        hi = mid;
        hiTop = midTop;
      }
    }
    next.push(text.slice(start, hi));
    start = hi;
    lineTop = hiTop;
  }
  return next;
}

/** Keep the browser's real word wrapping, but give each landing line its own surface. */
export function ProfileTextLines({ text }: { text: string }) {
  const measure = useRef<HTMLSpanElement>(null);
  const [lines, setLines] = useState<string[]>([text]);

  useLayoutEffect(() => {
    const element = measure.current;
    if (!element) return;
    let lastWidth = -1;
    let lastHeight = -1;
    const update = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width === lastWidth && height === lastHeight) return;
      lastWidth = width;
      lastHeight = height;

      const node = element.firstChild;
      if (!node) return;
      const range = document.createRange();
      if (!range.getBoundingClientRect) return;
      const next = splitWrappedTextLines(text, (index) => {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        return range.getBoundingClientRect().top;
      });
      setLines((current) => current.join("\n") === next.join("\n") ? current : next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  return (
    <span aria-hidden="true" className="profile-text-lines">
      <span className="profile-text-measure" ref={measure}>{text}</span>
      {lines.map((line, index) => <span className="profile-text-line" data-profile-line key={index}>{line}</span>)}
    </span>
  );
}
