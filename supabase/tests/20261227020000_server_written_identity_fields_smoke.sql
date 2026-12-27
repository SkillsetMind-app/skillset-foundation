\set ON_ERROR_STOP on
-- Disposable database only. All fixtures roll back.
begin;
create function pg_temp.uid(n int) returns text language sql immutable as $$
  select '86651228-0000-4000-8000-' || lpad(n::text, 12, '0');
$$;
create function pg_temp.act_as(n int) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(n), true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.uid(n), 'role', 'authenticated',
      'aal', 'aal2', 'email', 'identity-' || n || '@example.test')::text, true),
    set_config('skillset.trusted_write', 'off', true);
end $$;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('skillset.trusted_write', 'on', true);
insert into auth.users(id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
select pg_temp.uid(n)::uuid, 'authenticated', 'authenticated', 'identity-' || n || '@example.test',
  now(), '{}', '{}', now(), now() from generate_series(1, 2) n;
update public.users set roles = '["teacher","student"]', onboarding_completed = true,
  teacher_terms_accepted_at = now(), teacher_terms_version = 'smoke' where uid = pg_temp.uid(1);
insert into public.courses(id, owner_id, title_key, title, summary, category, status, payment_type, price_amount_minor, currency)
values ('smoke-identity', pg_temp.uid(1), 'smoke-identity-key', 'Identity smoke', 'A draft.', 'smoke', 'draft', 'free', 0, 'USD');

select pg_temp.act_as(1);
set local role authenticated;
do $$
declare assignment text;
begin
  begin
    insert into public.courses(id, owner_id, title, summary, category, status, payment_type, price_amount_minor, currency)
    values ('somebody-elses-address', pg_temp.uid(1), 'Direct', 'Direct.', 'smoke', 'draft', 'free', 0, 'USD');
    raise exception 'IDENTITY_REGRESSION: direct insert accepted';
  exception when insufficient_privilege then null;
  end;
  foreach assignment in array array['id = ''other''', 'slug = ''other''', 'title_key = ''other''',
    'rating_sum = 50', 'review_count = 10'] loop
    begin
      execute 'update public.courses set ' || assignment || ' where id = ''smoke-identity''';
      raise exception 'IDENTITY_REGRESSION: direct update accepted: %', assignment;
    exception when insufficient_privilege then null;
    end;
  end loop;
  -- The direct updates the builder does make.
  update public.courses set cover_image_url = null, updated_at = now() where id = 'smoke-identity';
  if not found then raise exception 'IDENTITY_REGRESSION: owner cannot save a cover'; end if;

  update public.users set email = 'colleague@example.test', updated_at = now() where uid = pg_temp.uid(1);
  if (select email from public.users where uid = pg_temp.uid(1)) <> 'identity-1@example.test' then
    raise exception 'IDENTITY_REGRESSION: profile email changed by its owner';
  end if;
  update public.users set last_login_at = now() where uid = pg_temp.uid(1);
  if not found then raise exception 'IDENTITY_REGRESSION: sign-in cannot be recorded'; end if;
end $$;
reset role;
-- The server still writes both.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('skillset.trusted_write', 'on', true);
set local role service_role;
update public.courses set title_key = 'renamed-by-server' where id = 'smoke-identity';
update public.users set email = 'changed-by-server@example.test' where uid = pg_temp.uid(2);
do $$ begin
  if (select email from public.users where uid = pg_temp.uid(2)) <> 'changed-by-server@example.test' then
    raise exception 'IDENTITY_REGRESSION: server cannot follow an email change';
  end if;
end $$;
reset role;
-- A confirmed change of the sign-in address reaches the profile.
update auth.users set email = 'identity-1-new@example.test' where id = pg_temp.uid(1)::uuid;
do $$ begin
  if (select email from public.users where uid = pg_temp.uid(1)) <> 'identity-1-new@example.test' then
    raise exception 'IDENTITY_REGRESSION: profile did not follow the sign-in address';
  end if;
end $$;
rollback;
