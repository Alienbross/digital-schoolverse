"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import ExtraLessonsPage from "@/app/extra-lessons/page";

/** /<school-slug>/extra-lessons - guarded to that school. */
export default function ExtraLessonsSchool() {
  const params = useParams<{ school: string }>();
  return (
    <SchoolWorkspace slug={params.school}>
      <ExtraLessonsPage />
    </SchoolWorkspace>
  );
}
