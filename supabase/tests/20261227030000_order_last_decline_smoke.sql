\set ON_ERROR_STOP on
-- Disposable database only.
begin;
do $$ begin
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'orders'
      and column_name in ('last_decline_code', 'last_decline_at') and is_nullable = 'YES') <> 2 then
    raise exception 'ORDER_DECLINE_REGRESSION: columns missing or required';
  end if;
  -- Only the server writes orders: the reason of a refusal cannot be forged.
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'orders'
      and permissive = 'PERMISSIVE' and cmd in ('UPDATE', 'INSERT', 'ALL')
      and coalesce(qual, '') || coalesce(with_check, '') !~ 'is_admin|is_ops') then
    raise exception 'ORDER_DECLINE_REGRESSION: a client policy can write orders';
  end if;
end $$;
rollback;
