"use client";

import { useAuth } from "@/lib/auth";
import Questionnaires from "@/components/workspace/questionnaires";

/** Parent questionnaires and suggestion box. Also renders under /<school-slug>/questionnaires. */
export default function QuestionnairesPage() {
  const { schoolId } = useAuth();
  return <Questionnaires schoolId={schoolId ?? ""} mode="admin" />;
}
