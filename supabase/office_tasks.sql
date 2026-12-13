-- みんなのオフィス：タスク用の表（Supabase）。2026-12-13 に TRUST BBS (dev) へ適用（migration: office_tasks_v4）。
-- 将来、別プロジェクトへ分けるときは、新しいプロジェクトでこのSQLを流し、
-- タスクの行を移し、共用アカウントを作り直して office_editors に入れ、site/config.js の url と key を書き換える。

create schema if not exists office_private;

-- 書き込みできる人の名簿（共用アカウント）。画面からは読めない
create table public.office_editors (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.office_editors enable row level security;
revoke all on public.office_editors from anon, authenticated;

create or replace function office_private.is_editor()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.office_editors e where e.user_id = (select auth.uid())) $$;
revoke all on function office_private.is_editor() from public;
grant usage on schema office_private to authenticated;
grant execute on function office_private.is_editor() to authenticated;

create table public.office_tasks (
  id bigint generated always as identity primary key,
  assignee text not null check (assignee in ('minitaku','chibishiba','rascalulu','claude','obsidian','chappy','gemini')),
  body text not null check (char_length(btrim(body)) between 1 and 80),
  done boolean not null default false,
  due date,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  done_at timestamptz
);
create index office_tasks_created_by_idx on public.office_tasks (created_by);
create index office_tasks_done_created_idx on public.office_tasks (done, created_at desc);
alter table public.office_tasks enable row level security;

revoke all on public.office_tasks from anon, authenticated;
grant select on public.office_tasks to anon, authenticated;
grant insert (assignee, body, due) on public.office_tasks to authenticated;
grant update (assignee, body, due, done, done_at) on public.office_tasks to authenticated;
grant delete on public.office_tasks to authenticated;

create policy "office_tasks: だれでも読める" on public.office_tasks
  for select to anon, authenticated using (true);
create policy "office_tasks: 名簿の人だけ追加" on public.office_tasks
  for insert to authenticated with check ((select office_private.is_editor()) and created_by = (select auth.uid()));
create policy "office_tasks: 名簿の人だけ更新" on public.office_tasks
  for update to authenticated using ((select office_private.is_editor())) with check ((select office_private.is_editor()));
create policy "office_tasks: 名簿の人だけ削除" on public.office_tasks
  for delete to authenticated using ((select office_private.is_editor()));

-- 共用アカウントを名簿に入れる（アカウントは Supabase の管理画面で作る。メールはここに書かない）
-- insert into public.office_editors(user_id) values ('<共用アカウントの User UID>');

-- タスクの変化をすぐ画面に届ける（Realtime）。2026-12-13 適用（migration: office_tasks_realtime）
alter publication supabase_realtime add table public.office_tasks;
