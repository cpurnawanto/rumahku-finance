-- RUMAHKU Finance: event-based annual saving usage items (e.g. Aqiqah, Liburan ke Jawa).
-- Run in Supabase SQL Editor.

create table if not exists public.annual_saving_uses (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  title text not null,
  target_date date not null,
  amount bigint not null check (amount > 0),
  notes text not null default '',
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists annual_saving_uses_household_date_idx
  on public.annual_saving_uses(household_id, target_date)
  where deleted_at is null;

alter table public.annual_saving_uses enable row level security;

create policy "members manage annual saving uses" on public.annual_saving_uses
for all using (public.is_household_member(household_id))
with check (public.is_household_member(household_id));

grant select, insert, update, delete on public.annual_saving_uses to authenticated;

create trigger annual_saving_uses_set_updated_at
before update on public.annual_saving_uses
for each row execute function public.set_updated_at();
