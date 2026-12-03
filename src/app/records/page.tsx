"use client";

import { useAuth } from "@/lib/auth";
import RecordsCentre from "@/components/workspace/records";

/** Records centre. Also renders under /<school-slug>/records. */
export default function Records() {
  const { schoolId } = useAuth();
  return <RecordsCentre key={schoolId ?? ""} />;
}
