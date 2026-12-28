-- Bajet Tracker, part 2: income, payslips and private PDF storage.
-- Paste this whole script in Supabase > SQL Editor > New query > Run. Safe to run more than one time.

-- Income types share the categories table: kind = 'expense' or 'income'.
alter table public.categories add column if not exists kind text not null default 'expense';

create table if not exists public.incomes (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  kind text not null check (kind in ('salary', 'other')),
  received_on date not null,
  period text,                       -- payslip month, e.g. 2026-07
  type text,                         -- other income type
  amount numeric(12,2) not null,     -- money received (net pay for a payslip)
  gross numeric(12,2),
  total_deduction numeric(12,2),
  lines jsonb not null default '[]', -- payslip lines: [{section, name, qty, amount}]
  note text,
  file_path text,                    -- payslip PDF in the private "payslips" bucket
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.incomes enable row level security;
grant select, insert, update, delete on public.incomes to authenticated;
drop policy if exists "own rows" on public.incomes;
create policy "own rows" on public.incomes for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop trigger if exists bt_touch on public.incomes;
create trigger bt_touch before insert or update on public.incomes
  for each row execute function public.bt_touch();
create index if not exists incomes_sync_idx on public.incomes (user_id, updated_at);

-- Private bucket for payslip PDFs. Each user can open only the folder named with their own user id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payslips', 'payslips', false, 5242880, array['application/pdf'])
on conflict (id) do nothing;

drop policy if exists "payslips own read" on storage.objects;
drop policy if exists "payslips own insert" on storage.objects;
drop policy if exists "payslips own update" on storage.objects;
drop policy if exists "payslips own delete" on storage.objects;
create policy "payslips own read" on storage.objects for select to authenticated
  using (bucket_id = 'payslips' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "payslips own insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'payslips' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "payslips own update" on storage.objects for update to authenticated
  using (bucket_id = 'payslips' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "payslips own delete" on storage.objects for delete to authenticated
  using (bucket_id = 'payslips' and (storage.foldername(name))[1] = auth.uid()::text);
