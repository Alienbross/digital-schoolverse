"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { btnCls, Card, inputCls, labelCls, PageHeader } from "@/components/ui";
import { EmergencyAlarmSender } from "@/components/emergency-alarm";
import {
  LOGO_ACCEPT_ATTR,
  NEWS_AUDIENCE_LABELS,
  createNews,
  deleteNews,
  fetchAllNews,
  fetchNewsForUser,
  fetchNewsItemForUser,
  fetchNewsReadIds,
  fetchParentChildClassIds,
  markNewsAsRead,
  uploadNewsImage,
  type NewsAudience,
  type SchoolNewsItem,
} from "@/lib/news";

type ClassOption = { id: string; name: string; arm: string | null };

/** Page wrapper: picks admin mode for the school admin and the
 *  platform owner, view mode for everyone else. Used by both the
 *  /news page and the /<school-slug>/news page. */
export function NewsPage() {
  const { schoolId, profile, loading } = useAuth();
  if (loading || !profile) {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-6">
        <p className="text-sm text-slate-500">Loading news…</p>
      </div>
    );
  }
  const mode =
    profile?.role === "school_admin" || profile?.role === "platform_owner"
      ? "admin"
      : "view";
  return <NewsSection schoolId={schoolId ?? ""} mode={mode} />;
}

/** School news - the school news / advert column. Admin mode posts
 *  news and manages what was posted; view mode shows each person
 *  only the news meant for them, newest first. */
export default function NewsSection({
  schoolId,
  mode,
}: {
  schoolId: string;
  mode: "admin" | "view";
}) {
  const { profile, loading: authLoading } = useAuth();
  const pathname = usePathname();
  const [items, setItems] = useState<SchoolNewsItem[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [audience, setAudience] = useState<NewsAudience>("everybody");
  const [pickedClasses, setPickedClasses] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // View mode only: which news items this user has already read
  // (migration 0045), so the page can say how many are still unread.
  const [loaded, setLoaded] = useState(false);
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const [markingRead, setMarkingRead] = useState(false);

  const load = async () => {
    if (!schoolId) return;
    if (mode === "admin") {
      const [news, { data: c }] = await Promise.all([
        fetchAllNews(schoolId),
        supabase
          .from("classes")
          .select("id, name, arm")
          .eq("school_id", schoolId)
          .order("name"),
      ]);
      setItems(news);
      setClasses((c as ClassOption[] | null) ?? []);
      setLoaded(true);
      return;
    }
    // View mode: a parent needs their children's classes to match
    // parents_of_classes news.
    const childIds =
      profile?.role === "parent"
        ? await fetchParentChildClassIds(profile.parent_id)
        : [];
    const items = await fetchNewsForUser(schoolId, profile, childIds);
    setItems(items);
    if (profile?.id) {
      setReadIds(new Set(await fetchNewsReadIds(profile.id, items.map((i) => i.id))));
    }
    setLoaded(true);
  };

  useEffect(() => {
    if (!authLoading && schoolId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId, mode, profile?.role, profile?.parent_id, profile?.id]);

  /** View mode: mark every unread item read. */
  const markAllRead = async () => {
    if (!profile?.id) return;
    const unreadIds = items.filter((i) => !readIds.has(i.id)).map((i) => i.id);
    if (unreadIds.length === 0) return;
    setMarkingRead(true);
    const res = await markNewsAsRead(profile.id, unreadIds);
    setMarkingRead(false);
    if (!res.ok) {
      setMsg(res.error ?? "Could not mark the news as read.");
      return;
    }
    setReadIds(new Set(items.map((i) => i.id)));
  };

  const toggleClass = (id: string) => {
    setPickedClasses((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    );
  };

  const postNews = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) {
      setMsg("Title and body are required.");
      return;
    }
    setSaving(true);
    setMsg("");
    let imageUrl: string | null = null;
    if (file) {
      const up = await uploadNewsImage(schoolId, file);
      if (up.error || !up.url) {
        setMsg(up.error ?? "Could not upload picture.");
        setSaving(false);
        return;
      }
      imageUrl = up.url;
    }
    const res = await createNews({
      schoolId,
      createdBy: profile?.id ?? null,
      title,
      body,
      imageUrl,
      audience,
      classIds: pickedClasses,
    });
    setSaving(false);
    if (!res.ok) {
      setMsg(res.error ?? "Could not post news.");
      return;
    }
    setTitle("");
    setBody("");
    setAudience("everybody");
    setPickedClasses([]);
    setFile(null);
    setMsg(
      res.notifyError
        ? `News posted, but notifications could not be sent: ${res.notifyError}`
        : "News posted.",
    );
    load();
  };

  const removeNews = async (item: SchoolNewsItem) => {
    if (!window.confirm(`Delete this news post: "${item.title}"?`)) return;
    setDeletingId(item.id);
    const res = await deleteNews(item);
    setDeletingId(null);
    if (!res.ok) {
      setMsg(res.error ?? "Could not delete news.");
      return;
    }
    setMsg("News deleted.");
    load();
  };

  const audienceNote = (item: SchoolNewsItem) => {
    if (item.audience_type === "parents_of_classes") {
      const names = (item.class_ids ?? [])
        .map((id) => {
          const c = classes.find((x) => x.id === id);
          return c ? `${c.name}${c.arm ? ` ${c.arm}` : ""}` : null;
        })
        .filter(Boolean);
      return names.length > 0
        ? `Parents of ${names.join(", ")}`
        : "Parents of particular classes";
    }
    return NEWS_AUDIENCE_LABELS[item.audience_type];
  };

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6">
      <PageHeader
        title="School news"
        sub="News and adverts from your school - posted by the school admin."
      />
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}
      {mode === "admin" && schoolId && <EmergencyAlarmSender schoolId={schoolId} />}

      {mode === "view" && items.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3">
          {items.some((i) => !readIds.has(i.id)) ? (
            <p className="text-sm font-semibold text-royal">
              You have {items.filter((i) => !readIds.has(i.id)).length} news item
              {items.filter((i) => !readIds.has(i.id)).length === 1 ? "" : "s"} to read.
            </p>
          ) : (
            <p className="text-sm font-semibold text-royal">
              You are all caught up - no unread news.
            </p>
          )}
          {items.some((i) => !readIds.has(i.id)) && (
            <button
              type="button"
              className="rounded-lg bg-royal px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
              onClick={markAllRead}
              disabled={markingRead}
            >
              {markingRead ? "Marking…" : "Mark all as read"}
            </button>
          )}
        </div>
      )}

      {mode === "admin" && (
        <Card>
          <h2 className="mb-3 font-semibold">Post news</h2>
          <form onSubmit={postNews} className="space-y-3">
            <div>
              <label className={labelCls}>Title</label>
              <input
                className={inputCls}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Inter-house sports day"
              />
            </div>
            <div>
              <label className={labelCls}>Body</label>
              <textarea
                className={inputCls}
                rows={4}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write the news here."
              />
            </div>
            <div>
              <label className={labelCls}>Picture (optional)</label>
              <input
                type="file"
                accept={LOGO_ACCEPT_ATTR}
                className={inputCls}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <p className="mt-1 text-xs text-slate-500">
                PNG, JPG or WebP, 2 MB or smaller.
              </p>
            </div>
            <div>
              <label className={labelCls}>Who should see it</label>
              <select
                className={inputCls}
                value={audience}
                onChange={(e) => setAudience(e.target.value as NewsAudience)}
              >
                {(Object.keys(NEWS_AUDIENCE_LABELS) as NewsAudience[]).map((a) => (
                  <option key={a} value={a}>
                    {NEWS_AUDIENCE_LABELS[a]}
                  </option>
                ))}
              </select>
            </div>
            {audience === "parents_of_classes" && (
              <div>
                <label className={labelCls}>Classes</label>
                {classes.length === 0 && (
                  <p className="text-sm text-slate-500">
                    No classes yet - add classes in School Setup first.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {classes.map((c) => (
                    <label
                      key={c.id}
                      className={`cursor-pointer rounded-lg border px-3 py-1.5 text-sm ${
                        pickedClasses.includes(c.id)
                          ? "border-royal bg-sky-50 font-semibold text-royal"
                          : "border-line bg-white"
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={pickedClasses.includes(c.id)}
                        onChange={() => toggleClass(c.id)}
                      />
                      {c.name}
                      {c.arm ? ` ${c.arm}` : ""}
                    </label>
                  ))}
                </div>
              </div>
            )}
            <button className={btnCls} disabled={saving}>
              {saving ? "Posting…" : "Post news"}
            </button>
          </form>
        </Card>
      )}

      <div className="mt-6">
        <h2 className="mb-3 font-semibold">
          {mode === "admin" ? "Posted news" : "Latest news"}
        </h2>
        {!loaded ? (
          <p className="text-sm text-slate-500">Loading news…</p>
        ) : items.length === 0 && (
          <p className="text-sm text-slate-500">No news yet.</p>
        )}
        {/* A plain list of headings: tap one to open it on its own
            page, with the picture and the full text. The full body
            is not shown inline any more. */}
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.id}>
              <Card>
                <div className="flex items-start justify-between gap-3">
                  <Link
                    href={`${pathname}/${item.id}`}
                    className="min-w-0 flex-1"
                  >
                    <span className="block truncate font-semibold text-royal hover:underline">
                      {item.title}
                      {mode === "view" && !readIds.has(item.id) && (
                        <span className="ml-2 rounded-full bg-royal px-2 py-0.5 text-xs font-bold text-white">
                          New
                        </span>
                      )}
                    </span>
                    <span className="mt-1 block text-xs text-slate-500">
                      {new Date(item.created_at).toLocaleDateString()} ·{" "}
                      {mode === "admin" ? audienceNote(item) : "Posted by your school"}
                      {item.image_url ? " · Has picture" : ""}
                    </span>
                  </Link>
                  <Link
                    href={`${pathname}/${item.id}`}
                    className="shrink-0 text-sm font-semibold text-royal"
                  >
                    Read more →
                  </Link>
                </div>
                {mode === "admin" && (
                  <button
                    className="mt-2 rounded-lg border border-red-300 px-3 py-1.5 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"
                    onClick={() => removeNews(item)}
                    disabled={deletingId === item.id}
                  >
                    {deletingId === item.id ? "Deleting…" : "Delete"}
                  </button>
                )}
              </Card>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** One news item on its own page: the picture (when attached) and
 *  the full text. Opening it marks it read in view mode, so the
 *  unread banner on the list counts down. Used by /news/[id] and
 *  /<school-slug>/news/[id]. */
export function NewsDetail() {
  const { schoolId, profile, loading: authLoading } = useAuth();
  const params = useParams<{ id: string }>();
  const pathname = usePathname();
  const newsId = params.id;
  const [item, setItem] = useState<SchoolNewsItem | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const mode =
    profile?.role === "school_admin" || profile?.role === "platform_owner"
      ? "admin"
      : "view";

  useEffect(() => {
    if (authLoading || !schoolId || !newsId) return;
    const load = async () => {
      const childIds =
        profile?.role === "parent"
          ? await fetchParentChildClassIds(profile.parent_id)
          : [];
      const found = await fetchNewsItemForUser(schoolId, newsId, profile, childIds);
      if (!found) {
        setNotFound(true);
        setLoaded(true);
        return;
      }
      setItem(found);
      setLoaded(true);
      // Reading the item counts as reading it.
      if (mode === "view" && profile?.id) {
        void markNewsAsRead(profile.id, [found.id]);
      }
    };
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, schoolId, newsId]);

  // Back to the list: the detail route is /news/<id>, so the list is
  // one segment up.
  const listHref = pathname.split("/").slice(0, -1).join("/") || "/news";

  if (!loaded) {
    return (
      <main className="mx-auto w-full max-w-5xl px-4 py-12">
        <p className="text-sm text-slate-500">Loading…</p>
      </main>
    );
  }
  if (notFound || !item) {
    return (
      <main className="mx-auto w-full max-w-5xl px-4 py-12">
        <h1 className="text-2xl font-bold text-ink">News not found</h1>
        <p className="mt-2 text-sm text-slate-500">
          This news item no longer exists, or it was not meant for you.
        </p>
        <Link href={listHref} className="mt-4 inline-block text-sm font-semibold text-royal">
          ← Back to news
        </Link>
      </main>
    );
  }
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6">
      <Link href={listHref} className="text-sm font-semibold text-royal">
        ← Back to news
      </Link>
      {item.image_url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.image_url}
          alt=""
          className="mt-4 max-h-96 w-full rounded-xl object-cover"
        />
      )}
      <h1 className="mt-4 text-2xl font-bold text-ink">{item.title}</h1>
      <p className="mt-1 text-xs text-slate-500">
        {new Date(item.created_at).toLocaleDateString()} · Posted by your school
      </p>
      <p className="mt-4 whitespace-pre-wrap text-base leading-relaxed">{item.body}</p>
    </main>
  );
}
