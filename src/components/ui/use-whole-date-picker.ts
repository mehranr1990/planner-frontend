"use client";

import { useEffect, useState } from "react";

/*
 * A date picker is one control with its confirm button at the bottom: in a popover it must be seen whole. When it fits
 * neither under nor over its trigger (a field in the middle of a dialog), the popover slides over the trigger by what
 * is missing instead of scrolling. Returns that many pixels; 0 whenever it fits, and for every other popover. Only a
 * viewport shorter than the picker itself still scrolls.
 */
export function useWholeDatePicker(content: HTMLElement | null): number {
  const [overlap, setOverlap] = useState(0);
  useEffect(() => {
    if (!content) return;
    let frame = 0;
    let last = "";
    let tries = 0;
    // The room is known only once the popover is placed, and it changes with the window and the month shown.
    const watch = () => {
      frame = requestAnimationFrame(watch);
      // Looked for each time: a menu may show the picker only as its second step.
      if (!content.querySelector("[data-date-picker]")) {
        last = "";
        setOverlap(0);
        return;
      }
      const room = parseFloat(getComputedStyle(content).getPropertyValue("--radix-popover-content-available-height"));
      if (!Number.isFinite(room)) return;
      const whole = content.scrollHeight + content.offsetHeight - content.clientHeight;
      const needed = Math.min(whole, window.innerHeight - 32);
      const key = `${room}|${needed}|${window.innerHeight}`;
      if (key === last) {
        tries = 0;
        return;
      }
      last = key;
      const missing = Math.ceil(needed - room);
      // Bounded, so a placement that will not settle never keeps moving.
      if (missing > 0 && tries++ < 5) setOverlap((current) => current + missing);
    };
    frame = requestAnimationFrame(watch);
    return () => {
      cancelAnimationFrame(frame);
      setOverlap(0);
    };
  }, [content]);
  return overlap;
}
