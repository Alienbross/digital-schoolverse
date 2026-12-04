"use client";

import { useParams } from "next/navigation";
import { SchoolControlContent } from "@/components/mother-board/school-control";

/** /mother-board/schools/<id> - the platform owner's control page
 *  for one school. The body lives in SchoolControlContent so the
 *  manager view can reuse it (owner-only controls hidden there). */
export default function SchoolControl() {
  const params = useParams<{ id: string }>();
  return <SchoolControlContent schoolId={params.id} />;
}
