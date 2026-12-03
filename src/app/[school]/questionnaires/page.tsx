"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import { useAuth } from "@/lib/auth";
import Questionnaires from "@/components/workspace/questionnaires";

/** /<school-slug>/questionnaires - guarded to that school. */
export default function QuestionnairesPage() {
  const params = useParams<{ school: string }>();
  const { pathSchool, schoolId } = useAuth();
  return (
    <SchoolWorkspace slug={params.school}>
      <Questionnaires schoolId={pathSchool?.id ?? schoolId ?? ""} mode="admin" />
    </SchoolWorkspace>
  );
}
