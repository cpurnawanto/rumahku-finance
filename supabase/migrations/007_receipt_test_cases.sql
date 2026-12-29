-- RUMAHKU Finance: store user-approved sanitized receipt corrections as evaluation test cases.
-- Run in Supabase SQL Editor.

create table if not exists public.receipt_test_cases (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  created_by uuid not null references public.profiles(id),
  extractor_used text not null,
  model_used text not null default '',
  raw_extracted jsonb not null,
  corrected_truth jsonb not null,
  arithmetic_valid boolean not null default false,
  notes text not null default '',
  created_at timestamptz not null default now()
);

alter table public.receipt_test_cases enable row level security;

create policy "members manage receipt test cases" on public.receipt_test_cases
for all using (public.is_household_member(household_id))
with check (
  public.is_household_member(household_id)
  and created_by = auth.uid()
);

grant select, insert, delete on public.receipt_test_cases to authenticated;
