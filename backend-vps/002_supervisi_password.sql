-- =====================================================================
-- 002 — Tambahan untuk aplikasi Supervisi (ADITIF)
--   * kolom must_change_password (dipakai untuk password sementara admin)
--   * RPC ubah password mandiri (memverifikasi password lama)
-- =====================================================================

set check_function_bodies = off;

alter table edusmart.user_accounts
  add column if not exists must_change_password boolean not null default false;

comment on column edusmart.user_accounts.must_change_password is
  'true = pengguna wajib mengganti password sebelum memakai aplikasi (dipakai app supervisi).';

-- ---------------------------------------------------------------------
-- Ubah password mandiri — wajib tahu password lama
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_change_password(
  p_uid      uuid,
  p_old      text,
  p_new      text
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare v_user edusmart.user_accounts;
begin
  if length(coalesce(p_new, '')) < 8 then
    return jsonb_build_object('ok', false, 'error', 'password baru minimal 8 karakter');
  end if;

  select * into v_user from edusmart.user_accounts
   where id = p_uid and app_id = 'supervisi' for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'akun tidak ditemukan');
  end if;
  if not v_user.is_active then
    return jsonb_build_object('ok', false, 'error', 'akun dinonaktifkan');
  end if;

  if not edusmart.fn_verify_password(v_user, p_old) then
    insert into edusmart.audit_log(app_id, user_id, action, detail)
    values ('supervisi', v_user.id, 'sv_change_password_fail', jsonb_build_object('reason', 'wrong_old'));
    return jsonb_build_object('ok', false, 'error', 'password lama salah');
  end if;

  if p_new = p_old then
    return jsonb_build_object('ok', false, 'error', 'password baru harus berbeda dari password lama');
  end if;

  update edusmart.user_accounts
     set password_hash        = extensions.crypt(p_new, extensions.gen_salt('bf', 10)),
         password_salt        = null,
         hash_algo            = 'bcrypt',
         hash_upgraded_at     = now(),
         must_change_password = false
   where id = v_user.id;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', v_user.id, 'sv_change_password', jsonb_build_object('ok', true));

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function edusmart.fn_sv_change_password(uuid, text, text) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_change_password(uuid, text, text) to service_role;

-- ---------------------------------------------------------------------
-- Payload: sertakan bendera wajib ganti password
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_payload(p_user edusmart.user_accounts, p_extra jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
  select jsonb_build_object(
    'ok',                   true,
    'app_id',               'supervisi',
    'user_id',              p_user.id,
    'username',             p_user.username,
    'fullname',             coalesce(p_user.display_name, p_user.username),
    'madrasah',             coalesce(p_user.madrasah, ''),
    'role',                 coalesce(p_user.role, 'pengawas'),
    'is_active',            p_user.is_active,
    'must_change_password', coalesce(p_user.must_change_password, false),
    'license_code',         (select c.code from edusmart.activation_codes c where c.id = p_user.activation_id),
    'tier',                 coalesce((select c.tier from edusmart.activation_codes c where c.id = p_user.activation_id), 'pro'),
    'created_at',           p_user.created_at,
    'last_seen_at',         p_user.last_seen_at
  ) || coalesce(p_extra, '{}'::jsonb);
$$;

-- ---------------------------------------------------------------------
-- Reset password oleh admin: setel bendera wajib ganti
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_account_reset_password(
  p_admin_uid    uuid,
  p_user_id      uuid,
  p_new_password text
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare v_user edusmart.user_accounts;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  if length(coalesce(p_new_password, '')) < 8 then
    return jsonb_build_object('ok', false, 'error', 'password baru minimal 8 karakter');
  end if;

  select * into v_user from edusmart.user_accounts
   where id = p_user_id and app_id = 'supervisi';
  if not found then
    return jsonb_build_object('ok', false, 'error', 'akun tidak ditemukan');
  end if;

  update edusmart.user_accounts
     set password_hash        = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
         password_salt        = null,
         hash_algo            = 'bcrypt',
         hash_upgraded_at     = now(),
         must_change_password = true
   where id = v_user.id;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', p_admin_uid, 'sv_account_reset_password',
          jsonb_build_object('target', v_user.username));

  return jsonb_build_object('ok', true, 'username', v_user.username);
end;
$$;

revoke all on function edusmart.fn_sv_account_reset_password(uuid, uuid, text) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_account_reset_password(uuid, uuid, text) to service_role;

do $$
begin
  raise notice 'migrasi 002 selesai';
end $$;