-- Where a teacher was connecting from when asking for approval: country and network
-- number, never the IP address. The person who reviews the request sees a notice when
-- the network belongs to a hosting or VPN company, or when the country is not the one
-- of the Stripe account. It decides nothing on its own.
--
-- One row per teacher, replaced by each new request and gone with the account.
-- Only the server writes; the teacher cannot read it, only operations can.
create table public.creator_access_signals (
  creator_id text primary key references public.users(uid) on delete cascade,
  country text check (country ~ '^[A-Z]{2}$'),
  network_asn bigint check (network_asn > 0),
  captured_at timestamptz not null default now()
);

alter table public.creator_access_signals enable row level security;
alter table public.creator_access_signals force row level security;
revoke all on table public.creator_access_signals from public, anon, authenticated;
grant select on table public.creator_access_signals to authenticated;
grant select, insert, update on table public.creator_access_signals to service_role;

create policy account_access_guard on public.creator_access_signals as restrictive for all to authenticated
  using ((select public.account_session_allowed()))
  with check ((select public.account_session_allowed()));
create policy strong_session_required on public.creator_access_signals as restrictive for all to authenticated
  using ((select public.session_is_strong()))
  with check ((select public.session_is_strong()));
create policy creator_access_signals_ops_read on public.creator_access_signals for select to authenticated
  using (public.is_ops() or public.is_admin());
