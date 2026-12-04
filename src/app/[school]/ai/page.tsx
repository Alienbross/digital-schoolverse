"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import { useAuth } from "@/lib/auth";
import AdminAi from "@/components/workspace/admin-ai";

/** /<school-slug>/ai - the school admin's AI assistant. School admin
 *  and platform owner only; everybody else sees a plain note. */
export default function AdminAiPage() {
  const params = useParams<{ school: string }>();
  const { profile, loading } = useAuth();
  const allowed =
    profile?.role === "school_admin" || profile?.role === "platform_owner";
  if (loading) {
    return (
      <SchoolWorkspace slug={params.school}>
        <main className="mx-auto w-full max-w-5xl px-4 py-12">
          <p className="text-sm text-slate-500">Loading…</p>
        </main>
      </SchoolWorkspace>
    );
  }
  return (
    <SchoolWorkspace slug={params.school}>
      {allowed ? (
        <AdminAi />
      ) : (
        <div>
          <h1 className="text-2xl font-bold text-ink">AI Assistant - school admin only</h1>
          <p className="mt-2 text-sm text-slate-500">
            This AI assistant is for the school admin. Your own AI helper
            lives in your workspace - open it from the sidebar.
          </p>
        </div>
      )}
    </SchoolWorkspace>
  );
}
