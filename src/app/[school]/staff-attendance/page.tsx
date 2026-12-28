"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import StaffAttendanceContent from "@/components/workspace/staff-attendance";

export default function StaffAttendance() {
  const params = useParams<{ school: string }>();
  return (
    <SchoolWorkspace slug={params.school}>
      <StaffAttendanceContent />
    </SchoolWorkspace>
  );
}
