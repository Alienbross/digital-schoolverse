"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import { useAuth } from "@/lib/auth";
import RecordsCentre from "@/components/workspace/records";

/** /<school-slug>/records - guarded to that school. */
export default function Records() {
  const params = useParams<{ school: string }>();
  const { pathSchool, schoolId } = useAuth();
  return (
    <SchoolWorkspace slug={params.school}>
      <RecordsCentre key={pathSchool?.id ?? schoolId ?? ""} />
    </SchoolWorkspace>
  );
}
