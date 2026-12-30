\set ON_ERROR_STOP on
-- Disposable database only.
begin;
do $$ begin
  if not (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.creator_access_signals'::regclass) then
    raise exception 'ACCESS_SIGNAL_REGRESSION: row level security is off';
  end if;
  -- Only the server writes: a teacher cannot clean their own signal.
  if has_table_privilege('authenticated', 'public.creator_access_signals', 'insert')
    or has_table_privilege('authenticated', 'public.creator_access_signals', 'update')
    or has_table_privilege('authenticated', 'public.creator_access_signals', 'delete')
    or has_table_privilege('anon', 'public.creator_access_signals', 'select') then
    raise exception 'ACCESS_SIGNAL_REGRESSION: a client can write, or a visitor can read';
  end if;
  -- And only operations reads: telling the teacher would teach how to avoid it.
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'creator_access_signals'
      and permissive = 'PERMISSIVE' and (cmd <> 'SELECT' or coalesce(qual, '') !~ 'is_ops' or coalesce(qual, '') ~ 'creator_id')) then
    raise exception 'ACCESS_SIGNAL_REGRESSION: the signal is readable outside operations';
  end if;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'creator_access_signals'
      and permissive = 'RESTRICTIVE' and policyname in ('account_access_guard', 'strong_session_required')) <> 2 then
    raise exception 'ACCESS_SIGNAL_REGRESSION: a session guard is missing';
  end if;
  -- The IP address is never stored.
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'creator_access_signals'
      and (column_name ~ '(^|_)ip(_|$)' or data_type = 'inet')) then
    raise exception 'ACCESS_SIGNAL_REGRESSION: an IP address column appeared';
  end if;
end $$;
rollback;
