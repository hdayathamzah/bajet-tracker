-- Bajet Tracker, part 3: subcategories, transfers and fixed payments.
-- Paste this whole script in Supabase > SQL Editor > Run. Safe to run more than one time.

-- Two-level categories: a subcategory has parent = the name of its main category.
alter table public.categories add column if not exists parent text;

-- Expenses: subcategory, entry type (expense or transfer) and the fixed payment it pays.
alter table public.expenses add column if not exists subcategory text;
alter table public.expenses add column if not exists entry_type text not null default 'expense';
alter table public.expenses add column if not exists fixed_id uuid;

-- Fixed payments (home loan, PTPTN, cukai taksiran...).
create table if not exists public.fixed_payments (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null,
  category text not null,
  subcategory text,
  amount numeric(12,2),           -- empty until you enter it
  frequency int not null default 1 check (frequency in (1, 3, 6, 12)),  -- months
  start_month int check (start_month between 1 and 12),                -- first due month for 3, 6, 12
  due_day int check (due_day between 1 and 31),
  payment_method text,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.fixed_payments enable row level security;
grant select, insert, update, delete on public.fixed_payments to authenticated;
drop policy if exists "own rows" on public.fixed_payments;
create policy "own rows" on public.fixed_payments for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop trigger if exists bt_touch on public.fixed_payments;
create trigger bt_touch before insert or update on public.fixed_payments
  for each row execute function public.bt_touch();
create index if not exists fixed_payments_sync_idx on public.fixed_payments (user_id, updated_at);
