"use client";

import { useEffect, useRef, useState } from "react";

/** Dashboard number that counts up from 0 when it loads. Runs once
 *  after paint with requestAnimationFrame, so it never blocks page
 *  loading. Shows the final value at once when the user asks for
 *  reduced motion. */
export function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(0);
  const raf = useRef(0);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(value);
      return;
    }
    const start = performance.now();
    const duration = 400;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      setShown(Math.round(value * (1 - Math.pow(1 - p, 2))));
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [value]);

  return <>{shown}</>;
}
