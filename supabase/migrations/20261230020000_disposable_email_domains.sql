-- No account with a throwaway address. The fake accounts that got past the email
-- confirmation all used one: nobody can be reached there later, about a purchase, a
-- refund or a suspension.
--
-- The list is a public one (disposable-email-domains, CC0), refreshed by
-- /api/cron/disposable-domains. Rows marked 'team' were added by hand and the refresh
-- never removes them. Existing accounts are not touched.
create table public.disposable_email_domains (
  domain text primary key check (domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' and length(domain) <= 253),
  source text not null default 'list' check (source in ('list', 'team')),
  added_at timestamptz not null default now()
);

alter table public.disposable_email_domains enable row level security;
revoke all on table public.disposable_email_domains from public, anon, authenticated;
grant select on table public.disposable_email_domains to service_role;
create policy account_access_guard on public.disposable_email_domains as restrictive for all to authenticated
  using ((select public.account_session_allowed()))
  with check ((select public.account_session_allowed()));
create policy strong_session_required on public.disposable_email_domains as restrictive for all to authenticated
  using ((select public.session_is_strong()))
  with check ((select public.session_is_strong()));

-- Enough to work before the first refresh.
insert into public.disposable_email_domains (domain, source) values
  ('mailinator.com', 'list'), ('yopmail.com', 'list'), ('guerrillamail.com', 'list'),
  ('euploading.com', 'team'), ('maxxspace.com', 'team'), ('webmai.co', 'team'), ('gmxxail.com', 'team'),
  ('devaza.id', 'team'), ('bocah.team', 'team'), ('wirethings.net', 'team'), ('goodpostman.com', 'team'), ('yatdew.com', 'team');

-- The domain itself or any parent of it: user@any.mailinator.com is mailinator.com.
-- Anyone can call it, so a text longer than an address can be is not looked at.
create function public.is_disposable_email(p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with labels as (
    select string_to_array(lower(substring(btrim(p_email) from '@([^@]+)$')), '.') as parts
    where length(p_email) <= 320
  )
  select exists (
    select 1
    from labels
    cross join lateral generate_subscripts(labels.parts, 1) as i
    join public.disposable_email_domains d on d.domain = array_to_string(labels.parts[i:], '.')
  );
$$;
revoke all on function public.is_disposable_email(text) from public;
grant execute on function public.is_disposable_email(text) to anon, authenticated, service_role;

-- Swaps the public list in one go. A short list is a broken download, not good news.
create function public.replace_disposable_email_domains(p_domains text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
begin
  if coalesce(array_length(p_domains, 1), 0) < 1000 then
    raise exception 'The list is too short to be complete.' using errcode = '22023';
  end if;
  delete from public.disposable_email_domains d
   where d.source = 'list' and not (d.domain = any (p_domains));
  insert into public.disposable_email_domains (domain)
    select distinct unnest(p_domains)
    on conflict (domain) do nothing;
  select count(*)::integer into v_total from public.disposable_email_domains;
  return v_total;
end;
$$;
revoke all on function public.replace_disposable_email_domains(text[]) from public, anon, authenticated;
grant execute on function public.replace_disposable_email_domains(text[]) to service_role;

-- Same guard as before (blocked address, suspended account), plus the throwaway domains.
create or replace function public.guard_blocked_account_email()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if tg_op = 'UPDATE' and new.email is not distinct from old.email then return new; end if;
  if exists (select 1 from public.account_controls c
    where c.blocked_email = lower(btrim(new.email)))
    or (tg_op = 'UPDATE' and exists (select 1 from public.account_controls c
      where c.uid = new.id::text and c.suspended)) then
    raise exception 'Account registration is unavailable.' using errcode = '42501';
  end if;
  if public.is_disposable_email(new.email) then
    raise exception 'Use a permanent email address.' using errcode = '42501';
  end if;
  return new;
end;
$function$;
