"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { useWorkspaceBase } from "@/lib/slug";
import {
  fetchNotifications,
  markNotificationsRead,
} from "@/lib/registration";
import type { NotificationRow } from "@/lib/types";
import PushToggle from "@/components/push-toggle";

/** Panel position on screen, measured from the bell button. The panel
 *  is rendered in a portal on document.body (fixed position), never
 *  as an absolute child of the sidebar: the sidebar is only 256px
 *  wide and scrolls (overflow-y-auto), so an absolute 320px panel
 *  anchored to the bell was sliced off the left edge of the screen
 *  and clipped by the sidebar. Fixed + clamped keeps it fully inside
 *  the viewport on desktop and on phones, for every role. */
type PanelPos = { top?: number; bottom?: number; left: number; width: number };

const PANEL_WIDTH = 320;
const GAP = 8;
const EDGE = 8;

/** In-app notifications bell (migration 0006, in-app only - no email
 *  yet). Shows the unread count for the signed-in user; opening the
 *  list marks everything read. Shown to every signed-in role: the
 *  admin and teachers get registration and pupil-link notices, while
 *  parents and pupils get sickbay alerts, homework reminders and
 *  school news. */
export default function NotificationsBell() {
  const { user, profile, loading } = useAuth();
  const base = useWorkspaceBase();
  const [notes, setNotes] = useState<NotificationRow[]>([]);
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [pos, setPos] = useState<PanelPos | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const visible = !!user && !!profile;

  const load = async () => {
    if (!profile?.id) return;
    const rows = await fetchNotifications(profile.id);
    setNotes(rows);
    setLoaded(true);
  };

  useEffect(() => {
    if (!visible || loading) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    // Refresh the count every minute while the portal is open.
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, loading, user?.id]);

  // Keep the unread count live when the auth state changes.
  useEffect(() => {
    const { data: listener } = supabase.auth.onAuthStateChange(() => {
      if (visible) load();
    });
    return () => listener.subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // Work out where the panel goes from the bell's place on screen:
  // below the bell when there is room, above it when there is not,
  // always clamped inside the viewport edges.
  const place = useCallback(() => {
    const el = buttonRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(PANEL_WIDTH, vw - EDGE * 2);
    let left = rect.left;
    if (left + width > vw - EDGE) left = vw - EDGE - width;
    if (left < EDGE) left = EDGE;
    const roomBelow = vh - rect.bottom - GAP;
    if (roomBelow >= 240) {
      setPos({ top: rect.bottom + GAP, left, width });
    } else {
      setPos({ bottom: vh - rect.top + GAP, left, width });
    }
  }, []);

  // Keep the panel glued to the bell while it is open (sidebar or
  // page scroll, window resize), and close it on Escape.
  useEffect(() => {
    if (!open) return;
    place();
    const onResize = () => place();
    const onScroll = () => place();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, place]);

  // Tapping anywhere outside the panel or the bell closes the panel.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open ]);

  if (!visible) return null;
  const unread = notes.filter((n) => !n.is_read).length;

  const toggle = async () => {
    const next = !open;
    if (next) place();
    setOpen(next);
    if (next) {
      await load();
      const ids = notes.filter((n) => !n.is_read).map((n) => n.id);
      if (ids.length > 0) {
        await markNotificationsRead(ids);
        setNotes((prev) => prev.map((n) => ({ ...n, is_read: true })));
      }
    }
  };

  const panel = open && pos && (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Notifications"
      style={{
        position: "fixed",
        top: pos.top,
        bottom: pos.bottom,
        left: pos.left,
        width: pos.width,
        maxHeight: "calc(100vh - 1rem)",
      }}
      className="z-50 flex flex-col rounded-2xl border border-line bg-white p-2 shadow-lg"
    >
      <div className="flex items-center justify-between px-2 py-1">
        <p className="text-sm font-semibold text-ink">Notifications</p>
        <button
          type="button"
          className="text-xs font-semibold text-royal"
          onClick={() => setOpen(false)}
        >
          Close
        </button>
      </div>
      {!loaded ? (
        <p className="px-2 py-3 text-sm text-slate-500">Loading…</p>
      ) : notes.length === 0 ? (
        <p className="px-2 py-3 text-sm text-slate-500">
          No notifications yet. You will be notified here about
          school news, homework, sickbay alerts and registrations.
        </p>
      ) : (
        <ul className="max-h-[min(24rem,calc(100vh-9rem))] min-h-0 space-y-1 overflow-y-auto">
          {notes.map((n) => (
            <li
              key={n.id}
              className={`rounded-xl px-3 py-2 text-sm ${
                n.is_read ? "bg-white" : "bg-sky-50"
              }`}
            >
              <p className="break-words font-semibold text-ink">{n.title}</p>
              <p className="break-words text-slate-600">{n.body}</p>
              <p className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-400">
                <span className="min-w-0">
                  {new Date(n.created_at).toLocaleString(undefined, {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
                {n.link && (
                  <Link
                    href={n.link === "/" ? base || "/" : `${base}${n.link}`}
                    className="shrink-0 font-semibold text-royal"
                    onClick={() => setOpen(false)}
                  >
                    View →
                  </Link>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
      <PushToggle />
    </div>
  );

  return (
    <div>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-label={`Notifications${unread > 0 ? `, ${unread} unread` : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-semibold text-ink hover:border-royal"
      >
        🔔 Notifications
        {unread > 0 && (
          <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-royal px-1 text-[11px] font-bold text-white">
            {unread}
          </span>
        )}
      </button>
      {typeof document !== "undefined" && panel
        ? createPortal(panel, document.body)
        : null}
    </div>
  );
}
