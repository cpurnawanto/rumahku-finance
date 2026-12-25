# Implementasi bertahap

## Tahap A — Supabase
1. Buat project Supabase dengan region terdekat yang tersedia (pilih region Asia Tenggara bila tersedia).
2. Buka SQL Editor, jalankan `supabase/migrations/001_initial_schema.sql`.
3. Aktifkan Email + Password atau Magic Link di Authentication.
4. Daftarkan akun Candra dan Bila.
5. Ambil UUID keduanya dari Authentication > Users.
6. Buat household dan membership. Jalankan SQL berikut dengan UUID yang benar:

```sql
insert into public.households (name)
values ('Keluarga Candra & Bila')
returning id;

-- Ganti UUID berikut dengan hasil query household dan UUID auth user:
insert into public.profiles (id, display_name)
values
  ('UUID_USER_CANDRA', 'Candra'),
  ('UUID_USER_BILA', 'Bila')
on conflict (id) do update set display_name = excluded.display_name;

insert into public.household_members (household_id, user_id, role)
values
  ('UUID_HOUSEHOLD', 'UUID_USER_CANDRA', 'owner'),
  ('UUID_HOUSEHOLD', 'UUID_USER_BILA', 'member');
```

## Tahap B — Aturan cash balance
Untuk bulan terpilih:
- total_income = SUM(transactions.amount) untuk type income.
- total_expense = SUM(transactions.amount) untuk type expense.\n- type `transfer` tidak masuk ke total income maupun expense.
- ending_balance = opening_balance + total_income - total_expense.
- opening balance bulan berikutnya = ending balance bulan sebelumnya, kecuali pengguna mengatur saldo awal secara eksplisit.

Penting: kategori `saving` di file asal perlu diputuskan apakah benar pemasukan eksternal atau perpindahan dana/tabungan. Jangan impor sebagai income tanpa verifikasi karena bisa menggandakan saldo. Jika itu transfer antar rekening/dompet milik keluarga, tahap berikutnya sebaiknya menambahkan tipe `transfer` yang tidak dihitung sebagai income/expense.

## Tahap C — Offline-first
- Cache kategori, anggaran, saldo, dan transaksi ke IndexedDB.
- Saat offline, buat transaksi lokal dengan UUID dan `client_mutation_id`.
- Tampilkan status `Belum tersinkron`.
- Saat online, kirim antrean secara berurutan.
- Gunakan `client_mutation_id` sebagai idempotency key agar retry tidak menggandakan transaksi.
- Jangan menghapus transaksi secara permanen; gunakan `deleted_at` (soft delete).
- Jika transaksi yang sama diedit dari dua perangkat, tampilkan konflik dan minta pengguna memilih versi; jangan diam-diam menimpa.

## Tahap D — Vercel
1. Simpan source code di GitHub private repository.
2. Import repository ke Vercel.
3. Tambahkan `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY` pada Environment Variables.
4. Deploy.
5. Pastikan domain menggunakan HTTPS.
6. Uji Add to Home Screen melalui Safari pada kedua iPhone.

## Tahap E — Migrasi Excel
- Impor 127 expense dan 17 income sebagai draft terlebih dahulu.
- Normalisasi nama kategori (huruf besar/kecil dan spasi) tanpa mengubah makna.
- Cocokkan pembayar dengan akun Candra/Bila.
- Validasi total, tanggal, kategori, dan saldo akhir terhadap sheet Summary.
- Khusus `saving`, `tf candra`, `tf bila`, serta transaksi transfer internal, lakukan klasifikasi sebelum impor final.
