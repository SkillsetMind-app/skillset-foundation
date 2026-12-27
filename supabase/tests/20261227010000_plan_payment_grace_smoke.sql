\set ON_ERROR_STOP on
-- Disposable database only. All fixtures roll back.
begin;
create function pg_temp.check_grace(expected boolean, label text) returns void language plpgsql as $$
begin
  if public.creator_has_current_plan('86651227-0000-4000-8000-000000000001') is distinct from expected then
    raise exception 'PLAN_GRACE_REGRESSION: %', label;
  end if;
end $$;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('skillset.trusted_write', 'on', true);
insert into auth.users(id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('86651227-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'plan-grace@example.test', now(), '{}', '{}', now(), now());
insert into public.subscriptions(id, user_id, plan_id, status, current_period_start, current_period_end)
values ('smoke-plan-grace', '86651227-0000-4000-8000-000000000001', 'pro', 'past_due', now(), now() + interval '1 month');
select pg_temp.check_grace(true, 'first refused charge keeps selling');
update public.subscriptions set past_due_since = now() - interval '6 days 23 hours' where id = 'smoke-plan-grace';
select pg_temp.check_grace(true, 'still inside the 7 days');
update public.subscriptions set past_due_since = now() - interval '7 days 1 minute' where id = 'smoke-plan-grace';
select pg_temp.check_grace(false, 'closed after 7 days');
-- The webhook writes the same status again, with a newer period: same debt.
update public.subscriptions set status = 'past_due', current_period_start = now(), past_due_since = null where id = 'smoke-plan-grace';
select pg_temp.check_grace(false, 'a new unpaid period does not reopen the 7 days');
update public.subscriptions set status = 'active' where id = 'smoke-plan-grace';
select pg_temp.check_grace(true, 'paid');
update public.subscriptions set status = 'past_due' where id = 'smoke-plan-grace';
select pg_temp.check_grace(true, 'a new debt after paying has its own 7 days');
update public.subscriptions set plan_id = 'free' where id = 'smoke-plan-grace';
select pg_temp.check_grace(false, 'free has no grace');
do $$ declare state text; begin
  foreach state in array array['unpaid','canceled','incomplete','incomplete_expired','paused'] loop
    update public.subscriptions set status = state, plan_id = 'pro' where id = 'smoke-plan-grace';
    perform pg_temp.check_grace(false, state || ' has no grace');
  end loop;
end $$;
update public.subscriptions set status = 'trialing', trial_end = now() - interval '1 minute' where id = 'smoke-plan-grace';
select pg_temp.check_grace(false, 'an ended trial is not a refused charge');
do $$ begin
  if has_function_privilege('anon', 'public.creator_has_current_plan(text)', 'execute')
    or has_function_privilege('authenticated', 'public.creator_has_current_plan(text)', 'execute') then
    raise exception 'PLAN_GRACE_REGRESSION: function exposed';
  end if;
end $$;
rollback;
