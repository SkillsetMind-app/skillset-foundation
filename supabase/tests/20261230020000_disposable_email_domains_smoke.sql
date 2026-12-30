\set ON_ERROR_STOP on
-- Disposable database only.
begin;
do $$
declare
  v_id uuid := gen_random_uuid();
  v_blocked boolean := false;
begin
  -- The domain, any subdomain, any letter case.
  if not (public.is_disposable_email('a@mailinator.com') and public.is_disposable_email(' A@Any.Mailinator.COM ')) then
    raise exception 'DISPOSABLE_REGRESSION: a throwaway address passes';
  end if;
  -- A name that only ends alike, everyday mailboxes, and nothing at all.
  if public.is_disposable_email('a@notmailinator.com') or public.is_disposable_email('a@gmail.com')
    or public.is_disposable_email('mailinator.com@gmail.com') or public.is_disposable_email('')
    or coalesce(public.is_disposable_email(null), false)
    or public.is_disposable_email('a@' || repeat('a.', 5000) || 'mailinator.com') then
    raise exception 'DISPOSABLE_REGRESSION: a good address is refused';
  end if;

  -- The database refuses the account, whatever the screen did.
  begin
    insert into auth.users (id, email) values (gen_random_uuid(), 'smoke@yopmail.com');
  exception when insufficient_privilege then v_blocked := true;
  end;
  if not v_blocked then raise exception 'DISPOSABLE_REGRESSION: the account was created'; end if;

  -- A normal one still opens, and cannot move to a throwaway address later.
  insert into auth.users (id, email) values (v_id, 'disposable-smoke@example.com');
  v_blocked := false;
  begin
    update auth.users set email = 'smoke@yopmail.com' where id = v_id;
  exception when insufficient_privilege then v_blocked := true;
  end;
  if not v_blocked then raise exception 'DISPOSABLE_REGRESSION: the address was changed'; end if;

  -- A broken download does not empty the list; a good one keeps what the team added.
  v_blocked := false;
  begin
    perform public.replace_disposable_email_domains(array['only-one.example']);
  exception when invalid_parameter_value then v_blocked := true;
  end;
  if not v_blocked then raise exception 'DISPOSABLE_REGRESSION: a short list was accepted'; end if;
  perform public.replace_disposable_email_domains(array(select 'throwaway' || n || '.example' from generate_series(1, 1500) n));
  if not public.is_disposable_email('a@throwaway7.example') or public.is_disposable_email('a@yopmail.com')
    or not public.is_disposable_email('a@maxxspace.com') then
    raise exception 'DISPOSABLE_REGRESSION: the refresh lost or kept the wrong rows';
  end if;

  if has_table_privilege('anon', 'public.disposable_email_domains', 'select')
    or has_table_privilege('authenticated', 'public.disposable_email_domains', 'insert')
    or has_function_privilege('authenticated', 'public.replace_disposable_email_domains(text[])', 'execute')
    or has_function_privilege('anon', 'public.replace_disposable_email_domains(text[])', 'execute') then
    raise exception 'DISPOSABLE_REGRESSION: a client can read or change the list';
  end if;
end $$;
rollback;
