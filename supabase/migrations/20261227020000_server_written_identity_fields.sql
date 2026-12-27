-- Products are created and renamed only by create_teacher_course_draft and
-- update_teacher_course_builder, which run as the owner of the functions. No
-- screen inserts into courses directly, so the browser roles lose that grant,
-- and the columns those functions decide stay out of a direct update.
-- users.email mirrors the sign-in address: a direct write keeps the one in the
-- session.
revoke insert on table public.courses from anon, authenticated;
revoke update, delete on table public.courses from anon;

-- Security invoker on purpose: inside a definer function current_user is the
-- function owner, so only writes that come straight from a browser role are
-- checked.
create or replace function public.courses_server_written_fields() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user in ('anon', 'authenticated') and (
    new.id is distinct from old.id
    or new.slug is distinct from old.slug
    or new.title_key is distinct from old.title_key
    or new.rating_sum is distinct from old.rating_sum
    or new.review_count is distinct from old.review_count
  ) then
    raise exception 'courses: id, slug, title_key and review totals are written by the server.'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.courses_server_written_fields() from public, anon, authenticated;
create trigger courses_server_written_fields_bu before update on public.courses
  for each row execute function public.courses_server_written_fields();

create or replace function public.users_email_follows_sign_in() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = 'authenticated' and new.uid = (select auth.uid())::text then
    if tg_op = 'INSERT' then
      new.email := (select auth.jwt()) ->> 'email';
    elsif new.email is distinct from old.email then
      new.email := coalesce((select auth.jwt()) ->> 'email', old.email);
    end if;
  end if;
  return new;
end $$;
revoke all on function public.users_email_follows_sign_in() from public, anon, authenticated;
create trigger users_email_follows_sign_in_biu before insert or update on public.users
  for each row execute function public.users_email_follows_sign_in();

-- And it follows a confirmed change of that address: auth.users.email only
-- changes once the new one is confirmed, and nothing copied it to the profile.
-- No backfill: production had no profile with a different address on 2026-12-27.
create or replace function public.sync_profile_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.users set email = new.email, updated_at = now()
    where uid = new.id::text and email is distinct from new.email;
  return null;
end $$;
revoke all on function public.sync_profile_email() from public, anon, authenticated;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (new.email is distinct from old.email)
  execute function public.sync_profile_email();
