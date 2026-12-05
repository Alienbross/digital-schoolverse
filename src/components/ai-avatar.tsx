"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { fetchSchoolBySlug } from "@/lib/slug";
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
 *  the AI assistant appears in a school's portal.
 *
 *  The slug lookup runs first: the public school_by_slug RPC is
 *  SECURITY DEFINER and needs no profile school_id, so the avatar
 *  loads for every role. The direct schools read (RLS: id =
 *  my_school_id()) silently returns nothing when the signed-in
 *  profile has no school_id set, which left teachers seeing the
 *  generic robot instead of their school's avatar - that read is
 *  now only the fallback for pages with no slug. */
export function AiAvatar({
  schoolId,
  schoolSlug,
  size = 40,
  className = "",
}: {
  schoolId: string | null | undefined;
  schoolSlug?: string | null;
  size?: number;
  className?: string;
}) {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const loadAvatar = async () => {
      try {
        if (schoolSlug) {
          const school = await fetchSchoolBySlug(schoolSlug);
          if (live) setValue(school?.ai_avatar ?? null);
          return;
        }
        if (!schoolId) return;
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
  }, [schoolId, schoolSlug]);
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
