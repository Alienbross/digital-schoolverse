"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import TimetableBuilderContent from "@/components/workspace/timetable-builder";

export default function Timetable() {
  const params = useParams<{ school: string }>();
  return (
    <SchoolWorkspace slug={params.school}>
      <TimetableBuilderContent />
    </SchoolWorkspace>
  );
}
