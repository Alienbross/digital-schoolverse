"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { firstSegment, fetchSchoolBySlug } from "@/lib/slug";
import {
  DEFAULT_PRIMARY_COLOR,
  darkenHex,
  effectivePrimaryColor,
} from "@/lib/branding";

/** Animated splash screen shown when the portal first opens -
 *  on the installed phone app and on the web (2026-12-19).
 *
 *  How it stays fast (standing rule: animation never slows
 *  loading):
 *    - It is server-rendered in the root layout, so it paints with
 *      the first HTML, straight after the phone's own install
 *      splash (school logo on the manifest background colour -
 *      the gradient here starts from that same colour).
 *    - Pure CSS animation (globals.css), one 4.7 KB owl image.
 *      A school's own logo and name swap in from a tiny
 *      localStorage cache, or from the public branding RPC if it
 *      answers quickly; a slow answer never delays anything.
 *    - Once per session: SplashScript hides it before paint when
 *      it has already shown, and it never reappears on navigation
 *      inside the app.
 *    - Gone inside a second: fade starts at 780ms, unmounted at
 *      980ms. Content loads underneath the whole time.
 *    - prefers-reduced-motion: static logo, gone at 350ms.
 */

const SESSION_KEY = "dsv-splash-shown";
const OWL = "/ai-avatar/ai-owl-splash.webp";

type SplashBrand = { name: string; logo: string | null; color: string };

const PLATFORM_BRAND: SplashBrand = {
  name: "Digital SchoolVerse",
  logo: null,
  color: DEFAULT_PRIMARY_COLOR,
};

function cacheKey(slug: string): string {
  return `dsv-splash-brand:${slug || "platform"}`;
}

function readCache(slug: string): SplashBrand | null {
  try {
    const raw = localStorage.getItem(cacheKey(slug));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SplashBrand;
    return parsed && typeof parsed.name === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function writeCache(slug: string, brand: SplashBrand): void {
  try {
    localStorage.setItem(cacheKey(slug), JSON.stringify(brand));
  } catch {
    /* ignore */
  }
}

/** Runs before first paint: if the splash already showed this
 *  session, hide it in CSS so there is not even a flash. */
export function SplashScript() {
  return (
    <script
      dangerouslySetInnerHTML={{
        __html: `(function(){try{if(sessionStorage.getItem('${SESSION_KEY}')){document.documentElement.classList.add('dsv-splash-done');}}catch(e){}})();`,
      }}
    />
  );
}

export default function SplashScreen() {
  const pathname = usePathname();
  const slug = firstSegment(pathname);
  const [brand, setBrand] = useState<SplashBrand>(PLATFORM_BRAND);
  const [leaving, setLeaving] = useState(false);
  const [gone, setGone] = useState(false);
  const startedAt = useRef(0);

  useEffect(() => {
    startedAt.current = Date.now();
    let alreadyShown = false;
    try {
      alreadyShown = Boolean(sessionStorage.getItem(SESSION_KEY));
      sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      /* storage blocked - show once, still fine */
    }
    if (alreadyShown) {
      setGone(true);
      return;
    }

    if (slug) {
      const cached = readCache(slug);
      if (cached) setBrand(cached);
      void fetchSchoolBySlug(slug).then((school) => {
        if (!school) return;
        const next: SplashBrand = {
          name: school.name,
          logo: school.logo_url,
          color: effectivePrimaryColor(school),
        };
        writeCache(slug, next);
        // Only swap what is on screen if it arrived early enough
        // to look deliberate; late answers just warm the cache.
        if (Date.now() - startedAt.current < 400) setBrand(next);
      });
    }

    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const leaveTimer = window.setTimeout(
      () => setLeaving(true),
      reduced ? 350 : 780,
    );
    const goneTimer = window.setTimeout(
      () => setGone(true),
      reduced ? 400 : 980,
    );
    return () => {
      window.clearTimeout(leaveTimer);
      window.clearTimeout(goneTimer);
    };
    // Runs once on first load; slug is read from that first path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (gone) return null;

  const deep = brand.color === DEFAULT_PRIMARY_COLOR
    ? "#0B2A6B"
    : darkenHex(brand.color, 0.55);

  return (
    <div
      aria-hidden="true"
      className={`dsv-splash${leaving ? " dsv-splash-leaving" : ""}`}
      style={{
        background: `linear-gradient(160deg, ${brand.color} 0%, ${deep} 100%)`,
      }}
    >
      <div className="dsv-splash-logo">
        <svg className="dsv-splash-ring" viewBox="0 0 136 136">
          <circle cx="68" cy="68" r="65" />
        </svg>
        {/* Plain img on purpose: the splash must paint instantly,
            with no image optimiser round-trip. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={brand.logo ?? OWL} alt="" width={116} height={116} />
      </div>
      <p className="dsv-splash-name">{brand.name}</p>
      <p className="dsv-splash-sub">One portal for your whole school</p>
    </div>
  );
}
