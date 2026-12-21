/** Route loading state: the same owl and ring as the splash
 *  screen, smaller, shown while a page segment loads instead of
 *  a blank screen. Pure CSS (globals.css) and one 4.7 KB image,
 *  so it appears instantly and costs nothing. Server-safe: no
 *  hooks, used by the loading.tsx files. */
export default function PortalLoader() {
  return (
    <div className="dsv-loader" role="status" aria-label="Loading">
      <div className="dsv-loader-logo">
        <span className="dsv-loader-ring" aria-hidden="true" />
        {/* Plain img on purpose: instant paint, no optimiser. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/ai-avatar/ai-owl-splash.webp"
          alt=""
          width={72}
          height={72}
        />
      </div>
      <p className="text-sm font-medium text-slate-500">Loading…</p>
    </div>
  );
}
