"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import BusPage from "@/app/bus/page";

/** /<school-slug>/bus - guarded to that school. */
export default function BusSchool() {
  const params = useParams<{ school: string }>();
  return (
    <SchoolWorkspace slug={params.school}>
      <BusPage />
    </SchoolWorkspace>
  );
}
