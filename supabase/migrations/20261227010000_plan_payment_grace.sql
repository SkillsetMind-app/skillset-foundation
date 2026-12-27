-- A creator whose plan charge failed lost every sale on the spot: Stripe moves
-- the subscription to past_due on the first refusal, and this function accepted
-- only active and trialing. The sales page kept its buy button, so buyers filled
-- in the form and were refused. Stripe retries the card for days, so sales now
-- stay open for 7 days from the start of the unpaid period. The commission is
-- not waived meanwhile: users.current_plan_id already falls back on past_due.
-- Same function as 20261017010000, copied whole; the only change is the last
-- condition. unpaid, canceled and the others still close at once.
create or replace function public.creator_has_current_plan(p_uid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.users u where u.uid = p_uid and u.roles ? 'admin')
    or exists (
      select 1 from public.plan_grants g
      where g.uid = p_uid and g.plan_id in ('basic', 'starter', 'pro', 'plus')
    )
    or exists (
      select 1 from public.subscriptions s
      where s.user_id = p_uid
        and s.plan_id in ('basic', 'starter', 'pro', 'plus')
        and s.current_period_end > now()
        and (
          s.status = 'active'
          or (s.status = 'trialing' and s.trial_end > now())
          or (s.status = 'past_due' and s.current_period_start > now() - interval '7 days')
        )
    );
$$;
revoke all on function public.creator_has_current_plan(text) from public, anon, authenticated;
grant execute on function public.creator_has_current_plan(text) to service_role;
