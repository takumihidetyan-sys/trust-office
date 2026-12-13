-- みんなのオフィス：設定画面（キャラの名前・役割・チャットのアイコン、ルーティン）。
-- 2026-12-13 に TRUST BBS (dev) へ適用（migration: office_settings）。office_tasks.sql のあとに流す（office_private.is_editor を使う）。
-- 読むのは誰でも、書くのは名簿（office_editors）の人だけ。

create table public.office_characters (
  id text primary key check (id in ('minitaku','chibishiba','rascalulu','claude','obsidian','chappy','gemini')),
  name text not null check (char_length(btrim(name)) between 1 and 12),
  role text not null default '' check (char_length(role) <= 16),
  icon_path text check (icon_path is null or icon_path ~ '^[a-z]+-[0-9]+\.(png|webp)$'),
  updated_at timestamptz not null default now()
);
alter table public.office_characters enable row level security;
revoke all on public.office_characters from anon, authenticated;
grant select on public.office_characters to anon, authenticated;
grant update (name, role, icon_path, updated_at) on public.office_characters to authenticated;
create policy "office_characters: だれでも読める" on public.office_characters for select to anon, authenticated using (true);
create policy "office_characters: 名簿の人だけ更新" on public.office_characters for update to authenticated
  using ((select office_private.is_editor())) with check ((select office_private.is_editor()));
insert into public.office_characters (id, name, role) values
  ('rascalulu','ラスカるる','朝刊・連絡'), ('minitaku','ミニたく','投稿・判断'), ('chibishiba','ちびしば','代表'),
  ('claude','Claude','開発'), ('obsidian','Obsidianくん','資料・保管'), ('chappy','チャッピー','相談役'), ('gemini','ジェミたん','調査役');

create table public.office_routines (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('daily','weekly','monthly')),
  weekday text check (weekday in ('月','火','水','木','金','土','日')),
  day smallint check (day between 1 and 31),
  time text check (time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  approx boolean not null default false,
  every_hour boolean not null default false,
  text text not null check (char_length(btrim(text)) between 1 and 40),
  created_at timestamptz not null default now(),
  check (every_hour or time is not null),
  check (kind <> 'weekly' or weekday is not null),
  check (kind <> 'monthly' or day is not null)
);
alter table public.office_routines enable row level security;
revoke all on public.office_routines from anon, authenticated;
grant select on public.office_routines to anon, authenticated;
grant insert (kind, weekday, day, time, approx, every_hour, text) on public.office_routines to authenticated;
grant update (kind, weekday, day, time, approx, every_hour, text) on public.office_routines to authenticated;
grant delete on public.office_routines to authenticated;
create policy "office_routines: だれでも読める" on public.office_routines for select to anon, authenticated using (true);
create policy "office_routines: 名簿の人だけ追加" on public.office_routines for insert to authenticated with check ((select office_private.is_editor()));
create policy "office_routines: 名簿の人だけ更新" on public.office_routines for update to authenticated
  using ((select office_private.is_editor())) with check ((select office_private.is_editor()));
create policy "office_routines: 名簿の人だけ削除" on public.office_routines for delete to authenticated using ((select office_private.is_editor()));
-- 初期値の15件は、移したときの routines.md の内容（適用したSQLを参照。ここでは省略）

alter publication supabase_realtime add table public.office_characters;
alter publication supabase_realtime add table public.office_routines;

-- チャットのアイコン画像の置き場所
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('office-icons', 'office-icons', true, 524288, array['image/png','image/webp'])
on conflict (id) do nothing;
create policy "office-icons: 名簿の人だけ置ける" on storage.objects for insert to authenticated
  with check (bucket_id = 'office-icons' and (select office_private.is_editor()));
create policy "office-icons: 名簿の人だけ消せる" on storage.objects for delete to authenticated
  using (bucket_id = 'office-icons' and (select office_private.is_editor()));

-- 追加（migration: office_icons_select）：画像を消すには「探せる」許可も要る。名簿の人だけ探せる（画像は公開URLでだれでも見られる）
create policy "office-icons: 名簿の人だけ探せる" on storage.objects for select to authenticated
  using (bucket_id = 'office-icons' and (select office_private.is_editor()));
