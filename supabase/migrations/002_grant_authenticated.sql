-- RUMAHKU Finance: table-level privileges for authenticated users (RLS still enforces household isolation).
-- Run in Supabase SQL Editor.

grant usage on schema public to anon, authenticated;

grant select on public.households to authenticated;
grant select, update on public.profiles to authenticated;
grant select on public.household_members to authenticated;

grant select, insert, update, delete on public.categories to authenticated;
grant select, insert, update, delete on public.budgets to authenticated;
grant select, insert, update, delete on public.transactions to authenticated;
grant select, insert, update, delete on public.monthly_balances to authenticated;

grant select on public.audit_logs to authenticated;

grant execute on function public.is_household_member(uuid) to authenticated;
