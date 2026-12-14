-- =====================================================================
--  UC teaching students' joint letter site  —  Supabase database setup
--
--  HOW TO USE
--   1. Supabase Dashboard → SQL Editor → New query.
--   2. Paste this whole file.
--   3. Edit STEP 1 below (your admin secret), then click Run.
--
--  Running the file again later is safe: tables, signatures and wording
--  are kept, functions are refreshed. If STEP 1 is left unchanged on a
--  re-run, the existing admin secret is kept.
-- =====================================================================

-- ▼▼▼ STEP 1 — type your admin secret between the quotes (12+ characters). ▼▼▼
drop table if exists setup_input;
create temp table setup_input as
  select 'CHANGE-ME-TO-A-LONG-SECRET'::text as admin_secret;
-- ▲▲▲ Nothing below this line needs editing. ▲▲▲


-- ---------------------------------------------------------------------
-- Safety check. On a first install, stop if this project already has
-- tables or functions with the names used below (they would belong to
-- another app). When it stops, nothing at all is changed.
-- ---------------------------------------------------------------------
do $$
declare v_taken text;
begin
  if to_regclass('private.admin_auth') is null then
    select string_agg(x, ', ') into v_taken from (
      select 'table public.' || t as x
        from unnest(array['signatures','signature_images','content','letter','settings','history','letter_blocks','letter_edits','letter_presence','letter_notes']) as t
       where to_regclass('public.' || t) is not null
      union all
      select distinct 'function ' || n.nspname || '.' || p.proname
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'public' and p.proname in ('public_state','submit_signature','admin_overview','admin_save_intro',
                'admin_save_letter','admin_save_settings','admin_delete_field_values','admin_set_comment','admin_report',
                'wiki_state','wiki_save','wiki_history','wiki_edit','wiki_restore','wiki_note','wiki_notes'))
          or (n.nspname = 'private' and p.proname in ('setting','field_mode','squish','nz_label','nz_date','nz_long_date',
                'nz_wall','deadline','require_admin','pick_option','record_history','letter_counts',
                'wiki_is_open','split_blocks','block_label','sync_letter','rebuild_blocks','wiki_guard'))
    ) found;
    if v_taken is not null then
      raise exception 'Stopped, nothing was changed: this project already has % (another app uses these names). Please run this file in a new, empty Supabase project.', v_taken;
    end if;
  end if;
end $$;


-- ---------------------------------------------------------------------
-- Private schema: never exposed through the API
-- ---------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

create table if not exists private.admin_auth (
  id         int primary key default 1 check (id = 1),
  salt       text not null,
  hash       text not null,
  updated_at timestamptz not null default now()
);

do $$
declare
  v_secret text;
  v_salt   text;
begin
  select admin_secret into v_secret from setup_input;
  if v_secret is null or v_secret = 'CHANGE-ME-TO-A-LONG-SECRET' or length(v_secret) < 12 then
    if exists (select 1 from private.admin_auth where id = 1) then
      raise notice 'STEP 1 unchanged: existing admin secret kept.';
    else
      raise exception 'STEP 1: set a real admin secret (12+ characters) at the top of setup.sql, then run again.';
    end if;
  else
    v_salt := gen_random_uuid()::text;
    insert into private.admin_auth (id, salt, hash)
    values (1, v_salt, encode(sha256(convert_to(v_salt || v_secret, 'UTF8')), 'hex'))
    on conflict (id) do update set salt = excluded.salt, hash = excluded.hash, updated_at = now();
  end if;
end $$;
drop table if exists setup_input;


-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table if not exists public.signatures (
  id                bigint generated always as identity primary key,
  created_at        timestamptz not null default now(),
  name              text not null,
  name_key          text not null,              -- lower-cased, trimmed, single spaces
  programme         text,
  endorsement       text,
  teaching_position text,
  email             text,
  visa              boolean,
  comment           text,
  comment_status    text check (comment_status in ('pending','approved','deleted')),
  letter_version    int,                        -- version of the joint letter that was signed
  replaced          boolean not null default false,
  excluded          boolean not null default false
);
create index if not exists signatures_name_key_idx on public.signatures (name_key) where not replaced;
create index if not exists signatures_email_idx    on public.signatures (email)    where not replaced;

create table if not exists public.signature_images (
  signature_id bigint primary key references public.signatures (id) on delete cascade,
  png          bytea not null
);

create table if not exists public.content (
  key        text primary key,
  value      text not null default '',
  updated_at timestamptz not null default now()
);

-- one row: the version of the joint letter
create table if not exists public.letter (
  id         int primary key default 1 check (id = 1),
  version    int not null default 1,
  updated_at timestamptz not null default now()
);

create table if not exists public.settings (
  key   text primary key,
  value text not null default ''
);

create table if not exists public.history (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  target    text not null,
  version   int,
  old_value text,
  new_value text
);

-- ---------------------------------------------------------------------
-- Upgrade from the first layout (one letter per organisation) to the
-- single joint letter. Runs only when this project still has that layout.
-- It never deletes signatures: if any exist, it stops and changes nothing.
-- ---------------------------------------------------------------------
alter table public.signatures add column if not exists letter_version int;
do $$
declare n int;
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'signatures' and column_name = 'org_uc') then
    select count(*) into n from public.signatures;
    if n > 0 then
      raise exception 'Stopped, nothing was changed: % signature(s) were collected under the earlier two-letter layout. Please tell the organiser before running this file.', n;
    end if;
    alter table public.signatures
      drop column org_uc, drop column org_tc, drop column uc_version, drop column tc_version;
    delete from public.content;    -- the two-letter wording; the joint letter is inserted below
    delete from public.settings;   -- so the defaults below apply
    delete from public.history;
    drop table if exists public.orgs;
    drop function if exists public.admin_save_org(text, text, text, text, text, boolean);
    drop function if exists public.admin_report(text, text);
    drop function if exists private.org_counts(text);
  end if;
end $$;

-- ---------------------------------------------------------------------
-- The shared editing page: the letter as a list of blocks (paragraphs),
-- every edit with the editor's name, and who is editing right now.
-- content.letter always holds the blocks joined together, so the sign-up
-- page, the admin page and the report keep reading one text.
-- ---------------------------------------------------------------------
alter table public.letter add column if not exists rev int not null default 0;

create table if not exists public.letter_blocks (
  id        bigint generated always as identity primary key,
  pos       int not null,
  body      text not null,
  rev       int not null default 1,
  edited_by text,                 -- null = original text
  edited_at timestamptz
);
create index if not exists letter_blocks_pos_idx on public.letter_blocks (pos, id);

create table if not exists public.letter_edits (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  name         text,
  kind         text not null,     -- initial | edit | restore | organiser
  block_id     bigint,
  label        text,
  old_body     text,
  new_body     text,
  letter_after text not null
);

create table if not exists public.letter_presence (
  client   text primary key,
  block_id bigint not null,
  name     text not null,
  seen_at  timestamptz not null default now()
);

-- Comments on a block of the letter (shared editing page). "about" keeps the
-- name of whoever had last edited the block when the comment was written.
create table if not exists public.letter_notes (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  block_id bigint not null,
  name     text not null,
  body     text not null,
  about    text
);
create index if not exists letter_notes_block_idx on public.letter_notes (block_id, id);

-- Lock everything down. No policies = nobody reaches the tables directly;
-- all access goes through the functions below.
alter table public.signatures       enable row level security;
alter table public.signature_images enable row level security;
alter table public.content          enable row level security;
alter table public.letter           enable row level security;
alter table public.settings         enable row level security;
alter table public.history          enable row level security;
alter table public.letter_blocks    enable row level security;
alter table public.letter_edits     enable row level security;
alter table public.letter_presence  enable row level security;
alter table public.letter_notes     enable row level security;
revoke all on table public.signatures, public.signature_images, public.content,
                    public.letter, public.settings, public.history
  from anon, authenticated;
revoke all on table public.letter_blocks, public.letter_edits, public.letter_presence, public.letter_notes from anon, authenticated;
revoke all on sequence public.signatures_id_seq, public.history_id_seq,
                       public.letter_blocks_id_seq, public.letter_edits_id_seq, public.letter_notes_id_seq from anon, authenticated;


-- ---------------------------------------------------------------------
-- Initial wording and settings (only inserted when missing)
-- ---------------------------------------------------------------------
insert into public.letter (id) values (1) on conflict do nothing;

insert into public.settings (key, value) values
  ('field_programme',    'required'),
  ('field_endorsement',  'required'),
  ('field_position',     'optional'),
  ('field_email',        'off'),
  ('field_visa',         'off'),
  ('deadline',           ((timestamp '2026-12-15 21:00') at time zone 'Pacific/Auckland')::text),
  ('send_date',          'tonight, 15 December'),
  ('comments_mode',      'off'),
  ('comments_in_report', 'yes'),
  ('wiki_mode',          'open')
on conflict do nothing;

insert into public.content (key, value) values
('title', $txt$A joint request to UC and the Teaching Council about teacher registration$txt$),
('intro', $txt$UC and the Teaching Council agreed a pathway that lets Master of Teaching and Learning (MTchgLn) students apply for teacher registration after completing Part I. In mid-December we were told that the UC letter for this pathway is no longer accepted, and we have since received different messages from each organisation. This page gathers signatures for one respectful request to both: please work together so that we can be registered before 27 January 2027, or as early as possible. Graduate Diploma and Postgraduate Diploma students are welcome to sign in support.$txt$),
('summary', $txt$1. Please work together so that MTchgLn students who have completed Part I can be registered before 27 January 2027, or as early as possible.
2. We ask for no particular method, and we will provide whatever either of you needs from us.
3. Please send all affected students one clear written message before the holiday closure.$txt$),
('letter', $txt$To: Te Kaupeka Ako | Faculty of Education, University of Canterbury
and Te Ohu Rēhitatanga | Registration Team, Teaching Council of Aotearoa New Zealand
{DATE}

Tēnā koutou,

We are students in the University of Canterbury's 2026 Master of Teaching and Learning (MTchgLn), joined by classmates in the Graduate Diploma and Postgraduate Diploma who sign in support. We are writing to both of you together, with one request.

Our request
Please work together so that MTchgLn students who have completed Part I can be registered and certificated before 27 January 2027, or as early as possible.

We are not asking for any particular method. You know far better than we do what is possible, and we will provide whatever either of you needs from us.

Why we are writing to you together
- UC and the Council agreed a process under which students who complete Part I of the MTchgLn can apply for registration. UC confirmed this to each of us in a letter dated 8 December 2026, and we applied on that basis.
- Since then the messages have changed several times. On 7 December we were advised that the UC letter could be provided, on 9 December that a certified copy or a My eQuals link was needed, on 11 December that only My eQuals is accepted, and on 14 December that the letter will not be accepted.
- As things stand, no route is open to us. The letter is not accepted, and the document UC has advised us to order, a letter of eligibility to graduate, cannot be issued until our final results are released (19 February 2027 for most of us).
- The Council asks us to arrange our evidence with UC, and UC asks us to take our questions to the Council. We cannot resolve this from the middle.
- Many of us begin teaching in late January, some of us need registration for a visa application, and our schools have planned their staffing around us.

What would help us most
1. A conversation between UC and the Council, before the holiday closure, about how students who have completed Part I can be verified and registered in time.
2. One clear written message to all affected students, ideally from both of you, saying what will happen and what we need to do.

We are grateful to UC staff for raising this within the Faculty, and to the Council's registration team for looking into it. We know this is a busy time of year for you both, and we thank you for your help.

Ngā mihi nui,
{N} students of the University of Canterbury (names and signatures follow)$txt$)
on conflict do nothing;


-- ---------------------------------------------------------------------
-- Private helpers
-- ---------------------------------------------------------------------
create or replace function private.setting(p_key text) returns text
language sql stable as $$
  select value from public.settings where key = p_key
$$;

create or replace function private.field_mode(p_key text) returns text
language plpgsql stable as $$
declare
  v text;
  d text;
begin
  d := case p_key
         when 'field_programme'   then 'required'
         when 'field_endorsement' then 'required'
         when 'field_position'    then 'optional'
         else 'off'
       end;
  v := private.setting(p_key);
  if p_key = 'field_visa' then
    return case when v in ('off','on') then v else 'off' end;
  end if;
  return case when v in ('off','optional','required') then v else d end;
end $$;

create or replace function private.squish(t text) returns text
language sql immutable as $$
  select trim(regexp_replace(coalesce(t, ''), '\s+', ' ', 'g'))
$$;

create or replace function private.nz_label(ts timestamptz) returns text
language sql stable as $$
  select to_char(ts at time zone 'Pacific/Auckland', 'FMDD Mon, FMHH12:MI am')
$$;

create or replace function private.nz_date(ts timestamptz) returns text
language sql stable as $$
  select to_char(ts at time zone 'Pacific/Auckland', 'FMDD Mon YYYY')
$$;

create or replace function private.nz_long_date(ts timestamptz) returns text
language sql stable as $$
  select to_char(ts at time zone 'Pacific/Auckland', 'FMDD FMMonth YYYY')
$$;

create or replace function private.nz_wall(ts timestamptz) returns text
language sql stable as $$
  select to_char(ts at time zone 'Pacific/Auckland', 'YYYY-MM-DD"T"HH24:MI')
$$;

create or replace function private.deadline() returns timestamptz
language plpgsql stable as $$
declare v text;
begin
  v := nullif(private.setting('deadline'), '');
  if v is null then return null; end if;
  begin
    return v::timestamptz;
  exception when others then
    return null;
  end;
end $$;

create or replace function private.require_admin(p_secret text) returns void
language plpgsql stable as $$
declare r record;
begin
  select salt, hash into r from private.admin_auth where id = 1;
  if not found or coalesce(p_secret, '') = ''
     or encode(sha256(convert_to(r.salt || p_secret, 'UTF8')), 'hex') <> r.hash then
    raise exception 'unauthorised';
  end if;
end $$;

create or replace function private.pick_option(p_mode text, p_value text, p_options text[], p_field text) returns text
language plpgsql immutable as $$
begin
  if p_mode = 'off' then return null; end if;
  if coalesce(p_value, '') = '' then
    if p_mode = 'required' then raise exception '%', p_field; end if;
    return null;
  end if;
  if not (p_value = any (p_options)) then raise exception '%', p_field; end if;
  return p_value;
end $$;

create or replace function private.record_history(p_target text, p_version int, p_old text, p_new text) returns void
language sql as $$
  insert into public.history (target, version, old_value, new_value)
  values (p_target, p_version, p_old, p_new)
$$;

-- ---- shared editing page helpers -------------------------------------
-- Editing is open unless the organiser locked it, and only while signatures are open.
create or replace function private.wiki_is_open() returns boolean
language plpgsql stable as $$
declare v_deadline timestamptz;
begin
  if coalesce(private.setting('wiki_mode'), 'open') = 'locked' then return false; end if;
  v_deadline := private.deadline();
  return v_deadline is null or now() <= v_deadline;
end $$;

-- Text → blocks. A blank line ends a block; spaces at line ends are dropped.
create or replace function private.split_blocks(t text) returns text[]
language sql immutable as $$
  select coalesce(array_agg(b order by ord), '{}'::text[])
  from (
    select btrim(regexp_replace(x, E'[ \t]+(\n|$)', E'\\1', 'g'), E' \t\n') as b, ord
    from regexp_split_to_table(replace(replace(coalesce(t, ''), E'\r\n', E'\n'), E'\r', E'\n'), E'\n[ \t]*\n')
         with ordinality as s(x, ord)
  ) q
  where b <> ''
$$;

create or replace function private.block_label(t text) returns text
language sql immutable as $$
  select left(private.squish(split_part(coalesce(t, ''), E'\n', 1)), 60)
$$;

-- Joins the blocks into content.letter and counts one more revision.
create or replace function private.sync_letter() returns text
language plpgsql as $$
declare v text;
begin
  select string_agg(body, E'\n\n' order by pos, id) into v from public.letter_blocks;
  if v is null or length(v) > 20000 then raise exception 'letter'; end if;
  insert into public.content (key, value, updated_at) values ('letter', v, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  update public.letter set rev = rev + 1, updated_at = now() where id = 1;
  return v;
end $$;

-- Replaces the whole letter. Blocks whose text is unchanged keep their row
-- (and with it the name of whoever last edited them); changed text is
-- credited to p_by (null = original text).
create or replace function private.rebuild_blocks(p_text text, p_by text) returns void
language plpgsql as $$
declare
  v_parts text[]; v_ids bigint[] := '{}'; v_used bigint[] := '{}'; v_id bigint; n int; i int;
begin
  v_parts := private.split_blocks(p_text);
  n := coalesce(array_length(v_parts, 1), 0);
  if n = 0 then raise exception 'letter'; end if;
  for i in 1..n loop
    select id into v_id from public.letter_blocks
     where body = v_parts[i] and not (id = any (v_used)) order by pos, id limit 1;
    if found then v_ids[i] := v_id; v_used := v_used || v_id; else v_ids[i] := null; end if;
  end loop;
  for i in 1..n loop
    if v_ids[i] is null then
      select id into v_id from public.letter_blocks
       where not (id = any (v_used)) order by pos, id limit 1;
      if found then
        update public.letter_blocks
           set body = v_parts[i], rev = rev + 1, edited_by = p_by,
               edited_at = case when p_by is null then null else now() end
         where id = v_id;
      else
        insert into public.letter_blocks (pos, body, edited_by, edited_at)
        values (i, v_parts[i], p_by, case when p_by is null then null else now() end)
        returning id into v_id;
      end if;
      v_ids[i] := v_id; v_used := v_used || v_id;
    end if;
  end loop;
  for i in 1..n loop
    update public.letter_blocks set pos = i where id = v_ids[i] and pos <> i;
  end loop;
  delete from public.letter_blocks where not (id = any (v_used));
end $$;

-- Shared limits for anything the public may write to the letter.
create or replace function private.wiki_guard(p_name text) returns text
language plpgsql as $$
declare v_name text; n int;
begin
  if not private.wiki_is_open() then raise exception 'closed'; end if;
  v_name := private.squish(p_name);
  if v_name = '' or length(v_name) > 40 then raise exception 'name'; end if;
  select count(*) into n from public.letter_edits;
  if n >= 3000 then raise exception 'full'; end if;
  select count(*) into n from public.letter_edits where at > now() - interval '1 minute';
  if n >= 40 then raise exception 'busy'; end if;
  return v_name;
end $$;

create or replace function private.letter_counts() returns jsonb
language plpgsql stable as $$
declare
  v_ver int;
  v_cur int;
  v_old int;
  v_label text;
  v_rev int;
begin
  select version, rev, private.nz_label(updated_at) into v_ver, v_rev, v_label from public.letter where id = 1;
  select count(*) filter (where letter_version = v_ver),
         count(*) filter (where letter_version is distinct from v_ver)
    into v_cur, v_old
  from public.signatures
  where not replaced and not excluded;
  return jsonb_build_object('version', v_ver, 'rev', v_rev, 'updated_label', v_label, 'current', v_cur, 'earlier', v_old);
end $$;


-- ---------------------------------------------------------------------
-- PUBLIC: what the sign-up page reads (no names, no images)
-- ---------------------------------------------------------------------
create or replace function public.public_state() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_content  jsonb;
  v_letter   jsonb;
  v_ver      int;
  v_comments jsonb;
  v_count    int;
  v_deadline timestamptz;
  v_mode     text;
begin
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_content from public.content;
  select version, jsonb_build_object('version', version, 'rev', rev, 'updated_label', private.nz_label(updated_at))
    into v_ver, v_letter from public.letter where id = 1;
  -- the count is the number of people on the current version of the letter
  select count(*) into v_count from public.signatures
   where not replaced and not excluded and letter_version = v_ver;
  v_deadline := private.deadline();
  v_mode := coalesce(private.setting('comments_mode'), 'off');
  if v_mode not in ('off','approve','immediate') then v_mode := 'off'; end if;

  if v_mode = 'off' then
    v_comments := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'programme', programme, 'endorsement', endorsement,
             'comment', comment, 'when', private.nz_label(created_at)) order by created_at desc), '[]'::jsonb)
      into v_comments
      from public.signatures
     where not replaced and not excluded and comment_status = 'approved'
       and coalesce(comment, '') <> '' and letter_version = v_ver;
  end if;

  return jsonb_build_object(
    'count', v_count,
    'closed', (v_deadline is not null and now() > v_deadline),
    'deadline_label', case when v_deadline is null then null else private.nz_label(v_deadline) end,
    'today_nz', private.nz_long_date(now()),
    'settings', jsonb_build_object(
      'field_programme',   private.field_mode('field_programme'),
      'field_endorsement', private.field_mode('field_endorsement'),
      'field_position',    private.field_mode('field_position'),
      'field_email',       private.field_mode('field_email'),
      'field_visa',        private.field_mode('field_visa'),
      'comments_mode',     v_mode,
      'send_date',         coalesce(private.setting('send_date'), '')),
    'content', v_content,
    'letter', v_letter,
    'wiki_open', private.wiki_is_open(),
    'comments', v_comments);
end $$;


-- ---------------------------------------------------------------------
-- PUBLIC: one submission. Everything is re-checked here.
-- Error messages are short codes the page maps to a field.
-- ---------------------------------------------------------------------
create or replace function public.submit_signature(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; v_key text; v_programme text; v_endorsement text; v_position text;
  v_email text; v_visa boolean; v_comment text; v_comment_status text;
  v_png bytea; v_b64 text;
  v_ver int; v_id bigint; v_total int;
  m_email text; m_visa text; m_comments text;
  v_deadline timestamptz; v_w int; v_h int; v_old_comment text; v_old_status text;
begin
  if coalesce(p->>'website', '') <> '' then raise exception 'rejected'; end if;

  v_deadline := private.deadline();
  if v_deadline is not null and now() > v_deadline then raise exception 'closed'; end if;

  select count(*) into v_total from public.signatures;
  if v_total >= 5000 then raise exception 'full'; end if;

  if coalesce((p->>'consent')::boolean, false) is not true then raise exception 'consent'; end if;

  v_name := private.squish(p->>'name');
  if v_name = '' or length(v_name) > 100 then raise exception 'name'; end if;
  v_key := lower(v_name);

  v_programme := private.pick_option(private.field_mode('field_programme'), p->>'programme',
    array['Graduate Diploma in Teaching and Learning','Postgraduate Diploma in Teaching and Learning','Master of Teaching and Learning'], 'programme');
  v_endorsement := private.pick_option(private.field_mode('field_endorsement'), p->>'endorsement',
    array['Primary Education','Secondary Education'], 'endorsement');
  v_position := private.pick_option(private.field_mode('field_position'), p->>'position',
    array['Yes, I start in January 2027','Yes, I start in February 2027 or later','Not yet, I am applying','Prefer not to say'], 'position');

  m_email := private.field_mode('field_email');
  if m_email = 'off' then
    v_email := null;
  else
    v_email := lower(trim(coalesce(p->>'email', '')));
    if v_email = '' then
      if m_email = 'required' then raise exception 'email'; end if;
      v_email := null;
    elsif v_email !~ '^[a-z0-9][a-z0-9._%+-]*@uclive\.ac\.nz$' then
      raise exception 'email';
    end if;
  end if;

  m_visa := private.field_mode('field_visa');
  v_visa := case when m_visa = 'on' then coalesce((p->>'visa')::boolean, false) else null end;

  m_comments := coalesce(private.setting('comments_mode'), 'off');
  if m_comments = 'off' then
    v_comment := null; v_comment_status := null;
  else
    v_comment := nullif(trim(coalesce(p->>'comment', '')), '');
    if v_comment is not null then
      if length(v_comment) > 300 then raise exception 'comment'; end if;
      v_comment_status := case when m_comments = 'immediate' then 'approved' else 'pending' end;
    end if;
  end if;

  v_b64 := p->>'signature';
  if v_b64 is null then raise exception 'signature'; end if;
  v_b64 := regexp_replace(v_b64, '^data:image/png;base64,', '');
  begin
    v_png := decode(v_b64, 'base64');
  exception when others then
    raise exception 'signature';
  end;
  if length(v_png) < 100 or length(v_png) > 51200 then raise exception 'signature'; end if;
  if substring(v_png from 1 for 8) <> '\x89504e470d0a1a0a'::bytea then raise exception 'signature'; end if;
  v_w := (get_byte(v_png, 16) << 24) | (get_byte(v_png, 17) << 16) | (get_byte(v_png, 18) << 8) | get_byte(v_png, 19);
  v_h := (get_byte(v_png, 20) << 24) | (get_byte(v_png, 21) << 16) | (get_byte(v_png, 22) << 8) | get_byte(v_png, 23);
  if v_w < 1 or v_h < 1 or v_w > 600 or v_h > 600 then raise exception 'signature'; end if;

  select version into v_ver from public.letter where id = 1;

  -- one entry per person: the earlier entry is marked replaced.
  -- If the new entry has no comment, the earlier entry's comment (and its status) carries over,
  -- so re-confirming after a wording change does not silently drop approved comments.
  if m_email <> 'off' and v_email is not null then
    update public.signatures set replaced = true where not replaced and email = v_email
      returning comment, comment_status into v_old_comment, v_old_status;
  else
    update public.signatures set replaced = true where not replaced and name_key = v_key
      returning comment, comment_status into v_old_comment, v_old_status;
  end if;
  if v_comment is null and m_comments <> 'off' and v_old_comment is not null and v_old_status in ('pending','approved') then
    v_comment := v_old_comment; v_comment_status := v_old_status;
  end if;

  insert into public.signatures
    (name, name_key, programme, endorsement, teaching_position, email, visa, comment, comment_status,
     letter_version)
  values
    (v_name, v_key, v_programme, v_endorsement, v_position, v_email, v_visa, v_comment, v_comment_status,
     v_ver)
  returning id into v_id;

  insert into public.signature_images (signature_id, png) values (v_id, v_png);

  return jsonb_build_object('ok', true, 'first_name', split_part(v_name, ' ', 1));
end $$;


-- ---------------------------------------------------------------------
-- PUBLIC: the shared editing page.
-- Anyone with the link can read the letter, change a block under a name
-- they type, see who changed what, and bring an earlier version back.
-- Editor names are public by design. Signatories' names never are.
-- ---------------------------------------------------------------------
create or replace function public.wiki_state(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_client text; v_name text; v_open boolean; v_deadline timestamptz;
  v_blocks jsonb; v_ver int; v_rev int; v_count int; v_label text;
begin
  v_open := private.wiki_is_open();
  v_client := left(coalesce(p->>'client', ''), 40);
  if v_client <> '' then
    if v_open and coalesce(p->>'editing', '') ~ '^\d{1,15}$' then
      v_name := left(private.squish(p->>'name'), 40);
      if v_name <> '' then
        delete from public.letter_presence where seen_at < now() - interval '2 minutes';
        if (select count(*) from public.letter_presence) < 300 then
          insert into public.letter_presence (client, block_id, name, seen_at)
          values (v_client, (p->>'editing')::bigint, v_name, now())
          on conflict (client) do update set block_id = excluded.block_id, name = excluded.name, seen_at = now();
        end if;
      end if;
    elsif p->>'left' = 'true' then
      delete from public.letter_presence where client = v_client;
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id, 'rev', b.rev, 'body', b.body, 'by', b.edited_by,
           'at', case when b.edited_at is null then null else floor(extract(epoch from b.edited_at)) end,
           'notes', (select count(*) from public.letter_notes ln where ln.block_id = b.id),
           'editing', (select coalesce(jsonb_agg(distinct pr.name), '[]'::jsonb)
                         from public.letter_presence pr
                        where pr.block_id = b.id and pr.client <> v_client
                          and pr.seen_at > now() - interval '12 seconds')
         ) order by b.pos, b.id), '[]'::jsonb)
    into v_blocks
    from public.letter_blocks b;

  select version, rev, private.nz_label(updated_at) into v_ver, v_rev, v_label from public.letter where id = 1;
  select count(*) into v_count from public.signatures
   where not replaced and not excluded and letter_version = v_ver;
  v_deadline := private.deadline();

  return jsonb_build_object(
    'open', v_open,
    'locked', (coalesce(private.setting('wiki_mode'), 'open') = 'locked'),
    'closed', (v_deadline is not null and now() > v_deadline),
    'deadline_label', case when v_deadline is null then null else private.nz_label(v_deadline) end,
    'rev', v_rev, 'version', v_ver, 'updated_label', v_label, 'count', v_count,
    'today_nz', private.nz_long_date(now()),
    'now', floor(extract(epoch from now())),
    'edits', (select count(*) from public.letter_edits where kind <> 'initial'),
    'blocks', v_blocks);
end $$;


-- One block changed. p = { block_id, base_rev, body, name }
-- Errors: closed, name, full, busy, gone, conflict, body, placeholder, letter
create or replace function public.wiki_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; v_id bigint; v_base int; v_body text; v_parts text[]; v_new text;
  r public.letter_blocks%rowtype; n int; i int; v_letter text;
begin
  v_name := private.wiki_guard(p->>'name');
  if coalesce(p->>'block_id', '') !~ '^\d{1,15}$' or coalesce(p->>'base_rev', '') !~ '^\d{1,9}$' then
    raise exception 'gone';
  end if;
  v_id := (p->>'block_id')::bigint;
  v_base := (p->>'base_rev')::int;

  -- one writer at a time, so that content.letter always matches the blocks
  perform 1 from public.letter where id = 1 for update;
  select * into r from public.letter_blocks where id = v_id;
  if not found then raise exception 'gone'; end if;
  if r.rev <> v_base then raise exception 'conflict'; end if;

  v_body := coalesce(p->>'body', '');
  if length(v_body) > 6000 then raise exception 'body'; end if;
  if position('{DATE}' in r.body) > 0 and position('{DATE}' in v_body) = 0 then raise exception 'placeholder'; end if;
  if position('{N}' in r.body) > 0 and position('{N}' in v_body) = 0 then raise exception 'placeholder'; end if;

  v_parts := private.split_blocks(v_body);
  n := coalesce(array_length(v_parts, 1), 0);
  v_new := array_to_string(v_parts, E'\n\n');
  if v_new = r.body then return jsonb_build_object('ok', true, 'changed', false); end if;

  if n = 0 then
    delete from public.letter_blocks where id = v_id;
  else
    if v_parts[1] <> r.body then
      update public.letter_blocks set body = v_parts[1], rev = rev + 1, edited_by = v_name, edited_at = now() where id = v_id;
    end if;
    if n > 1 then
      update public.letter_blocks set pos = pos + n - 1 where pos > r.pos;
      for i in 2..n loop
        insert into public.letter_blocks (pos, body, edited_by, edited_at) values (r.pos + i - 1, v_parts[i], v_name, now());
      end loop;
    end if;
  end if;

  v_letter := private.sync_letter();
  insert into public.letter_edits (name, kind, block_id, label, old_body, new_body, letter_after)
  values (v_name, 'edit', v_id, private.block_label(r.body), r.body, v_new, v_letter);
  return jsonb_build_object('ok', true, 'changed', true);
end $$;


-- The list of versions, newest first (who, when, which part). Texts come from wiki_edit.
create or replace function public.wiki_history() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id, 'when', private.nz_label(e.at), 'at', floor(extract(epoch from e.at)),
             'name', e.name, 'kind', e.kind, 'block_id', e.block_id, 'label', e.label) order by e.id desc), '[]'::jsonb)
    from (select * from public.letter_edits order by id desc limit 400) e);
end $$;


create or replace function public.wiki_edit(p_id bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.letter_edits%rowtype;
begin
  select * into e from public.letter_edits where id = p_id;
  if not found then raise exception 'not_found'; end if;
  return jsonb_build_object('id', e.id, 'when', private.nz_label(e.at), 'name', e.name, 'kind', e.kind,
    'label', e.label, 'old_body', e.old_body, 'new_body', e.new_body, 'letter_after', e.letter_after,
    'is_current', (e.letter_after = (select value from public.content where key = 'letter')));
end $$;


-- Bring the whole letter back to how it was after one edit. p = { edit_id, name }
create or replace function public.wiki_restore(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text; e public.letter_edits%rowtype; v_cur text; v_after text;
begin
  v_name := private.wiki_guard(p->>'name');
  if coalesce(p->>'edit_id', '') !~ '^\d{1,15}$' then raise exception 'not_found'; end if;
  perform 1 from public.letter where id = 1 for update;
  select * into e from public.letter_edits where id = (p->>'edit_id')::bigint;
  if not found then raise exception 'not_found'; end if;
  select value into v_cur from public.content where key = 'letter';
  if e.letter_after = v_cur then return jsonb_build_object('ok', true, 'changed', false); end if;

  perform private.rebuild_blocks(e.letter_after, v_name);
  v_after := private.sync_letter();
  insert into public.letter_edits (name, kind, label, old_body, new_body, letter_after)
  values (v_name, 'restore', 'Restored the version of ' || private.nz_label(e.at), v_cur, v_after, v_after);
  return jsonb_build_object('ok', true, 'changed', true);
end $$;


-- A comment on one block. p = { block_id, name, body }
-- Errors: closed, name, gone, note, full, busy
create or replace function public.wiki_note(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text; v_id bigint; v_body text; v_by text; n int;
begin
  if not private.wiki_is_open() then raise exception 'closed'; end if;
  v_name := private.squish(p->>'name');
  if v_name = '' or length(v_name) > 40 then raise exception 'name'; end if;
  if coalesce(p->>'block_id', '') !~ '^\d{1,15}$' then raise exception 'gone'; end if;
  v_id := (p->>'block_id')::bigint;
  select edited_by into v_by from public.letter_blocks where id = v_id;
  if not found then raise exception 'gone'; end if;
  v_body := btrim(regexp_replace(replace(coalesce(p->>'body', ''), E'\r', ''), E'\n{3,}', E'\n\n', 'g'), E' \t\n');
  if v_body = '' or length(v_body) > 600 then raise exception 'note'; end if;
  select count(*) into n from public.letter_notes;
  if n >= 2000 then raise exception 'full'; end if;
  select count(*) into n from public.letter_notes where at > now() - interval '1 minute';
  if n >= 30 then raise exception 'busy'; end if;
  insert into public.letter_notes (block_id, name, body, about) values (v_id, v_name, v_body, v_by);
  return jsonb_build_object('ok', true);
end $$;

-- The comments on one block, oldest first.
create or replace function public.wiki_notes(p_block bigint) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'name', name, 'body', body, 'about', about,
           'at', floor(extract(epoch from at)), 'when', private.nz_label(at)) order by id), '[]'::jsonb)
    from public.letter_notes
   where block_id = p_block;
$$;


-- ---------------------------------------------------------------------
-- ADMIN: every function below checks the secret first
-- ---------------------------------------------------------------------
create or replace function public.admin_overview(p_secret text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_settings jsonb; v_content jsonb; v_counts jsonb; v_comments jsonb; v_history jsonb;
  v_deadline timestamptz;
begin
  perform private.require_admin(p_secret);

  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_settings from public.settings;
  v_deadline := private.deadline();
  v_settings := v_settings || jsonb_build_object(
    'field_programme',   private.field_mode('field_programme'),
    'field_endorsement', private.field_mode('field_endorsement'),
    'field_position',    private.field_mode('field_position'),
    'field_email',       private.field_mode('field_email'),
    'field_visa',        private.field_mode('field_visa'),
    'comments_mode',     case when coalesce(private.setting('comments_mode'),'') in ('off','approve','immediate') then private.setting('comments_mode') else 'off' end,
    'comments_in_report', case when coalesce(private.setting('comments_in_report'),'') = 'no' then 'no' else 'yes' end,
    'wiki_mode',         case when coalesce(private.setting('wiki_mode'),'') = 'locked' then 'locked' else 'open' end,
    'send_date',         coalesce(private.setting('send_date'), ''),
    'deadline_nz',       case when v_deadline is null then '' else private.nz_wall(v_deadline) end,
    'deadline_label',    case when v_deadline is null then null else private.nz_label(v_deadline) end);

  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_content from public.content;

  select jsonb_build_object(
      'total',       count(*) filter (where not replaced and not excluded and letter_version = (select version from public.letter where id = 1)),
      'rows',        count(*),
      'excluded',    count(*) filter (where excluded and not replaced),
      'replaced',    count(*) filter (where replaced),
      'programme',   count(*) filter (where programme is not null),
      'endorsement', count(*) filter (where endorsement is not null),
      'position',    count(*) filter (where teaching_position is not null),
      'email',       count(*) filter (where email is not null),
      'visa',        count(*) filter (where visa is not null),
      'visa_yes',    count(*) filter (where visa and not replaced and not excluded),
      'comments',    count(*) filter (where comment is not null),
      'pending',     count(*) filter (where comment_status = 'pending' and comment is not null and not replaced))
    into v_counts
    from public.signatures;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'name', name, 'programme', programme, 'endorsement', endorsement,
           'comment', comment, 'status', comment_status, 'when', private.nz_label(created_at),
           'excluded', excluded) order by created_at desc), '[]'::jsonb)
    into v_comments
    from public.signatures
   where comment is not null and not replaced;

  select coalesce(jsonb_agg(jsonb_build_object('at', private.nz_label(h.at), 'target', h.target, 'version', h.version) order by h.at desc), '[]'::jsonb)
    into v_history
    from (select * from public.history order by at desc limit 20) h;

  return jsonb_build_object(
    'settings', v_settings,
    'content',  v_content,
    'letter',   private.letter_counts(),
    'wiki',     jsonb_build_object(
                  'open',  private.wiki_is_open(),
                  'edits', (select count(*) from public.letter_edits where kind <> 'initial'),
                  'last',  (select jsonb_build_object('name', e.name, 'when', private.nz_label(e.at))
                              from public.letter_edits e where e.kind <> 'initial' order by e.id desc limit 1)),
    'counts',   v_counts,
    'comments', v_comments,
    'history',  v_history,
    'today_nz', private.nz_long_date(now()));
end $$;


create or replace function public.admin_save_intro(p_secret text, p_title text, p_intro text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_new jsonb;
begin
  perform private.require_admin(p_secret);
  if private.squish(p_title) = '' or length(p_title) > 200 then raise exception 'title'; end if;
  if length(coalesce(p_intro, '')) > 5000 then raise exception 'intro'; end if;

  select jsonb_build_object('title', max(value) filter (where key = 'title'),
                            'intro', max(value) filter (where key = 'intro'))
    into v_old from public.content where key in ('title','intro');
  v_new := jsonb_build_object('title', private.squish(p_title), 'intro', trim(replace(coalesce(p_intro,''), E'\r', '')));

  insert into public.content (key, value, updated_at)
  values ('title', v_new->>'title', now()), ('intro', v_new->>'intro', now())
  on conflict (key) do update set value = excluded.value, updated_at = now();

  perform private.record_history('intro', null, v_old::text, v_new::text);
  return jsonb_build_object('ok', true);
end $$;


drop function if exists public.admin_save_letter(text, text, text, boolean);
create or replace function public.admin_save_letter(p_secret text, p_summary text, p_letter text, p_bump boolean, p_rev int default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb; v_new jsonb; v_ver int; v_lines text[]; l text; n int := 0;
  v_summary text; v_letter text; v_cur text; v_rev int; v_after text;
begin
  perform private.require_admin(p_secret);
  select rev into v_rev from public.letter where id = 1 for update;

  v_summary := trim(replace(coalesce(p_summary, ''), E'\r', ''));
  v_lines := regexp_split_to_array(v_summary, E'\n');
  foreach l in array v_lines loop
    if trim(l) <> '' then
      n := n + 1;
      if length(l) > 160 then raise exception 'requests_line'; end if;
    end if;
  end loop;
  if n = 0 then raise exception 'requests_empty'; end if;
  if n > 3 then raise exception 'requests_lines'; end if;

  v_letter := array_to_string(private.split_blocks(p_letter), E'\n\n');
  if v_letter = '' or length(v_letter) > 20000 then raise exception 'letter'; end if;

  select jsonb_build_object('summary', max(value) filter (where key = 'summary'),
                            'letter',  max(value) filter (where key = 'letter'))
    into v_old from public.content where key in ('summary', 'letter');
  v_cur := v_old->>'letter';

  -- The letter can also change on the shared editing page. p_rev is the revision this
  -- admin page loaded; if the letter moved on since, refuse rather than overwrite those edits.
  if v_letter is distinct from v_cur then
    if p_rev is not null and p_rev <> v_rev then raise exception 'letter_changed'; end if;
    perform private.rebuild_blocks(v_letter, 'Organiser');
    v_after := private.sync_letter();
    insert into public.letter_edits (name, kind, label, old_body, new_body, letter_after)
    values ('Organiser', 'organiser', 'Whole letter', v_cur, v_after, v_after);
  end if;

  insert into public.content (key, value, updated_at) values ('summary', v_summary, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();

  if coalesce(p_bump, false) then
    update public.letter set version = version + 1, updated_at = now() where id = 1 returning version into v_ver;
  else
    update public.letter set updated_at = now() where id = 1 returning version into v_ver;
  end if;

  v_new := jsonb_build_object('summary', v_summary, 'letter', v_letter,
                              'change', case when coalesce(p_bump,false) then 'requests changed' else 'wording only' end);
  perform private.record_history('letter', v_ver, v_old::text, v_new::text);
  return jsonb_build_object('ok', true, 'version', v_ver, 'updated_label', private.nz_label(now()),
                            'rev', (select rev from public.letter where id = 1));
end $$;


create or replace function public.admin_save_settings(p_secret text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  k text; v text; v_old jsonb := '{}'::jsonb; v_new jsonb := '{}'::jsonb; v_ts timestamptz;
begin
  perform private.require_admin(p_secret);
  for k, v in select * from jsonb_each_text(coalesce(p, '{}'::jsonb)) loop
    if k in ('field_programme','field_endorsement','field_position','field_email') then
      if v not in ('off','optional','required') then raise exception 'setting:%', k; end if;
    elsif k = 'field_visa' then
      if v not in ('off','on') then raise exception 'setting:%', k; end if;
    elsif k = 'comments_mode' then
      if v not in ('off','approve','immediate') then raise exception 'setting:%', k; end if;
    elsif k = 'comments_in_report' then
      if v not in ('yes','no') then raise exception 'setting:%', k; end if;
    elsif k = 'wiki_mode' then
      if v not in ('open','locked') then raise exception 'setting:%', k; end if;
    elsif k = 'send_date' then
      v := private.squish(v);
      if length(v) > 100 then raise exception 'setting:send_date'; end if;
    elsif k = 'deadline_nz' then
      k := 'deadline';
      if coalesce(trim(v), '') = '' then
        v := '';
      else
        if trim(v) !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$' then raise exception 'setting:deadline'; end if;
        begin
          v_ts := (trim(v)::timestamp) at time zone 'Pacific/Auckland';
        exception when others then
          raise exception 'setting:deadline';
        end;
        v := v_ts::text;
      end if;
    else
      continue;
    end if;
    v_old := v_old || jsonb_build_object(k, (select value from public.settings where key = k));
    insert into public.settings (key, value) values (k, v)
    on conflict (key) do update set value = excluded.value;
    v_new := v_new || jsonb_build_object(k, v);
  end loop;
  perform private.record_history('settings', null, v_old::text, v_new::text);
  return jsonb_build_object('ok', true);
end $$;


create or replace function public.admin_delete_field_values(p_secret text, p_field text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  perform private.require_admin(p_secret);
  if    p_field = 'programme'   then update public.signatures set programme = null where programme is not null;
  elsif p_field = 'endorsement' then update public.signatures set endorsement = null where endorsement is not null;
  elsif p_field = 'position'    then update public.signatures set teaching_position = null where teaching_position is not null;
  elsif p_field = 'email'       then update public.signatures set email = null where email is not null;
  elsif p_field = 'visa'        then update public.signatures set visa = null where visa is not null;
  else raise exception 'field';
  end if;
  get diagnostics n = row_count;
  perform private.record_history('delete:' || p_field, null, n::text || ' values deleted', null);
  return jsonb_build_object('ok', true, 'deleted', n);
end $$;


create or replace function public.admin_set_comment(p_secret text, p_id bigint, p_action text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform private.require_admin(p_secret);
  if p_action = 'approve' then
    update public.signatures set comment_status = 'approved' where id = p_id and comment is not null;
  elsif p_action = 'delete' then
    update public.signatures set comment = null, comment_status = 'deleted' where id = p_id;
  else
    raise exception 'action';
  end if;
  if not found then raise exception 'not_found'; end if;
  perform private.record_history('comment:' || p_action, null, 'signature ' || p_id::text, null);
  return jsonb_build_object('ok', true);
end $$;


create or replace function public.admin_report(p_secret text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ver int; v_rows jsonb; v_earlier int; v_comments jsonb;
  v_visa_total int; v_first text; v_last text; v_count int;
begin
  perform private.require_admin(p_secret);
  select version into v_ver from public.letter where id = 1;

  -- only current entries on the current version: replaced, excluded and earlier-version rows are left out
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', s.name, 'programme', s.programme, 'endorsement', s.endorsement,
           'position', s.teaching_position,
           'signed', private.nz_date(s.created_at),
           'png', replace(encode(i.png, 'base64'), E'\n', '')) order by lower(s.name), s.created_at), '[]'::jsonb),
         count(*),
         count(*) filter (where s.visa),
         private.nz_date(min(s.created_at)), private.nz_date(max(s.created_at))
    into v_rows, v_count, v_visa_total, v_first, v_last
    from public.signatures s
    join public.signature_images i on i.signature_id = s.id
   where not s.replaced and not s.excluded and s.letter_version = v_ver;

  select count(*) into v_earlier
    from public.signatures s
   where not s.replaced and not s.excluded and s.letter_version is distinct from v_ver;

  if coalesce(private.setting('comments_in_report'), 'yes') <> 'no' and coalesce(private.setting('comments_mode'), 'off') <> 'off' then
    select coalesce(jsonb_agg(jsonb_build_object('programme', s.programme, 'endorsement', s.endorsement, 'comment', s.comment) order by s.created_at), '[]'::jsonb)
      into v_comments
      from public.signatures s
     where not s.replaced and not s.excluded and s.comment_status = 'approved' and coalesce(s.comment, '') <> ''
       and s.letter_version = v_ver;
  else
    v_comments := '[]'::jsonb;
  end if;

  return jsonb_build_object(
    'version', v_ver,
    'letter',  (select value from public.content where key = 'letter'),
    'count', v_count,
    'earlier', v_earlier,
    'first_signed', v_first,
    'last_signed', v_last,
    'visa_total', v_visa_total,
    'rows', v_rows,
    'comments', v_comments,
    'settings', jsonb_build_object(
      'field_programme',   private.field_mode('field_programme'),
      'field_endorsement', private.field_mode('field_endorsement'),
      'field_position',    private.field_mode('field_position'),
      'field_visa',        private.field_mode('field_visa')),
    'today_nz', private.nz_long_date(now()),
    'today_short', private.nz_date(now()));
end $$;


-- ---------------------------------------------------------------------
-- First run with the shared editing page: cut the current letter into
-- blocks and keep it as the first entry of the history ("Original text").
-- ---------------------------------------------------------------------
do $$
declare v text; v_at timestamptz;
begin
  if not exists (select 1 from public.letter_blocks) then
    select updated_at into v_at from public.letter where id = 1;
    perform private.rebuild_blocks((select value from public.content where key = 'letter'), null);
    v := private.sync_letter();
    -- the words did not change, so the "updated" time shown beside the version stays as it was
    update public.letter set updated_at = v_at where id = 1;
    if not exists (select 1 from public.letter_edits) then
      insert into public.letter_edits (name, kind, label, old_body, new_body, letter_after)
      values (null, 'initial', 'Original text', null, v, v);
    end if;
  end if;
end $$;


-- ---------------------------------------------------------------------
-- Who may call what. (Admin functions verify the secret themselves.)
-- ---------------------------------------------------------------------
revoke all on function public.public_state()                                        from public;
revoke all on function public.submit_signature(jsonb)                               from public;
revoke all on function public.admin_overview(text)                                  from public;
revoke all on function public.admin_save_intro(text, text, text)                    from public;
revoke all on function public.admin_save_letter(text, text, text, boolean, int)     from public;
revoke all on function public.admin_save_settings(text, jsonb)                      from public;
revoke all on function public.admin_delete_field_values(text, text)                 from public;
revoke all on function public.admin_set_comment(text, bigint, text)                 from public;
revoke all on function public.admin_report(text)                                    from public;
revoke all on function public.wiki_state(jsonb)                                     from public;
revoke all on function public.wiki_save(jsonb)                                      from public;
revoke all on function public.wiki_history()                                        from public;
revoke all on function public.wiki_edit(bigint)                                     from public;
revoke all on function public.wiki_restore(jsonb)                                   from public;
revoke all on function public.wiki_note(jsonb)                                      from public;
revoke all on function public.wiki_notes(bigint)                                    from public;

grant execute on function public.public_state()                                        to anon, authenticated, service_role;
grant execute on function public.submit_signature(jsonb)                               to anon, authenticated, service_role;
grant execute on function public.admin_overview(text)                                  to anon, authenticated, service_role;
grant execute on function public.admin_save_intro(text, text, text)                    to anon, authenticated, service_role;
grant execute on function public.admin_save_letter(text, text, text, boolean, int)     to anon, authenticated, service_role;
grant execute on function public.admin_save_settings(text, jsonb)                      to anon, authenticated, service_role;
grant execute on function public.admin_delete_field_values(text, text)                 to anon, authenticated, service_role;
grant execute on function public.admin_set_comment(text, bigint, text)                 to anon, authenticated, service_role;
grant execute on function public.admin_report(text)                                    to anon, authenticated, service_role;
grant execute on function public.wiki_state(jsonb)                                     to anon, authenticated, service_role;
grant execute on function public.wiki_save(jsonb)                                      to anon, authenticated, service_role;
grant execute on function public.wiki_history()                                        to anon, authenticated, service_role;
grant execute on function public.wiki_edit(bigint)                                     to anon, authenticated, service_role;
grant execute on function public.wiki_restore(jsonb)                                   to anon, authenticated, service_role;
grant execute on function public.wiki_note(jsonb)                                      to anon, authenticated, service_role;
grant execute on function public.wiki_notes(bigint)                                    to anon, authenticated, service_role;

-- make the API notice the new functions straight away
notify pgrst, 'reload schema';

-- Done. Open the site's admin page and log in with the secret from STEP 1.
