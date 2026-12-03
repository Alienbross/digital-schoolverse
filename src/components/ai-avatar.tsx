"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { AI_AVATARS, aiAvatarSrc, type AiAvatarId } from "@/lib/ai-avatar";

/** The AI assistant's small avatar image, by stored value. Falls
 *  back to the default (robot) for unknown or missing values. */
export function AiAvatarImage({
  value,
  size = 40,
  className = "",
}: {
  value?: string | null;
  size?: number;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={aiAvatarSrc(value)}
      alt="AI assistant"
      width={size}
      height={size}
      className={`shrink-0 rounded-full ${className}`}
    />
  );
}

/** A school's AI avatar, loaded from its school row. Used wherever
 *  the AI assistant appears in a school's portal. */
export function AiAvatar({
  schoolId,
  size = 40,
  className = "",
}: {
  schoolId: string | null | undefined;
  size?: number;
  className?: string;
}) {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    if (!schoolId) return;
    let live = true;
    const loadAvatar = async () => {
      try {
        const { data } = await supabase
          .from("schools")
          .select("ai_avatar")
          .eq("id", schoolId)
          .single();
        if (live) setValue((data as { ai_avatar?: string | null } | null)?.ai_avatar ?? null);
      } catch {
        /* offline or not yet migrated - the default shows instead */
      }
    };
    void loadAvatar();
    return () => {
      live = false;
    };
  }, [schoolId]);
  return <AiAvatarImage value={value} size={size} className={className} />;
}

/** Three typing dots, shown next to the avatar while the AI is
 *  answering. Pure CSS animation (see globals.css). */
export function AiTypingDots() {
  return (
    <span className="dsv-typing" aria-label="AI is answering">
      <span />
      <span />
      <span />
    </span>
  );
}

/** The six-option picker, Mother Board only. The school admin never
 *  sees this - it is only rendered on Mother Board pages. */
export function AiAvatarPicker({
  value,
  onChange,
}: {
  value: string | null | undefined;
  onChange: (id: AiAvatarId) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="AI avatar">
      {AI_AVATARS.map((a) => {
        const selected = (value ?? "robot") === a.id;
        return (
          <button
            key={a.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(a.id)}
            className={`flex w-[64px] flex-col items-center gap-1 rounded-xl px-1 py-2 ${selected ? "bg-royal/10 ring-2 ring-royal" : "ring-1 ring-line"}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={a.src} alt={a.label} width={40} height={40} className="rounded-full" />
            <span className={`text-xs ${selected ? "font-bold text-royal" : "text-slate-500"}`}>{a.label}</span>
          </button>
        );
      })}
    </div>
  );
}
