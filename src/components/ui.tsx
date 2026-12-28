"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { isSupabaseConfigured } from "@/lib/supabase";

export function ConfigBanner() {
  if (isSupabaseConfigured) return null;
  return (
    <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <strong>Supabase not connected yet.</strong> Copy{" "}
      <code>.env.example</code> to <code>.env.local</code> and fill in{" "}
      <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
      <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> from your Supabase project,
      then run the SQL in <code>supabase/migrations/</code>. Until then this
      page shows an empty register - nothing is saved.
    </div>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-white p-4 shadow-sm transition-transform duration-200 hover:-translate-y-0.5 hover:shadow-md">
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  sub,
}: {
  title: string;
  sub?: string;
}) {
  return (
    <div className="mb-4">
      <h1 className="text-2xl font-bold text-ink">{title}</h1>
      {sub ? <p className="mt-1 text-sm text-slate-500">{sub}</p> : null}
    </div>
  );
}

export const inputCls =
  "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink outline-none focus:border-royal focus:ring-2 focus:ring-royal/20";

export const btnCls =
  "rounded-lg bg-royal px-4 py-2 text-sm font-semibold text-white hover:bg-royal-dark disabled:opacity-50";

export const labelCls = "mb-1 block text-xs font-semibold text-slate-600";

/* Shared success / error message classes (QA item 5). Colours come
 * from the --dsv-success / --dsv-error tokens in globals.css, which
 * keep text at 4.5:1 contrast or better in light and dark. Use these
 * for inline messages; use Toast when the message must be seen
 * without scrolling. */
export const msgSuccessCls =
  "dsv-msg-success rounded-lg border px-3 py-2 text-sm font-medium";
export const msgErrorCls =
  "dsv-msg-error rounded-lg border px-3 py-2 text-sm font-medium";
export const textSuccessCls = "dsv-text-success";
export const textErrorCls = "dsv-text-error";

/** Fixed toast, visible without scrolling wherever the user is on
 *  the page. Success (the default kind) dismisses itself after
 *  about 4.5 seconds; errors stay until the user closes them or a
 *  new message replaces them. z-index sits below the emergency
 *  alarm overlay (z-9999) and above everything else. */
export function Toast({
  message,
  kind = "success",
  onDismiss,
}: {
  message: string | null;
  kind?: "success" | "error";
  onDismiss?: () => void;
}) {
  // Remember a message the user closed (or that timed out) so the
  // toast hides even when the parent passes no onDismiss. Cleared
  // when the parent clears the message, so the same text can show
  // again later.
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Latest onDismiss without resetting the timer when a parent
  // passes a fresh inline callback on every render.
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!message) {
      setDismissed(null);
      return;
    }
    if (kind !== "success") return;
    const timer = setTimeout(() => {
      setDismissed(message);
      onDismissRef.current?.();
    }, 4500);
    return () => clearTimeout(timer);
  }, [message, kind]);

  if (!message || dismissed === message) return null;

  const isError = kind === "error";
  return (
    <div
      key={`${kind}:${message}`}
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
      className={`dsv-toast ${isError ? "dsv-toast-error" : "dsv-toast-success"} fixed bottom-4 left-4 right-4 z-[9000] flex items-start gap-2 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg sm:left-auto sm:right-4 sm:max-w-sm`}
    >
      <span aria-hidden="true" className="mt-0.5 shrink-0 font-bold">
        {isError ? "!" : "✓"}
      </span>
      <span className="flex-1">{message}</span>
      <button
        type="button"
        aria-label="Dismiss message"
        className="-mr-1 shrink-0 rounded px-1 font-bold leading-none"
        onClick={() => {
          setDismissed(message);
          onDismiss?.();
        }}
      >
        ×
      </button>
    </div>
  );
}

const SEARCH_SELECT_CAP = 50;

/** Searchable dropdown for long lists (pupils, classes, subjects).
 *  Type to filter, arrow keys + Enter to pick, Escape or a click
 *  outside to close. At most 50 options render at once, with a
 *  "keep typing" hint when more match, so very long lists stay
 *  fast. `required` is exposed to assistive tech as aria-required;
 *  the parent still validates the chosen value on submit. */
export function SearchSelect({
  label,
  value,
  onChange,
  options,
  placeholder,
  required,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  required?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const inputId = `dsv-search-${uid}`;
  const listId = `dsv-search-list-${uid}`;

  const selected = options.find((o) => o.value === value) ?? null;

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, query]);
  const shown = matches.slice(0, SEARCH_SELECT_CAP);

  // Close on a click anywhere outside the control.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Keep the highlighted option in view while arrowing.
  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector(`[data-idx="${highlight}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [highlight, open]);

  const openList = () => {
    setOpen(true);
    const idx = options.findIndex((o) => o.value === value);
    setHighlight(idx >= 0 && idx < SEARCH_SELECT_CAP ? idx : 0);
  };

  const closeList = () => {
    setOpen(false);
    setQuery("");
  };

  const pick = (v: string) => {
    onChange(v);
    closeList();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        openList();
        return;
      }
      if (shown.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setHighlight((h) => (h + step + shown.length) % shown.length);
    } else if (e.key === "Enter") {
      if (open && shown[highlight]) {
        e.preventDefault();
        pick(shown[highlight].value);
      }
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        closeList();
      }
    } else if (e.key === "Tab") {
      closeList();
    }
  };

  return (
    <div ref={wrapRef} className="relative">
      {label ? (
        <label className={labelCls} htmlFor={inputId}>
          {label}
          {required ? <span aria-hidden="true"> *</span> : null}
        </label>
      ) : null}
      <div className="relative">
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={
            open && shown[highlight]
              ? `${listId}-opt-${highlight}`
              : undefined
          }
          aria-autocomplete="list"
          aria-required={required || undefined}
          autoComplete="off"
          className={`${inputCls} pr-14`}
          value={open ? query : (selected?.label ?? "")}
          placeholder={
            open && selected
              ? selected.label
              : (placeholder ?? "Type to search")
          }
          onFocus={openList}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setHighlight(0);
          }}
          onKeyDown={onKeyDown}
        />
        {value ? (
          <button
            type="button"
            aria-label="Clear selection"
            className="absolute right-7 top-1/2 -translate-y-1/2 rounded px-1 text-slate-500 hover:text-ink"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange("");
              setQuery("");
            }}
          >
            ×
          </button>
        ) : null}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400"
        >
          ▾
        </span>
      </div>
      {open && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label ?? placeholder ?? "Options"}
          className="absolute left-0 right-0 top-full z-40 mt-1 max-h-60 overflow-auto rounded-lg border border-line bg-white py-1 shadow-lg"
        >
          {shown.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-opt-${i}`}
              data-idx={i}
              role="option"
              aria-selected={o.value === value}
              className={`cursor-pointer px-3 py-2 text-sm ${
                i === highlight ? "dsv-option-highlighted" : ""
              }`}
              onMouseEnter={() => setHighlight(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o.value);
              }}
            >
              {o.value === value ? "✓ " : ""}
              {o.label}
            </li>
          ))}
          {shown.length === 0 && (
            <li className="px-3 py-2 text-sm text-slate-500">
              No matches - try a different spelling.
            </li>
          )}
          {matches.length > shown.length && (
            <li className="px-3 py-2 text-xs text-slate-500">
              Showing the first {shown.length} of {matches.length} - keep
              typing to narrow the list.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
