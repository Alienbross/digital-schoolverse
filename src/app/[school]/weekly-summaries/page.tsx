"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import { useAuth } from "@/lib/auth";
import WeeklySummaries from "@/components/workspace/weekly-summaries";

/** /<school-slug>/weekly-summaries - guarded to that school. */
export default function WeeklySummariesSchool() {
  const params = useParams<{ school: string }>();
  const { pathSchool, schoolId } = useAuth();
  return (
    <SchoolWorkspace slug={params.school}>
      <WeeklySummaries key={pathSchool?.id ?? schoolId ?? ""} />
    </SchoolWorkspace>
  );
}
