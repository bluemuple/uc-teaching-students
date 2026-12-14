-- =====================================================================
--  UC teaching students' request site  —  Supabase database setup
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
        from unnest(array['signatures','signature_images','content','orgs','settings','history']) as t
       where to_regclass('public.' || t) is not null
      union all
      select distinct 'function ' || n.nspname || '.' || p.proname
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'public' and p.proname in ('public_state','submit_signature','admin_overview','admin_save_intro',
                'admin_save_org','admin_save_settings','admin_delete_field_values','admin_set_comment','admin_report'))
          or (n.nspname = 'private' and p.proname in ('setting','field_mode','squish','nz_label','nz_date','nz_long_date',
                'nz_wall','deadline','require_admin','pick_option','record_history','org_counts'))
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
  org_uc            boolean not null default false,
  org_tc            boolean not null default false,
  uc_version        int,
  tc_version        int,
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

create table if not exists public.orgs (
  org        text primary key check (org in ('uc','tc')),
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

-- Lock everything down. No policies = nobody reaches the tables directly;
-- all access goes through the functions below.
alter table public.signatures       enable row level security;
alter table public.signature_images enable row level security;
alter table public.content          enable row level security;
alter table public.orgs             enable row level security;
alter table public.settings         enable row level security;
alter table public.history          enable row level security;
revoke all on table public.signatures, public.signature_images, public.content,
                    public.orgs, public.settings, public.history
  from anon, authenticated;
revoke all on sequence public.signatures_id_seq, public.history_id_seq from anon, authenticated;


-- ---------------------------------------------------------------------
-- Initial wording and settings (only inserted when missing)
-- ---------------------------------------------------------------------
insert into public.orgs (org) values ('uc'), ('tc') on conflict do nothing;

insert into public.settings (key, value) values
  ('field_programme',    'required'),
  ('field_endorsement',  'required'),
  ('field_position',     'optional'),
  ('field_email',        'off'),
  ('field_visa',         'off'),
  ('deadline',           ''),
  ('send_date',          ''),
  ('comments_mode',      'approve'),
  ('comments_in_report', 'yes')
on conflict do nothing;

insert into public.content (key, value) values
('title', $txt$A request from UC teaching students about teacher registration$txt$),
('intro', $txt$Master of Teaching and Learning (MTchgLn) students were told in mid-December that the UC letter we were given for teacher registration will no longer be accepted. Many of us start teaching in late January. This page gathers signatures for two respectful requests: one to the University of Canterbury and one to the Teaching Council. Graduate Diploma and Postgraduate Diploma students are welcome to sign in support.$txt$),

('uc_heading', $txt$University of Canterbury (Te Kaupeka Ako | Faculty of Education)$txt$),
('uc_requests', $txt$1. Ask the Teaching Council, at Faculty level, to honour the agreed process for the 2026 cohort.
2. Issue our Part I letter through My eQuals now.
3. If neither is possible, give every student with a job offer early TEPI615 results and a same-day eligibility to graduate letter.$txt$),
('uc_letter', $txt$To: Te Kaupeka Ako | Faculty of Education, University of Canterbury
Attention: Faculty leadership, the MTchgLn programme coordinators and the Academic Services Manager
{DATE}

Tēnā koutou,

We are students in UC's 2026 initial teacher education programmes. Those of us in the Master of Teaching and Learning (MTchgLn) are directly affected by the matter below, and the rest of us sign in support of our classmates.

First, thank you. We value a programme that prepares us to become registered teachers and to earn a master's degree within one year, and we appreciate the work staff have done since last Friday to raise this issue.

What has happened
- UC's letter of 8 December 2026 confirms that, under UC's agreement with the Teaching Council, students who complete Part I of the MTchgLn can apply for teacher registration.
- On 7 December the Council advised in writing that this letter could be provided with our applications. On 9 December a registration officer asked for a certified copy or a My eQuals link. On 11 December an applicant was told that only My eQuals is accepted, and UC was informed that the letter would not be accepted. On 14 December this was confirmed by email.
- Students at other providers do not appear to face this problem. We understand that AUT graduates were registered in late November on the basis of a completion letter sent as a PDF, and that the University of Waikato makes completion letters for the Master of Teaching and Learning available through My eQuals.
- MTchgLn results are released on 19 February 2027. Many of us start teaching in late January, and some of us need registration for a visa application.

What we respectfully ask of UC
1. Please ask the Teaching Council, formally and at Faculty level, to honour the agreed process for the 2026 cohort.
2. Please issue our Part I letter through My eQuals now, so that the Council can verify it in the form it asks for. UC already issues official letters through My eQuals.
3. If neither is possible, please extend the early release of TEPI615 results to every student with a job offer, and issue eligibility to graduate letters through My eQuals on the day results are released.

We know this change reached UC with very little notice. We are asking because UC is the party to the agreement and the voice the Council is most likely to hear. Thank you for your support.

Ngā mihi nui,
{N} students of the University of Canterbury (names and signatures follow)$txt$),

('tc_heading', $txt$Teaching Council of Aotearoa New Zealand (Registration Team)$txt$),
('tc_requests', $txt$1. Accept UC's Part I letter for the 2026 cohort, verified with UC, as provider letters from other institutions have been accepted this round.
2. If My eQuals is essential, confirm in writing that the letter will be accepted once UC issues it there.
3. Keep our applications open, finish all other checks now, and give all UC applicants one consistent written guide.$txt$),
('tc_letter', $txt$To: Te Ohu Rēhitatanga | Registration Team, Teaching Council of Aotearoa New Zealand
{DATE}

Tēnā koutou,

We are students in the University of Canterbury's 2026 initial teacher education programmes. Those of us in the Master of Teaching and Learning (MTchgLn) are directly affected by the matter below, and the rest of us sign in support of our classmates.

First, thank you for the information session you held for us on 5 November, and for your work to protect the integrity of teacher registration. We fully support careful verification.

What has happened
- UC's MTchgLn is completed in two parts. Under the agreement between UC and the Council, students who complete Part I, which is the coursework of the Postgraduate Diploma in Teaching and Learning, can apply for registration. UC confirmed this for each of us in a letter dated 8 December 2026.
- On 7 December your team advised in writing that this letter could be provided. On 9 December a registration officer asked for a certified copy or a My eQuals link. On 11 December an applicant was told that only My eQuals is accepted, and UC was informed that the letter would not be accepted. On 14 December this was confirmed by email.
- Your "Register to teach" web page lists written confirmation from the ITE provider as acceptable evidence. We understand that, in this same registration round, AUT graduates were registered within days on the basis of a completion letter from their provider, without My eQuals.
- Our final results are released on 19 February 2027. Many of us start teaching in late January, and some of us need registration for a visa application.

What we respectfully ask
1. Please accept UC's Part I letter for the 2026 cohort, as a certified copy or verified directly with UC, consistent with the provider letters accepted from other institutions this round. Please apply any new requirement from the 2027 cohort.
2. If My eQuals is essential, please confirm in writing that the same letter will be accepted once UC issues it through My eQuals.
3. Please keep our applications open, complete all other checks now, and give all UC applicants one consistent written guide.

We applied in good faith on the advice we were given, and our schools are counting on us for the start of Term 1. Thank you for considering this request.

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
  select to_char(ts at time zone 'Pacific/Auckland', 'FMDD Month YYYY')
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

create or replace function private.org_counts(p_org text) returns jsonb
language plpgsql stable as $$
declare
  v_ver int;
  v_cur int;
  v_old int;
  v_label text;
begin
  select version, private.nz_label(updated_at) into v_ver, v_label from public.orgs where org = p_org;
  select count(*) filter (where (case p_org when 'uc' then uc_version else tc_version end) = v_ver),
         count(*) filter (where (case p_org when 'uc' then uc_version else tc_version end) < v_ver)
    into v_cur, v_old
  from public.signatures
  where not replaced and not excluded
    and (case p_org when 'uc' then org_uc else org_tc end);
  return jsonb_build_object('version', v_ver, 'updated_label', v_label, 'current', v_cur, 'earlier', v_old);
end $$;


-- ---------------------------------------------------------------------
-- PUBLIC: what the sign-up page reads (no names, no images)
-- ---------------------------------------------------------------------
create or replace function public.public_state() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_content  jsonb;
  v_orgs     jsonb;
  v_comments jsonb;
  v_count    int;
  v_deadline timestamptz;
  v_mode     text;
begin
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_content from public.content;
  select coalesce(jsonb_object_agg(org, jsonb_build_object('version', version, 'updated_label', private.nz_label(updated_at))), '{}'::jsonb)
    into v_orgs from public.orgs;
  select count(*) into v_count from public.signatures where not replaced and not excluded;
  v_deadline := private.deadline();
  v_mode := coalesce(private.setting('comments_mode'), 'approve');
  if v_mode not in ('off','approve','immediate') then v_mode := 'approve'; end if;

  if v_mode = 'off' then
    v_comments := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'programme', programme, 'endorsement', endorsement,
             'comment', comment, 'when', private.nz_label(created_at)) order by created_at desc), '[]'::jsonb)
      into v_comments
      from public.signatures
     where not replaced and not excluded and comment_status = 'approved'
       and coalesce(comment, '') <> '';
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
    'orgs', v_orgs,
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
  v_org_uc boolean; v_org_tc boolean; v_png bytea; v_b64 text;
  v_uc_ver int; v_tc_ver int; v_id bigint; v_total int;
  m_email text; m_visa text; m_comments text;
  v_deadline timestamptz; v_w int; v_h int; v_old_comment text; v_old_status text;
begin
  if coalesce(p->>'website', '') <> '' then raise exception 'rejected'; end if;

  v_deadline := private.deadline();
  if v_deadline is not null and now() > v_deadline then raise exception 'closed'; end if;

  select count(*) into v_total from public.signatures;
  if v_total >= 5000 then raise exception 'full'; end if;

  if coalesce((p->>'consent')::boolean, false) is not true then raise exception 'consent'; end if;

  v_org_uc := coalesce((p->>'org_uc')::boolean, false);
  v_org_tc := coalesce((p->>'org_tc')::boolean, false);
  if not (v_org_uc or v_org_tc) then raise exception 'org'; end if;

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

  m_comments := coalesce(private.setting('comments_mode'), 'approve');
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

  if v_org_uc then select version into v_uc_ver from public.orgs where org = 'uc'; end if;
  if v_org_tc then select version into v_tc_ver from public.orgs where org = 'tc'; end if;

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
     org_uc, org_tc, uc_version, tc_version)
  values
    (v_name, v_key, v_programme, v_endorsement, v_position, v_email, v_visa, v_comment, v_comment_status,
     v_org_uc, v_org_tc, v_uc_ver, v_tc_ver)
  returning id into v_id;

  insert into public.signature_images (signature_id, png) values (v_id, v_png);

  return jsonb_build_object('ok', true, 'first_name', split_part(v_name, ' ', 1));
end $$;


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
    'comments_mode',     case when coalesce(private.setting('comments_mode'),'') in ('off','approve','immediate') then private.setting('comments_mode') else 'approve' end,
    'comments_in_report', case when coalesce(private.setting('comments_in_report'),'') = 'no' then 'no' else 'yes' end,
    'send_date',         coalesce(private.setting('send_date'), ''),
    'deadline_nz',       case when v_deadline is null then '' else private.nz_wall(v_deadline) end,
    'deadline_label',    case when v_deadline is null then null else private.nz_label(v_deadline) end);

  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_content from public.content;

  select jsonb_build_object(
      'total',       count(*) filter (where not replaced and not excluded),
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
    'orgs',     jsonb_build_object('uc', private.org_counts('uc'), 'tc', private.org_counts('tc')),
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


create or replace function public.admin_save_org(p_secret text, p_org text, p_heading text, p_requests text, p_letter text, p_bump boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb; v_new jsonb; v_ver int; v_lines text[]; l text; n int := 0;
  v_requests text; v_letter text;
begin
  perform private.require_admin(p_secret);
  if p_org not in ('uc','tc') then raise exception 'org'; end if;
  if private.squish(p_heading) = '' or length(p_heading) > 160 then raise exception 'heading'; end if;

  v_requests := trim(replace(coalesce(p_requests, ''), E'\r', ''));
  v_lines := regexp_split_to_array(v_requests, E'\n');
  foreach l in array v_lines loop
    if trim(l) <> '' then
      n := n + 1;
      if length(l) > 160 then raise exception 'requests_line'; end if;
    end if;
  end loop;
  if n = 0 then raise exception 'requests_empty'; end if;
  if n > 3 then raise exception 'requests_lines'; end if;

  v_letter := trim(replace(coalesce(p_letter, ''), E'\r', ''));
  if v_letter = '' or length(v_letter) > 20000 then raise exception 'letter'; end if;

  select jsonb_build_object('heading',  max(value) filter (where key = p_org || '_heading'),
                            'requests', max(value) filter (where key = p_org || '_requests'),
                            'letter',   max(value) filter (where key = p_org || '_letter'))
    into v_old from public.content
   where key in (p_org || '_heading', p_org || '_requests', p_org || '_letter');

  insert into public.content (key, value, updated_at) values
    (p_org || '_heading',  private.squish(p_heading), now()),
    (p_org || '_requests', v_requests, now()),
    (p_org || '_letter',   v_letter, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();

  if coalesce(p_bump, false) then
    update public.orgs set version = version + 1, updated_at = now() where org = p_org returning version into v_ver;
  else
    update public.orgs set updated_at = now() where org = p_org returning version into v_ver;
  end if;

  v_new := jsonb_build_object('heading', private.squish(p_heading), 'requests', v_requests, 'letter', v_letter,
                              'change', case when coalesce(p_bump,false) then 'requests changed' else 'wording only' end);
  perform private.record_history(p_org, v_ver, v_old::text, v_new::text);
  return jsonb_build_object('ok', true, 'version', v_ver, 'updated_label', private.nz_label(now()));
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


create or replace function public.admin_report(p_secret text, p_org text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ver int; v_rows jsonb; v_earlier int; v_comments jsonb; v_email_on boolean;
  v_visa_total int; v_first text; v_last text; v_count int;
begin
  perform private.require_admin(p_secret);
  if p_org not in ('uc','tc') then raise exception 'org'; end if;
  select version into v_ver from public.orgs where org = p_org;
  v_email_on := (p_org = 'uc' and private.field_mode('field_email') <> 'off');

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', s.name, 'programme', s.programme, 'endorsement', s.endorsement,
           'position', s.teaching_position,
           'email', case when v_email_on then s.email else null end,
           'signed', private.nz_date(s.created_at),
           'png', replace(encode(i.png, 'base64'), E'\n', '')) order by lower(s.name), s.created_at), '[]'::jsonb),
         count(*),
         count(*) filter (where s.visa),
         min(private.nz_date(s.created_at)) , max(private.nz_date(s.created_at))
    into v_rows, v_count, v_visa_total, v_first, v_last
    from public.signatures s
    join public.signature_images i on i.signature_id = s.id
   where not s.replaced and not s.excluded
     and ((p_org = 'uc' and s.org_uc and s.uc_version = v_ver)
       or (p_org = 'tc' and s.org_tc and s.tc_version = v_ver));

  -- min/max of a text date is not chronological; redo properly
  select private.nz_date(min(s.created_at)), private.nz_date(max(s.created_at))
    into v_first, v_last
    from public.signatures s
   where not s.replaced and not s.excluded
     and ((p_org = 'uc' and s.org_uc and s.uc_version = v_ver)
       or (p_org = 'tc' and s.org_tc and s.tc_version = v_ver));

  select count(*) into v_earlier
    from public.signatures s
   where not s.replaced and not s.excluded
     and ((p_org = 'uc' and s.org_uc and s.uc_version < v_ver)
       or (p_org = 'tc' and s.org_tc and s.tc_version < v_ver));

  if coalesce(private.setting('comments_in_report'), 'yes') <> 'no' and coalesce(private.setting('comments_mode'), 'approve') <> 'off' then
    select coalesce(jsonb_agg(jsonb_build_object('programme', s.programme, 'endorsement', s.endorsement, 'comment', s.comment) order by s.created_at), '[]'::jsonb)
      into v_comments
      from public.signatures s
     where not s.replaced and not s.excluded and s.comment_status = 'approved' and coalesce(s.comment, '') <> ''
       and ((p_org = 'uc' and s.org_uc and s.uc_version = v_ver)
         or (p_org = 'tc' and s.org_tc and s.tc_version = v_ver));
  else
    v_comments := '[]'::jsonb;
  end if;

  return jsonb_build_object(
    'org', p_org,
    'version', v_ver,
    'heading', (select value from public.content where key = p_org || '_heading'),
    'letter',  (select value from public.content where key = p_org || '_letter'),
    'count', v_count,
    'earlier', v_earlier,
    'first_signed', v_first,
    'last_signed', v_last,
    'visa_total', v_visa_total,
    'email_column', v_email_on,
    'rows', v_rows,
    'comments', v_comments,
    'settings', jsonb_build_object(
      'field_programme',   private.field_mode('field_programme'),
      'field_endorsement', private.field_mode('field_endorsement'),
      'field_position',    private.field_mode('field_position'),
      'field_email',       private.field_mode('field_email'),
      'field_visa',        private.field_mode('field_visa'),
      'send_date',         coalesce(private.setting('send_date'), '')),
    'today_nz', private.nz_long_date(now()));
end $$;


-- ---------------------------------------------------------------------
-- Who may call what. (Admin functions verify the secret themselves.)
-- ---------------------------------------------------------------------
revoke all on function public.public_state()                                        from public;
revoke all on function public.submit_signature(jsonb)                               from public;
revoke all on function public.admin_overview(text)                                  from public;
revoke all on function public.admin_save_intro(text, text, text)                    from public;
revoke all on function public.admin_save_org(text, text, text, text, text, boolean) from public;
revoke all on function public.admin_save_settings(text, jsonb)                      from public;
revoke all on function public.admin_delete_field_values(text, text)                 from public;
revoke all on function public.admin_set_comment(text, bigint, text)                 from public;
revoke all on function public.admin_report(text, text)                              from public;

grant execute on function public.public_state()                                        to anon, authenticated, service_role;
grant execute on function public.submit_signature(jsonb)                               to anon, authenticated, service_role;
grant execute on function public.admin_overview(text)                                  to anon, authenticated, service_role;
grant execute on function public.admin_save_intro(text, text, text)                    to anon, authenticated, service_role;
grant execute on function public.admin_save_org(text, text, text, text, text, boolean) to anon, authenticated, service_role;
grant execute on function public.admin_save_settings(text, jsonb)                      to anon, authenticated, service_role;
grant execute on function public.admin_delete_field_values(text, text)                 to anon, authenticated, service_role;
grant execute on function public.admin_set_comment(text, bigint, text)                 to anon, authenticated, service_role;
grant execute on function public.admin_report(text, text)                              to anon, authenticated, service_role;

-- Done. Open the site's admin page and log in with the secret from STEP 1.
