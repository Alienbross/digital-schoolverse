"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { School } from "@/lib/types";
import { Card } from "@/components/ui";

const PLANS = ["Basic", "Premium", "Diamond"] as const;

export default function MotherBoardPlans() {
  const [schools, setSchools] = useState<School[]>([]);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);

  const load = async () => {
    const { data } = await supabase.from("schools").select("*").order("name");
    setSchools((data as School[]) ?? []);
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  const setPlan = async (s: School, plan: string) => {
    const { error } = await supabase.from("schools").update({ plan }).eq("id", s.id);
    setMsg(error ? `Could not update: ${error.message}` : `${s.name} moved to ${plan}.`);
    load();
  };

  const setFeature = async (
    s: School,
    key: "feature_games" | "feature_ai",
    next: boolean,
  ) => {
    const { error } = await supabase
      .from("schools")
      .update({ [key]: next })
      .eq("id", s.id);
    setMsg(
      error
        ? `Could not update: ${error.message}`
        : `${s.name}: ${key === "feature_games" ? "games" : "AI assistant"} ${next ? "switched on" : "switched off"}.`,
    );
    load();
  };

  const group = (plan: (typeof PLANS)[number], note: string) => {
    const list = schools.filter((s) => s.plan === plan);
    return (
      <Card>
        <h2 className="mb-1 font-semibold">{plan} ({loading ? "…" : list.length})</h2>
        <p className="mb-3 text-xs text-slate-500">{note}</p>
        <ul className="space-y-2 text-sm">
          {list.map((s) => {
            const included = s.plan === "Premium" || s.plan === "Diamond";
            return (
              <li key={s.id} className="rounded-lg bg-mist px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span><strong>{s.name}</strong> · {s.status}</span>
                  <select
                    className="rounded border border-line bg-white px-2 py-1 text-xs"
                    value={s.plan}
                    onChange={(e) => setPlan(s, e.target.value)}
                    aria-label={`Plan for ${s.name}`}
                  >
                    {PLANS.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-4 text-xs">
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={included || s.feature_games === true}
                      disabled={included}
                      onChange={(e) => setFeature(s, "feature_games", e.target.checked)}
                    />
                    Games{included ? " (included)" : ""}
                  </label>
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={included || s.feature_ai === true}
                      disabled={included}
                      onChange={(e) => setFeature(s, "feature_ai", e.target.checked)}
                    />
                    Full AI assistant{included ? " (included)" : ""}
                  </label>
                </div>
              </li>
            );
          })}
          {loading && <li className="text-slate-400">Loading…</li>}
          {!loading && list.length === 0 && <li className="text-slate-400">None.</li>}
        </ul>
      </Card>
    );
  };

  return (
    <div>
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}
      <div className="grid gap-4 md:grid-cols-3">
        {group(
          "Basic",
          "Free. Core portal, ask the AI a question, homework notices, plain-words progress explainer, evening 4-assignment reminder.",
        )}
        {group(
          "Premium",
          "Paid. Full AI assistant, student games, weekly and monthly summaries to parents.",
        )}
        {group(
          "Diamond",
          "Paid. Everything in Premium, plus custom report cards, multi-branch, CBT and auto-marking, online fee payment, advanced analytics.",
        )}
      </div>
      <p className="mt-4 text-xs text-slate-400">
        A school admin cannot change their own plan - they request an upgrade
        and the platform owner moves them here. A school on Basic can still
        switch on games or the full AI assistant singly, here or on their own
        Plan &amp; Roadmap page. Real billing (Paystack) is not connected yet.
      </p>
    </div>
  );
}
