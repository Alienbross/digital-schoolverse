-- 0043: one AI avatar per school, picked by the platform owner.
-- The AI assistant has a small avatar icon users see on their
-- accounts (user idea, 2026-12-03). Six options live in
-- public/ai-avatar/ (ai-robot, ai-owl, ai-spark, ai-book, ai-bulb,
-- ai-pencil). The owner picks one per school on the Mother Board at
-- creation (and can change it later on the school control page);
-- the school admin cannot change it - no avatar control exists on
-- any school-admin page. Default is 'robot': existing schools get
-- it too, since ADD COLUMN with a default backfills current rows.
alter table public.schools
  add column if not exists ai_avatar text not null default 'robot';
