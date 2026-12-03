"use client";

import { useAuth } from "@/lib/auth";
import WeeklySummaries from "@/components/workspace/weekly-summaries";

/** Weekly summaries for parents. Also renders under /<school-slug>/weekly-summaries. */
export default function WeeklySummariesPage() {
  const { schoolId } = useAuth();
  return <WeeklySummaries key={schoolId ?? ""} />;
}
