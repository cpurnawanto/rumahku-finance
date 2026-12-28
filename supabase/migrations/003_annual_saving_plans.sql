-- RUMAHKU Finance: annual saving & usage plan per month (0 = opening savings balance for the year, 1..12 = Jan..Dec).
-- Run in Supabase SQL Editor.

create table if not exists public.annual_saving_plans (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  year integer not null check (year between 2020 and 2100),
  month integer not null check (month between 0 and 12),
  planned_save bigint not null default 0 check (planned_save >= 0),
  planned_use bigint not null default 0 check (planned_use >= 0),
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, year, month)
);

alter table public.annual_saving_plans enable row level security;

create policy "members manage annual saving plans" on public.annual_saving_plans
for all using (public.is_household_member(household_id))
with check (public.is_household_member(household_id));

grant select, insert, update, delete on public.annual_saving_plans to authenticated;

create trigger annual_saving_plans_set_updated_at
before update on public.annual_saving_plans
for each row execute function public.set_updated_at();
