-- RUMAHKU Finance: Clear December 2026 transactions and import exact December 2026 dataset.
-- Run in Supabase SQL Editor.

-- Allow SQL Editor migrations/cleanups where auth.uid() is null by falling back to created_by.
create or replace function public.log_transaction_change()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_actor uuid;
begin
  if TG_OP = 'DELETE' then
    v_actor := coalesce(auth.uid(), old.created_by);
    if v_actor is not null then
      insert into public.audit_logs(household_id, transaction_id, actor_id, action, before_data)
      values (old.household_id, old.id, v_actor, 'delete', to_jsonb(old));
    end if;
    return old;
  elsif TG_OP = 'UPDATE' then
    v_actor := coalesce(auth.uid(), new.created_by, old.created_by);
    insert into public.audit_logs(household_id, transaction_id, actor_id, action, before_data, after_data)
    values (new.household_id, new.id, v_actor, 'update', to_jsonb(old), to_jsonb(new));
    return new;
  else
    v_actor := coalesce(auth.uid(), new.created_by);
    insert into public.audit_logs(household_id, transaction_id, actor_id, action, after_data)
    values (new.household_id, new.id, v_actor, 'insert', to_jsonb(new));
    return new;
  end if;
end;
$$;

do $$
declare
  v_household_id uuid;
  v_candra_id uuid;
  v_bila_id uuid;
  v_inserted integer;
begin
  select id into v_household_id from public.households order by created_at asc limit 1;
  if v_household_id is null then raise exception 'Household tidak ditemukan'; end if;

  select hm.user_id into v_candra_id
  from public.household_members hm
  join public.profiles p on p.id = hm.user_id
  where hm.household_id = v_household_id
    and (p.display_name ilike '%candra%' or hm.role = 'owner')
  order by case when p.display_name ilike '%candra%' then 0 else 1 end
  limit 1;

  select hm.user_id into v_bila_id
  from public.household_members hm
  join public.profiles p on p.id = hm.user_id
  where hm.household_id = v_household_id
    and (p.display_name ilike '%bila%' or hm.user_id <> v_candra_id)
  order by case when p.display_name ilike '%bila%' then 0 else 1 end
  limit 1;

  if v_bila_id is null then v_bila_id := v_candra_id; end if;
  if v_candra_id is null then raise exception 'User Candra/Owner tidak ditemukan di household_members'; end if;

  -- 1. Pastikan saldo awal Desember 2026 tersedia
  insert into public.monthly_balances (household_id, month, opening_balance)
  values (v_household_id, '2026-12-01', 5300000)
  on conflict (household_id, month) do nothing;

  -- 2. Pastikan seluruh kategori asli Desember 2026 tersedia
  insert into public.categories (household_id, name, type, is_active, sort_order)
  values
    (v_household_id, 'Sedekah', 'expense', true, 1),
    (v_household_id, 'Arisan', 'expense', true, 2),
    (v_household_id, 'Food', 'expense', true, 3),
    (v_household_id, 'Buah', 'expense', true, 4),
    (v_household_id, 'Jajan', 'expense', true, 5),
    (v_household_id, 'ponti', 'expense', true, 6),
    (v_household_id, 'Transportation', 'expense', true, 7),
    (v_household_id, 'Home', 'expense', true, 8),
    (v_household_id, 'Hiburan&olahraga', 'expense', true, 9),
    (v_household_id, 'Gift', 'expense', true, 10),
    (v_household_id, 'Personal', 'expense', true, 11),
    (v_household_id, 'PKRT', 'expense', true, 12),
    (v_household_id, 'KPR', 'expense', true, 13),
    (v_household_id, 'biaya administrasi', 'expense', true, 14),
    (v_household_id, 'Savings', 'expense', true, 15),
    (v_household_id, 'Perawatan Kendaraan', 'expense', true, 16),
    (v_household_id, 'Lainnya', 'expense', true, 17),
    (v_household_id, 'Internet', 'expense', true, 18),
    (v_household_id, 'Health/medical', 'expense', true, 19),
    (v_household_id, 'Gaji Induk candra', 'income', true, 1),
    (v_household_id, 'gaji induk bila', 'income', true, 2),
    (v_household_id, 'Uang Makan candra', 'income', true, 3),
    (v_household_id, 'uang makan bila', 'income', true, 4),
    (v_household_id, 'saving', 'income', true, 5),
    (v_household_id, 'tukin bila', 'income', true, 6),
    (v_household_id, 'Tukin candra', 'income', true, 7),
    (v_household_id, 'honor pengadaan candra', 'income', true, 8),
    (v_household_id, 'Lainnya', 'income', true, 9),
    (v_household_id, 'honor ppabp bila', 'income', true, 10),
    (v_household_id, 'lembur bila', 'income', true, 11)
  on conflict (household_id, type, name) do update set is_active = true;

  -- 3. Kosongkan seluruh transaksi Desember 2026
  delete from public.transactions
  where household_id = v_household_id
    and transaction_date >= '2026-12-01'
    and transaction_date < '2027-01-01';

  -- 4. Masukkan 191 pengeluaran + 18 pemasukan (209 total)
  insert into public.transactions (
    household_id, type, amount, transaction_date, category_id, description, paid_by, created_by
  )
  select
    v_household_id,
    v.tx_type::public.transaction_type,
    v.amount,
    v.tx_date::date,
    c.id,
    v.description,
    case when v.payer = 'bila' then v_bila_id else v_candra_id end,
    v_candra_id
  from (values
    ('expense', 200000::bigint, '2026-12-01', 'Sedekah', 'Ipul', 'candra'),
    ('expense', 300000::bigint, '2026-12-01', 'Sedekah', 'Mba beta', 'candra'),
    ('expense', 1000000::bigint, '2026-12-01', 'Sedekah', 'Ayah', 'bila'),
    ('expense', 500000::bigint, '2026-12-01', 'Arisan', 'Arisan', 'bila'),
    ('expense', 36000::bigint, '2026-12-01', 'Food', 'Sarapan nasi bakar cumi', 'candra'),
    ('expense', 90000::bigint, '2026-12-01', 'Food', 'Makan siang ramen', 'candra'),
    ('expense', 99000::bigint, '2026-12-01', 'Food', 'Makan malam kdh', 'candra'),
    ('expense', 20000::bigint, '2026-12-01', 'Buah', 'Buah', 'candra'),
    ('expense', 10000::bigint, '2026-12-02', 'Food', 'Sarapan bubur', 'candra'),
    ('expense', 15000::bigint, '2026-12-02', 'Food', 'Sarapan gado gado', 'candra'),
    ('expense', 90000::bigint, '2026-12-02', 'Food', 'Makan siang ramen', 'candra'),
    ('expense', 16900::bigint, '2026-12-02', 'Jajan', 'Momoyo', 'bila'),
    ('expense', 145000::bigint, '2026-12-02', 'ponti', 'Penginapan ponti', 'bila'),
    ('expense', 53000::bigint, '2026-12-02', 'Transportation', 'Bensin', 'candra'),
    ('expense', 92000::bigint, '2026-12-02', 'Food', 'Makan malam selera food', 'candra'),
    ('expense', 30000::bigint, '2026-12-03', 'Food', 'Sarapan nasi bakar ayam', 'candra'),
    ('expense', 61000::bigint, '2026-12-03', 'Food', 'Makan siang geprek bandara', 'candra'),
    ('expense', 2000000::bigint, '2026-12-03', 'Sedekah', 'Abal', 'bila'),
    ('expense', 200000::bigint, '2026-12-03', 'Home', 'Voucher listrik', 'candra'),
    ('expense', 117600::bigint, '2026-12-03', 'Home', 'Pdam', 'candra'),
    ('expense', 300000::bigint, '2026-12-03', 'Sedekah', 'Sedekah hafid', 'candra'),
    ('expense', 70000::bigint, '2026-12-03', 'Food', 'Makan malam bakso rifaza', 'candra'),
    ('expense', 20000::bigint, '2026-12-03', 'Jajan', 'jajan jasuke', 'candra'),
    ('expense', 10000::bigint, '2026-12-03', 'Food', 'sampo sachet', 'candra'),
    ('expense', 49800::bigint, '2026-12-03', 'Food', 'air botol 1 kardus', 'candra'),
    ('expense', 682760::bigint, '2026-12-04', 'Hiburan&olahraga', 'tiket konser tulus', 'bila'),
    ('expense', 16000::bigint, '2026-12-04', 'Food', 'sarapan nasi goreng cumi', 'candra'),
    ('expense', 15000::bigint, '2026-12-04', 'Food', 'sarapan nasi kuning ayam', 'candra'),
    ('expense', 56000::bigint, '2026-12-04', 'Food', 'Makan siang minang jaya', 'candra'),
    ('expense', 35000::bigint, '2026-12-04', 'Food', 'Bubur dan mie tiaw dyan', 'candra'),
    ('expense', 12500::bigint, '2026-12-04', 'Jajan', 'Risol', 'candra'),
    ('expense', 50000::bigint, '2026-12-04', 'Buah', 'Buah dan salad', 'candra'),
    ('expense', 12000::bigint, '2026-12-04', 'Food', 'Galon', 'candra'),
    ('expense', 1000000::bigint, '2026-12-04', 'Gift', 'kado bang can', 'bila'),
    ('expense', 56500::bigint, '2026-12-05', 'Food', 'Belanja ayam asem-asem dan bumbunya', 'candra'),
    ('expense', 178000::bigint, '2026-12-05', 'Food', 'Lovis', 'candra'),
    ('expense', 50000::bigint, '2026-12-05', 'Personal', 'icloud', 'bila'),
    ('expense', 213675::bigint, '2026-12-05', 'Home', 'wifi', 'candra'),
    ('expense', 31000::bigint, '2026-12-06', 'Food', 'sarapan dyan', 'candra'),
    ('expense', 31000::bigint, '2026-12-06', 'Buah', 'Buah potong dan ubi Cilembu', 'candra'),
    ('expense', 84326::bigint, '2026-12-06', 'Gift', 'Matras yoga', 'candra'),
    ('expense', 20000::bigint, '2026-12-07', 'Food', 'Bubur ayam', 'candra'),
    ('expense', 90000::bigint, '2026-12-07', 'Food', 'Ramen mie n you', 'candra'),
    ('expense', 23000::bigint, '2026-12-07', 'Food', 'Bumbu-bumbu', 'candra'),
    ('expense', 10000::bigint, '2026-12-07', 'Jajan', 'Kue putu', 'candra'),
    ('expense', 12000::bigint, '2026-12-07', 'Food', 'Minyak goreng', 'candra'),
    ('expense', 5000::bigint, '2026-12-07', 'PKRT', 'Spons cuci piring', 'candra'),
    ('expense', 40000::bigint, '2026-12-07', 'PKRT', 'Sikat gigi', 'candra'),
    ('expense', 112000::bigint, '2026-12-07', 'Sedekah', 'Minyak goreng dan telur sumbang DWP', 'candra'),
    ('expense', 17000::bigint, '2026-12-07', 'Jajan', 'Es buah cincau dan putih es', 'candra'),
    ('expense', 2000::bigint, '2026-12-07', 'Transportation', 'Parkir MB', 'candra'),
    ('expense', 2820000::bigint, '2026-12-07', 'KPR', 'kpr', 'bila'),
    ('expense', 2500::bigint, '2026-12-07', 'biaya administrasi', 'admin', 'bila'),
    ('expense', 2200000::bigint, '2026-12-07', 'Savings', 'Tabungan bila', 'bila'),
    ('expense', 5010000::bigint, '2026-12-07', 'Savings', 'Tabungan candra', 'candra'),
    ('expense', 700000::bigint, '2026-12-07', 'Savings', 'Tabungan bila', 'bila'),
    ('expense', 50000::bigint, '2026-12-08', 'Transportation', 'Pertamax spbu', 'candra'),
    ('expense', 40000::bigint, '2026-12-08', 'Food', 'Sayur dan lauk dapur umak', 'candra'),
    ('expense', 29500::bigint, '2026-12-08', 'Food', 'Bumbu dan bahan sop', 'candra'),
    ('expense', 15000::bigint, '2026-12-08', 'Food', 'Bakso kanzler', 'candra'),
    ('expense', 1000::bigint, '2026-12-08', 'Food', 'Seledri', 'candra'),
    ('expense', 32000::bigint, '2026-12-08', 'Food', 'Telur ayam', 'candra'),
    ('expense', 29900::bigint, '2026-12-08', 'PKRT', 'Pembersih noda membandel', 'bila'),
    ('expense', 3500::bigint, '2026-12-09', 'Food', 'indomie', 'bila'),
    ('expense', 45000::bigint, '2026-12-09', 'Food', 'bakso siyos', 'bila'),
    ('expense', 33000::bigint, '2026-12-09', 'Jajan', 'Pisang goreng nordu', 'candra'),
    ('expense', 57800::bigint, '2026-12-09', 'Food', 'belanja masak di MB', 'candra'),
    ('expense', 4000::bigint, '2026-12-09', 'Transportation', 'parkir nordu dan mb', 'candra'),
    ('expense', 20000::bigint, '2026-12-10', 'Food', 'sarapan bubur', 'candra'),
    ('expense', 32000::bigint, '2026-12-10', 'Food', 'beli lauk mb', 'candra'),
    ('expense', 300000::bigint, '2026-12-10', 'Personal', 'bayar upah jait baju', 'bila'),
    ('expense', 1000::bigint, '2026-12-10', 'Food', 'jeruk sambal', 'candra'),
    ('expense', 26000::bigint, '2026-12-10', 'Jajan', 'jus alpukat', 'candra'),
    ('expense', 2000::bigint, '2026-12-10', 'Transportation', 'parkir', 'candra'),
    ('expense', 33000::bigint, '2026-12-11', 'Food', 'sarapan', 'candra'),
    ('expense', 5000::bigint, '2026-12-11', 'Jajan', 'fruit tea', 'candra'),
    ('expense', 40000::bigint, '2026-12-11', 'Food', 'makan siang aloha', 'candra'),
    ('expense', 200000::bigint, '2026-12-11', 'ponti', 'bis ke ponti (acara uti)', 'bila'),
    ('expense', 2500::bigint, '2026-12-12', 'biaya administrasi', 'admin tf', 'bila'),
    ('expense', 20000::bigint, '2026-12-12', 'Food', 'Sarapan nasi pecel', 'candra'),
    ('expense', 45000::bigint, '2026-12-12', 'Perawatan Kendaraan', 'Ganti ban', 'candra'),
    ('expense', 30000::bigint, '2026-12-12', 'Food', 'Mie aceh', 'candra'),
    ('expense', 10000::bigint, '2026-12-12', 'ponti', 'es jeruk', 'bila'),
    ('expense', 2000::bigint, '2026-12-12', 'ponti', 'parkir tumbuh', 'bila'),
    ('expense', 20000::bigint, '2026-12-12', 'ponti', 'burgo', 'bila'),
    ('expense', 28000::bigint, '2026-12-12', 'ponti', 'strawberry latte', 'bila'),
    ('expense', 24000::bigint, '2026-12-12', 'ponti', 'bensin', 'bila'),
    ('expense', 260000::bigint, '2026-12-12', 'Gift', 'kado uti', 'bila'),
    ('expense', 201000::bigint, '2026-12-12', 'Personal', 'celana hamil', 'bila'),
    ('expense', 196000::bigint, '2026-12-12', 'ponti', 'kfc', 'bila'),
    ('expense', 81750::bigint, '2026-12-12', 'ponti', 'liptint', 'bila'),
    ('expense', 1000::bigint, '2026-12-12', 'ponti', 'admin', 'bila'),
    ('expense', 100000::bigint, '2026-12-12', 'ponti', 'listrik rumah ponti', 'candra'),
    ('expense', 106700::bigint, '2026-12-12', 'ponti', 'kopi deal', 'bila'),
    ('expense', 204000::bigint, '2026-12-12', 'Gift', 'pengeluaran bridal shower', 'bila'),
    ('expense', 20000::bigint, '2026-12-13', 'Food', 'Ayam geprek bandara', 'candra'),
    ('expense', 5000::bigint, '2026-12-13', 'Jajan', 'Cilok ayam', 'candra'),
    ('expense', 15000::bigint, '2026-12-13', 'Food', 'kebab', 'candra'),
    ('expense', 25000::bigint, '2026-12-13', 'Jajan', 'dimsum', 'candra'),
    ('expense', 45000::bigint, '2026-12-13', 'ponti', 'jajan di sosok', 'bila'),
    ('expense', 200000::bigint, '2026-12-13', 'ponti', 'bis', 'bila'),
    ('expense', 49000::bigint, '2026-12-13', 'ponti', 'gocar ke bis', 'bila'),
    ('expense', 400000::bigint, '2026-12-13', 'ponti', 'mua', 'bila'),
    ('expense', 19500::bigint, '2026-12-13', 'ponti', 'gocar ke maestro', 'bila'),
    ('expense', 28000::bigint, '2026-12-13', 'ponti', 'sarapan tanabar', 'bila'),
    ('expense', 20000::bigint, '2026-12-14', 'Food', 'Sarapan Bubur', 'candra'),
    ('expense', 36000::bigint, '2026-12-14', 'Food', 'Soto Sunarto', 'candra'),
    ('expense', 55000::bigint, '2026-12-14', 'Food', 'Cumi goreng tepung dan ayam goreng', 'candra'),
    ('expense', 15000::bigint, '2026-12-14', 'Jajan', 'jajan sempol', 'candra'),
    ('expense', 30000::bigint, '2026-12-15', 'Food', 'Gado-gado', 'candra'),
    ('expense', 50000::bigint, '2026-12-15', 'Transportation', 'Pertamax SPBU', 'candra'),
    ('expense', 3500::bigint, '2026-12-15', 'Food', 'indomie', 'candra'),
    ('expense', 41000::bigint, '2026-12-15', 'Food', 'makan malam bakso', 'candra'),
    ('expense', 67000::bigint, '2026-12-15', 'Food', 'makan siang satria', 'candra'),
    ('expense', 44000::bigint, '2026-12-15', 'Jajan', 'jajan jus dan es teler cafe toegoe', 'candra'),
    ('expense', 55000::bigint, '2026-12-16', 'Food', 'makan malam cak mif', 'candra'),
    ('expense', 35000::bigint, '2026-12-16', 'Food', 'makan siang mie n you', 'candra'),
    ('expense', 15000::bigint, '2026-12-16', 'Jajan', 'jajan kerupuk basah', 'candra'),
    ('expense', 31000::bigint, '2026-12-16', 'Food', 'sarapan nasi bakar', 'candra'),
    ('expense', 10000::bigint, '2026-12-16', 'Food', 'sarapan bubur dyan', 'candra'),
    ('expense', 40000::bigint, '2026-12-16', 'PKRT', 'Sabun dan pewangi pakaian', 'candra'),
    ('expense', 2000::bigint, '2026-12-16', 'Sedekah', 'Kasih pengamen', 'candra'),
    ('expense', 300000::bigint, '2026-12-16', 'Lainnya', 'Uang makan januari', 'bila'),
    ('expense', 28000::bigint, '2026-12-16', 'Food', 'beli galon', 'candra'),
    ('expense', 10000::bigint, '2026-12-17', 'Jajan', 'sosis solo', 'bila'),
    ('expense', 10000::bigint, '2026-12-17', 'Food', 'orek tempe', 'candra'),
    ('expense', 40000::bigint, '2026-12-17', 'Home', 'setrika', 'candra'),
    ('expense', 82000::bigint, '2026-12-17', 'Food', 'Makan malam selera food', 'candra'),
    ('expense', 14000::bigint, '2026-12-18', 'Food', 'Sarapan Dyan', 'candra'),
    ('expense', 10000::bigint, '2026-12-18', 'Food', 'Sarapan biru', 'candra'),
    ('expense', 30000::bigint, '2026-12-18', 'Food', 'Beli sayur dapuk umak', 'candra'),
    ('expense', 116500::bigint, '2026-12-18', 'Food', 'Makan malam kopikoe', 'candra'),
    ('expense', 24000::bigint, '2026-12-18', 'Buah', 'Buah', 'candra'),
    ('expense', 50000::bigint, '2026-12-18', 'Personal', 'Keychain kak hotma', 'candra'),
    ('expense', 75000::bigint, '2026-12-19', 'Food', 'Makan malam cak mif', 'candra'),
    ('expense', 20000::bigint, '2026-12-19', 'Jajan', 'Ubi cilembu', 'candra'),
    ('expense', 71500::bigint, '2026-12-19', 'Food', 'makan siang KDH', 'candra'),
    ('expense', 42000::bigint, '2026-12-19', 'Food', 'Sarapan mie dyan', 'candra'),
    ('expense', 50000::bigint, '2026-12-19', 'Home', 'listrik', 'candra'),
    ('expense', 65000::bigint, '2026-12-19', 'Internet', 'Internet by.u', 'candra'),
    ('expense', 33000::bigint, '2026-12-20', 'Jajan', 'Ube matcha lokale', 'candra'),
    ('expense', 26000::bigint, '2026-12-20', 'Jajan', 'Donat jajanan raafanda', 'candra'),
    ('expense', 41000::bigint, '2026-12-20', 'Food', 'Sarapan soto sunarto', 'candra'),
    ('expense', 40000::bigint, '2026-12-20', 'Personal', 'Potong rambut candra', 'candra'),
    ('expense', 55000::bigint, '2026-12-20', 'Food', 'makan siang geprek bandara', 'candra'),
    ('expense', 41000::bigint, '2026-12-20', 'Food', 'makan malam sushi', 'candra'),
    ('expense', 28000::bigint, '2026-12-20', 'Home', 'Gas 3kg', 'candra'),
    ('expense', 14500::bigint, '2026-12-20', 'Food', 'Telur ayam dan cabe rawit', 'candra'),
    ('expense', 35000::bigint, '2026-12-21', 'Food', 'sarapan bubur naskun', 'candra'),
    ('expense', 28000::bigint, '2026-12-21', 'Transportation', 'Pertalite eceran', 'candra'),
    ('expense', 20000::bigint, '2026-12-21', 'Food', 'Ketoprak', 'candra'),
    ('expense', 77000::bigint, '2026-12-21', 'Food', 'Pempek', 'candra'),
    ('expense', 46000::bigint, '2026-12-22', 'Food', 'siyos', 'candra'),
    ('expense', 25000::bigint, '2026-12-22', 'Jajan', 'sosis solo', 'bila'),
    ('expense', 20000::bigint, '2026-12-22', 'Food', 'sarapan bubur naskun', 'candra'),
    ('expense', 35520::bigint, '2026-12-22', 'Personal', 'google drive', 'bila'),
    ('expense', 30000::bigint, '2026-12-22', 'Jajan', 'mixue', 'candra'),
    ('expense', 2000::bigint, '2026-12-22', 'Transportation', 'parkir', 'candra'),
    ('expense', 30000::bigint, '2026-12-23', 'Food', 'Makan siang TB', 'candra'),
    ('expense', 31000::bigint, '2026-12-23', 'Jajan', 'Roti kaisar', 'candra'),
    ('expense', 20000::bigint, '2026-12-23', 'Buah', 'buah potong', 'candra'),
    ('expense', 7800::bigint, '2026-12-23', 'Food', 'Indomie goreng', 'candra'),
    ('expense', 21500::bigint, '2026-12-23', 'Home', 'Listrik', 'candra'),
    ('expense', 68000::bigint, '2026-12-23', 'Food', 'Sop daging sapi', 'candra'),
    ('expense', 20000::bigint, '2026-12-24', 'Food', 'Bubur Dyan', 'candra'),
    ('expense', 75000::bigint, '2026-12-24', 'Food', 'Naspad Talago', 'candra'),
    ('expense', 5000::bigint, '2026-12-24', 'Jajan', 'Roti bakar mini', 'candra'),
    ('expense', 49000::bigint, '2026-12-24', 'Health/medical', 'Pembersih luka, kasa, dan betadine', 'candra'),
    ('expense', 5000::bigint, '2026-12-24', 'PKRT', 'Kardus', 'candra'),
    ('expense', 4000::bigint, '2026-12-23', 'Jajan', 'Pisang molen', 'candra'),
    ('expense', 2000::bigint, '2026-12-23', 'Transportation', 'Parkir', 'candra'),
    ('expense', 45000::bigint, '2026-12-24', 'Transportation', 'Pertamax SPBU', 'candra'),
    ('expense', 40000::bigint, '2026-12-24', 'Food', 'Mie tiaw rebus dan nasgor lapangan kuliner', 'candra'),
    ('expense', 2000::bigint, '2026-12-24', 'Transportation', 'Parkir', 'candra'),
    ('expense', 50000::bigint, '2026-12-25', 'Buah', 'Buah dan salad', 'candra'),
    ('expense', 15000::bigint, '2026-12-25', 'Food', 'Nasi bakar ayam', 'candra'),
    ('expense', 38000::bigint, '2026-12-25', 'Food', 'Makan malam di terminal', 'candra'),
    ('expense', 400000::bigint, '2026-12-25', 'ponti', 'Tiket bus', 'bila'),
    ('expense', 65000::bigint, '2026-12-25', 'ponti', 'Tiket taksi ke terminal', 'bila'),
    ('expense', 168000::bigint, '2026-12-25', 'Food', 'Makan siang di lovis', 'candra'),
    ('expense', 2000::bigint, '2026-12-25', 'Transportation', 'Parkir', 'candra'),
    ('expense', 108000::bigint, '2026-12-26', 'ponti', 'Pop mie, lempok oleh-oleh, dan cemilan', 'candra'),
    ('expense', 40000::bigint, '2026-12-26', 'Food', 'burgo', 'candra'),
    ('expense', 28000::bigint, '2026-12-26', 'Food', 'putih es', 'candra'),
    ('expense', 25000::bigint, '2026-12-26', 'ponti', 'maxim', 'candra'),
    ('expense', 344000::bigint, '2026-12-26', 'Food', 'Makan siang bakoel bamboe', 'candra'),
    ('expense', 25000::bigint, '2026-12-26', 'ponti', 'Maxim ke diantara', 'candra'),
    ('expense', 47000::bigint, '2026-12-27', 'ponti', 'Minuman diantara', 'candra'),
    ('expense', 79000::bigint, '2026-12-27', 'Food', 'Bubur ketapang dan gorengan', 'candra'),
    ('expense', 440000::bigint, '2026-12-27', 'Health/medical', 'Konsultasi kehamilan', 'candra'),
    ('expense', 51000::bigint, '2026-12-27', 'Food', 'Naspad Melda', 'candra'),
    ('income', 3725900::bigint, '2026-12-01', 'Gaji Induk candra', 'Gaji pokok', 'candra'),
    ('income', 2662800::bigint, '2026-12-01', 'gaji induk bila', 'Gaji pokok', 'bila'),
    ('income', 492100::bigint, '2026-12-03', 'Uang Makan candra', 'Uang makan', 'candra'),
    ('income', 490000::bigint, '2026-12-03', 'uang makan bila', 'Uang makan', 'bila'),
    ('income', 2000000::bigint, '2026-12-03', 'saving', 'Tarik tabungan', 'candra'),
    ('income', 3510400::bigint, '2026-12-07', 'tukin bila', 'tukin bila', 'bila'),
    ('income', 4595150::bigint, '2026-12-07', 'Tukin candra', 'tukin candra', 'candra'),
    ('income', 646000::bigint, '2026-12-11', 'honor pengadaan candra', 'honor pengadaan candra', 'candra'),
    ('income', 240000::bigint, '2026-12-14', 'Lainnya', 'panitia pelatihan bila', 'bila'),
    ('income', 240000::bigint, '2026-12-14', 'Lainnya', 'panitia pelatihan candra', 'candra'),
    ('income', 600000::bigint, '2026-12-11', 'honor ppabp bila', 'ppabp', 'bila'),
    ('income', 406000::bigint, '2026-12-10', 'lembur bila', 'lembur bila', 'bila'),
    ('income', 400000::bigint, '2026-12-04', 'Lainnya', 'tf bila', 'bila'),
    ('income', 800000::bigint, '2026-12-04', 'Lainnya', 'tf candra', 'candra'),
    ('income', 1120000::bigint, '2026-12-01', 'Lainnya', 'perjadin bila', 'bila'),
    ('income', 2860000::bigint, '2026-12-01', 'Lainnya', 'perjadin candra', 'candra'),
    ('income', 4000000::bigint, '2026-12-11', 'saving', 'ponti', 'candra'),
    ('income', 300000::bigint, '2026-12-17', 'Lainnya', 'Transport desa cantik', 'candra')
  ) as v(tx_type, amount, tx_date, cat_name, description, payer)
  join public.categories c
    on c.household_id = v_household_id
   and c.type::text = v.tx_type
   and c.name = v.cat_name;

  get diagnostics v_inserted = row_count;
  if v_inserted <> 209 then
    raise exception 'Jumlah transaksi terinput (%) tidak sesuai target (209)', v_inserted;
  end if;
end $$;
