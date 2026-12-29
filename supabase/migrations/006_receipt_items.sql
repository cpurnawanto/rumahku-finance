-- RUMAHKU Finance: store itemized receipt breakdown on transactions.
-- Run in Supabase SQL Editor.

alter table public.transactions
  add column if not exists receipt_items jsonb not null default '[]'::jsonb;
