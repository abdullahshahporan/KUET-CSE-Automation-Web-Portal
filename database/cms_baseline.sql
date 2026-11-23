-- Fresh-install baseline for the separate public-content CMS project.
begin;

create table if not exists public.cms_hero_slides (
  id uuid primary key default gen_random_uuid(), image_path text not null,
  title text, subtitle text, cta_text text, cta_link text,
  display_order integer not null default 0, is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.cms_department_info (
  id uuid primary key default gen_random_uuid(), key text not null unique,
  value text, value_type text not null default 'text', updated_at timestamptz not null default now()
);
create table if not exists public.cms_hod_message (
  id uuid primary key default gen_random_uuid(), name text not null,
  designation text not null, photo_path text, message text not null,
  tenure_start date, tenure_end date, is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.cms_stats (
  id uuid primary key default gen_random_uuid(), label text not null, value text not null,
  icon text, display_order integer not null default 0, is_active boolean not null default true,
  updated_at timestamptz not null default now()
);
create table if not exists public.cms_news_events (
  id uuid primary key default gen_random_uuid(), title text not null, slug text unique,
  excerpt text, body text, image_path text, category text not null default 'NEWS',
  is_featured boolean not null default false, published_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.cms_research_highlights (
  id uuid primary key default gen_random_uuid(), title text not null, description text,
  image_path text, category text not null default 'PUBLICATION', external_link text,
  display_order integer not null default 0, is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.cms_lab_facilities (
  id uuid primary key default gen_random_uuid(), name text not null, description text,
  image_path text, room_number text, equipment jsonb default '[]'::jsonb,
  display_order integer not null default 0, is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.cms_clubs_activities (
  id uuid primary key default gen_random_uuid(), name text not null, description text,
  logo_path text, external_link text, display_order integer not null default 0,
  is_active boolean not null default true, created_at timestamptz not null default now()
);
create table if not exists public.cms_gallery (
  id uuid primary key default gen_random_uuid(), image_path text not null, caption text,
  category text not null default 'GENERAL', display_order integer not null default 0,
  is_active boolean not null default true, created_at timestamptz not null default now()
);
create table if not exists public.cms_navigation_links (
  id uuid primary key default gen_random_uuid(), label text not null, url text not null,
  section text not null check(section in ('NAVBAR','QUICK_NAV','FOOTER_ACADEMICS',
    'FOOTER_RESEARCH','FOOTER_ABOUT','FOOTER_QUICK_LINKS','SOCIAL')),
  icon text, display_order integer not null default 0, is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.cms_page_sections (
  id uuid primary key default gen_random_uuid(), section_key text not null unique,
  title text, subtitle text, is_visible boolean not null default true,
  display_order integer not null default 0, updated_at timestamptz not null default now()
);
create table if not exists public.cms_programs (
  id uuid primary key default gen_random_uuid(), name text not null, short_name text,
  degree_type text not null, description text, duration text, total_credits numeric,
  is_active boolean not null default true, display_order integer not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.cms_tv_announcements (
  id uuid primary key default gen_random_uuid(), title text not null,
  content text not null default '', type text not null default 'notice', course_code text,
  priority text not null default 'medium', scheduled_date date,
  is_active boolean not null default true, created_by text not null default 'Admin',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  target text not null default 'all'
);
create table if not exists public.cms_tv_ticker (
  id uuid primary key default gen_random_uuid(), label text not null default 'SPECIAL UPDATE',
  text text not null, type text not null default 'notice', course_code text,
  announcement_id uuid references public.cms_tv_announcements(id) on delete set null,
  is_active boolean not null default true, sort_order integer not null default 0,
  created_at timestamptz not null default now(), target text not null default 'all'
);
create table if not exists public.cms_tv_settings (
  id uuid primary key default gen_random_uuid(), key text not null unique,
  value text not null default '', updated_at timestamptz not null default now()
);
create table if not exists public.cms_tv_events (
  id uuid primary key default gen_random_uuid(), title text not null, subtitle text,
  description text, image_url text, speaker_name text, speaker_image_url text,
  event_date date, event_time text, location text, badge_text text,
  is_active boolean not null default true, display_order integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  target text not null default 'all'
);
create table if not exists public.cms_tv_devices (
  id uuid primary key default gen_random_uuid(), name text not null unique,
  label text, location text, is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  show_room_schedule boolean not null default true
);

commit;
