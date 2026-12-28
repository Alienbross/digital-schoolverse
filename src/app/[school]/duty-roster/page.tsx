"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import DutyRosterContent from "@/components/workspace/duty-roster";

export default function DutyRoster() {
  const params = useParams<{ school: string }>();
  return (
    <SchoolWorkspace slug={params.school}>
      <DutyRosterContent />
    </SchoolWorkspace>
  );
}
