"use client";

import { useParams } from "next/navigation";
import { SchoolWorkspace } from "@/components/school-route";
import { NewsDetail } from "@/components/workspace/news";

/** /<school-slug>/news/[id] - one news item on its own page,
 *  guarded to that school. */
export default function NewsItem() {
  const params = useParams<{ school: string }>();
  return (
    <SchoolWorkspace slug={params.school}>
      <NewsDetail />
    </SchoolWorkspace>
  );
}
