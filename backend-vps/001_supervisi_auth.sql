-- =====================================================================
-- Aplikasi Supervisi PM KBC Jatim v4 — lapisan auth terpusat di VPS
--
-- SIFAT: 100% ADITIF.
--   * Tidak ada fungsi/tabel lama yang diubah atau dihapus.
--   * Semua objek baru diberi awalan fn_sv_ / view sv_ agar tidak bentrok
--     dengan e-RHK, PKG, PKKM, PKPM yang memakai instance ini.
--   * Semua operasi dikunci ke app_id = 'supervisi'.
--
-- PRINSIP DATA:
--   * Yang disimpan di server HANYA akun, kode aktivasi, dan status aktif.
--   * Data supervisi / madrasah / guru / penilaian TIDAK PERNAH ke server.
--     Tidak ada tabel, kolom, RPC, atau endpoint untuk mengunggahnya.
--
-- OTORISASI ADMIN:
--   * RPC admin menerima p_admin_uid yang sudah diverifikasi edge function
--     dari JWT (bukan dari body mentah). RPC memeriksa ulang role di DB.
-- =====================================================================

set check_function_bodies = off;

-- ---------------------------------------------------------------------
-- 0. Aplikasi & kolom role pada kode aktivasi (aditif, nullable/default)
-- ---------------------------------------------------------------------
insert into edusmart.apps (app_id, name, is_active)
values ('supervisi', 'Supervisi PM KBC Jatim v4', true)
on conflict (app_id) do nothing;

alter table edusmart.activation_codes
  add column if not exists role text default 'pengawas';

comment on column edusmart.activation_codes.role is
  'Peran akun yang dibuat kode ini (dipakai app supervisi). Null = pengawas.';

-- ---------------------------------------------------------------------
-- 1. Helper: apakah uid ini admin aktif aplikasi supervisi?
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_is_admin(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
  select coalesce((
    select a.role = 'admin' and a.is_active
      from edusmart.user_accounts a
     where a.id = p_uid and a.app_id = 'supervisi'
  ), false);
$$;

revoke all on function edusmart.fn_sv_is_admin(uuid) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_is_admin(uuid) to service_role;

-- ---------------------------------------------------------------------
-- 2. Payload akun (dipakai semua RPC agar bentuknya konsisten)
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_payload(p_user edusmart.user_accounts, p_extra jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
  select jsonb_build_object(
    'ok',            true,
    'app_id',        'supervisi',
    'user_id',       p_user.id,
    'username',      p_user.username,
    'fullname',      coalesce(p_user.display_name, p_user.username),
    'madrasah',      coalesce(p_user.madrasah, ''),
    'role',          coalesce(p_user.role, 'pengawas'),
    'is_active',     p_user.is_active,
    'license_code',  (select c.code from edusmart.activation_codes c where c.id = p_user.activation_id),
    'tier',          coalesce((select c.tier from edusmart.activation_codes c where c.id = p_user.activation_id), 'pro'),
    'created_at',    p_user.created_at,
    'last_seen_at',  p_user.last_seen_at
  ) || coalesce(p_extra, '{}'::jsonb);
$$;

revoke all on function edusmart.fn_sv_payload(edusmart.user_accounts, jsonb) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_payload(edusmart.user_accounts, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 3. AKTIVASI — 1 kode = 1 akun, dikunci atomik
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_activate(
  p_code      text,
  p_username  text,
  p_password  text,
  p_fullname  text default null,
  p_madrasah  text default null,
  p_device    text default null,
  p_useragent text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare
  v_code  edusmart.activation_codes;
  v_user  edusmart.user_accounts;
  v_uname text := lower(trim(coalesce(p_username, '')));
  v_upgrade boolean := false;
begin
  if v_uname = '' or length(coalesce(p_password, '')) < 8 then
    return jsonb_build_object('ok', false, 'error', 'username wajib & password minimal 8 karakter');
  end if;

  if v_uname !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
    return jsonb_build_object('ok', false, 'error', 'username hanya huruf/angka/titik/garis, 3-32 karakter');
  end if;

  -- Kunci baris kode: dua permintaan bersamaan tidak bisa sama-sama lolos.
  select * into v_code
    from edusmart.activation_codes
   where app_id = 'supervisi'
     and code = upper(trim(coalesce(p_code, '')))
     and is_active
   for update;

  if not found then
    insert into edusmart.audit_log(app_id, action, detail)
    values ('supervisi', 'sv_activate_invalid', jsonb_build_object('code', left(upper(coalesce(p_code,'')), 64)));
    return jsonb_build_object('ok', false, 'error', 'Kode aktivasi tidak valid atau sudah dicabut.');
  end if;

  if v_code.expires_at is not null and v_code.expires_at < now() then
    return jsonb_build_object('ok', false, 'error', 'Kode aktivasi sudah kedaluwarsa.');
  end if;

  -- Akun dengan username sama: hanya boleh lanjut bila password benar.
  select * into v_user
    from edusmart.user_accounts
   where app_id = 'supervisi' and username = v_uname;

  if found then
    if not v_user.is_active then
      return jsonb_build_object('ok', false, 'error', 'Akun dinonaktifkan. Hubungi administrator.');
    end if;
    if edusmart.fn_verify_password(v_user, p_password) then
      if v_user.hash_algo <> 'bcrypt' then
        perform edusmart.fn_upgrade_hash(v_user.id, p_password);
        v_upgrade := true;
      end if;
      update edusmart.user_accounts set last_seen_at = now() where id = v_user.id;
      select * into v_user from edusmart.user_accounts where id = v_user.id;
      return edusmart.fn_sv_payload(v_user, jsonb_build_object('mode', 'login', 'hash_upgraded', v_upgrade));
    end if;
    return jsonb_build_object('ok', false, 'error', 'Username sudah dipakai. Gunakan username lain atau password berbeda.');
  end if;

  if v_code.used_seats >= v_code.max_seats then
    return jsonb_build_object('ok', false, 'error', 'Kode aktivasi sudah pernah dipakai. Satu kode hanya untuk satu akun.');
  end if;

  insert into edusmart.user_accounts
    (app_id, username, password_hash, hash_algo, activation_id, display_name, madrasah, role, is_active)
  values
    ('supervisi', v_uname,
     extensions.crypt(p_password, extensions.gen_salt('bf', 10)), 'bcrypt', v_code.id,
     coalesce(nullif(trim(p_fullname), ''), v_uname),
     nullif(trim(p_madrasah), ''),
     coalesce(nullif(trim(v_code.role), ''), 'pengawas'),
     true)
  returning * into v_user;

  update edusmart.activation_codes
     set used_seats = used_seats + 1
   where id = v_code.id;

  if nullif(trim(p_device), '') is not null then
    insert into edusmart.account_devices(account_id, device_id, user_agent)
    values (v_user.id, left(trim(p_device), 120), left(coalesce(p_useragent, ''), 300))
    on conflict (account_id, device_id) do update set last_seen = now();
  end if;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', v_user.id, 'sv_activate_ok',
          jsonb_build_object('code', v_code.code, 'role', v_user.role));

  return edusmart.fn_sv_payload(v_user, jsonb_build_object('mode', 'register'));
end;
$$;

revoke all on function edusmart.fn_sv_activate(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_activate(text, text, text, text, text, text, text) to service_role;

-- ---------------------------------------------------------------------
-- 4. LOGIN — dari perangkat mana pun, akun sama
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_login(
  p_username  text,
  p_password  text,
  p_device    text default null,
  p_useragent text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare
  v_user edusmart.user_accounts;
  v_upgrade boolean := false;
  v_uname text := lower(trim(coalesce(p_username, '')));
begin
  select * into v_user
    from edusmart.user_accounts
   where app_id = 'supervisi' and username = v_uname;

  if not found then
    insert into edusmart.audit_log(app_id, action, detail)
    values ('supervisi', 'sv_login_fail', jsonb_build_object('username', left(v_uname, 64), 'reason', 'unknown'));
    return jsonb_build_object('ok', false, 'error', 'Username atau password salah.');
  end if;

  if not v_user.is_active then
    return jsonb_build_object('ok', false, 'error', 'Akun dinonaktifkan. Hubungi administrator.');
  end if;

  if not edusmart.fn_verify_password(v_user, p_password) then
    insert into edusmart.audit_log(app_id, user_id, action, detail)
    values ('supervisi', v_user.id, 'sv_login_fail', jsonb_build_object('reason', 'password'));
    return jsonb_build_object('ok', false, 'error', 'Username atau password salah.');
  end if;

  if v_user.hash_algo <> 'bcrypt' then
    perform edusmart.fn_upgrade_hash(v_user.id, p_password);
    v_upgrade := true;
  end if;

  update edusmart.user_accounts set last_seen_at = now() where id = v_user.id;

  if nullif(trim(p_device), '') is not null then
    insert into edusmart.account_devices(account_id, device_id, user_agent)
    values (v_user.id, left(trim(p_device), 120), left(coalesce(p_useragent, ''), 300))
    on conflict (account_id, device_id) do update set last_seen = now();
  end if;

  select * into v_user from edusmart.user_accounts where id = v_user.id;
  return edusmart.fn_sv_payload(v_user, jsonb_build_object('mode', 'login', 'hash_upgraded', v_upgrade));
end;
$$;

revoke all on function edusmart.fn_sv_login(text, text, text, text) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_login(text, text, text, text) to service_role;

-- ---------------------------------------------------------------------
-- 5. CEK SESI — dipakai saat refresh token & validasi berkala
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_session(p_uid uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare v_user edusmart.user_accounts;
begin
  select * into v_user from edusmart.user_accounts
   where id = p_uid and app_id = 'supervisi';
  if not found then
    return jsonb_build_object('ok', false, 'error', 'akun tidak ditemukan');
  end if;
  if not v_user.is_active then
    return jsonb_build_object('ok', false, 'error', 'akun dinonaktifkan');
  end if;
  return edusmart.fn_sv_payload(v_user, jsonb_build_object('mode', 'session'));
end;
$$;

revoke all on function edusmart.fn_sv_session(uuid) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_session(uuid) to service_role;

-- ---------------------------------------------------------------------
-- 6. KELOLA AKUN (admin) — baca
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_account_list(p_admin_uid uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare v_rows jsonb;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  select coalesce(jsonb_agg(row order by row->>'username'), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
      'user_id',        a.id,
      'username',       a.username,
      'fullname',       coalesce(a.display_name, a.username),
      'role',           coalesce(a.role, 'pengawas'),
      'madrasah',       coalesce(a.madrasah, ''),
      'is_active',      a.is_active,
      'license_code',   (select c.code from edusmart.activation_codes c where c.id = a.activation_id),
      'created_at',     a.created_at,
      'last_seen_at',   a.last_seen_at,
      'device_count',   (select count(*) from edusmart.account_devices d where d.account_id = a.id)
    ) as row
      from edusmart.user_accounts a
     where a.app_id = 'supervisi'
  ) s;

  return jsonb_build_object('ok', true, 'accounts', v_rows,
                            'count', jsonb_array_length(v_rows));
end;
$$;

revoke all on function edusmart.fn_sv_account_list(uuid) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_account_list(uuid) to service_role;

-- ---------------------------------------------------------------------
-- 7. KELOLA AKUN (admin) — ubah nama / role / madrasah
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_account_save(
  p_admin_uid uuid,
  p_user_id   uuid,
  p_fullname  text default null,
  p_role      text default null,
  p_madrasah  text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare
  v_user edusmart.user_accounts;
  v_role text;
  v_admin_count int;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  select * into v_user from edusmart.user_accounts
   where id = p_user_id and app_id = 'supervisi' for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'akun tidak ditemukan');
  end if;

  v_role := coalesce(nullif(trim(p_role), ''), v_user.role, 'pengawas');
  if v_role not in ('admin', 'pengawas', 'kepala') then
    return jsonb_build_object('ok', false, 'error', 'role tidak dikenal');
  end if;

  -- Pengaman: admin tidak boleh menurunkan perannya sendiri,
  -- dan admin aktif terakhir tidak boleh kehilangan status admin.
  if v_user.id <> p_admin_uid and v_user.role = 'admin' and v_role <> 'admin' then
    select count(*) into v_admin_count from edusmart.user_accounts
     where app_id = 'supervisi' and role = 'admin' and is_active;
    if v_admin_count <= 1 then
      return jsonb_build_object('ok', false, 'error', 'minimal harus ada satu admin aktif');
    end if;
  end if;

  if v_user.id = p_admin_uid and v_role <> 'admin' then
    return jsonb_build_object('ok', false, 'error', 'peran akun sendiri tidak dapat diturunkan');
  end if;

  update edusmart.user_accounts
     set display_name = coalesce(nullif(trim(p_fullname), ''), display_name),
         role         = v_role,
         madrasah     = coalesce(nullif(trim(p_madrasah), ''), madrasah)
   where id = v_user.id;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', p_admin_uid, 'sv_account_save',
          jsonb_build_object('target', v_user.username, 'role', v_role));

  select * into v_user from edusmart.user_accounts where id = v_user.id;
  return edusmart.fn_sv_payload(v_user, jsonb_build_object('mode', 'admin_save'));
end;
$$;

revoke all on function edusmart.fn_sv_account_save(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_account_save(uuid, uuid, text, text, text) to service_role;

-- ---------------------------------------------------------------------
-- 8. KELOLA AKUN (admin) — reset password
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_account_reset_password(
  p_admin_uid   uuid,
  p_user_id     uuid,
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
     set password_hash    = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
         password_salt    = null,
         hash_algo        = 'bcrypt',
         hash_upgraded_at = now()
   where id = v_user.id;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', p_admin_uid, 'sv_account_reset_password',
          jsonb_build_object('target', v_user.username));

  return jsonb_build_object('ok', true, 'username', v_user.username);
end;
$$;

revoke all on function edusmart.fn_sv_account_reset_password(uuid, uuid, text) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_account_reset_password(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------
-- 9. KELOLA AKUN (admin) — aktif / nonaktif
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_account_set_active(
  p_admin_uid uuid,
  p_user_id   uuid,
  p_active    boolean
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare
  v_user edusmart.user_accounts;
  v_admin_count int;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  select * into v_user from edusmart.user_accounts
   where id = p_user_id and app_id = 'supervisi' for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'akun tidak ditemukan');
  end if;

  if v_user.id = p_admin_uid then
    return jsonb_build_object('ok', false, 'error', 'akun yang sedang dipakai tidak dapat dinonaktifkan');
  end if;

  if p_active = false and v_user.role = 'admin' then
    select count(*) into v_admin_count from edusmart.user_accounts
     where app_id = 'supervisi' and role = 'admin' and is_active;
    if v_admin_count <= 1 then
      return jsonb_build_object('ok', false, 'error', 'minimal harus ada satu admin aktif');
    end if;
  end if;

  update edusmart.user_accounts set is_active = coalesce(p_active, true)
   where id = v_user.id;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', p_admin_uid,
          case when p_active then 'sv_account_enable' else 'sv_account_disable' end,
          jsonb_build_object('target', v_user.username));

  return jsonb_build_object('ok', true, 'is_active', coalesce(p_active, true));
end;
$$;

revoke all on function edusmart.fn_sv_account_set_active(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_account_set_active(uuid, uuid, boolean) to service_role;

-- ---------------------------------------------------------------------
-- 10. KELOLA AKUN (admin) — hapus akun
--     Kode aktivasi TIDAK dibebaskan: kode yang sudah dipakai tetap terpakai.
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_account_delete(
  p_admin_uid uuid,
  p_user_id   uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare
  v_user edusmart.user_accounts;
  v_admin_count int;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  select * into v_user from edusmart.user_accounts
   where id = p_user_id and app_id = 'supervisi' for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'akun tidak ditemukan');
  end if;

  if v_user.id = p_admin_uid then
    return jsonb_build_object('ok', false, 'error', 'akun yang sedang dipakai tidak dapat dihapus');
  end if;

  if v_user.role = 'admin' then
    select count(*) into v_admin_count from edusmart.user_accounts
     where app_id = 'supervisi' and role = 'admin' and is_active;
    if v_admin_count <= 1 then
      return jsonb_build_object('ok', false, 'error', 'minimal harus ada satu admin aktif');
    end if;
  end if;

  delete from edusmart.user_accounts where id = v_user.id;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', p_admin_uid, 'sv_account_delete',
          jsonb_build_object('target', v_user.username, 'code', v_user.activation_id));

  return jsonb_build_object('ok', true, 'username', v_user.username);
end;
$$;

revoke all on function edusmart.fn_sv_account_delete(uuid, uuid) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_account_delete(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------
-- 11. KODE AKTIVASI (admin) — daftar
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_code_list(p_admin_uid uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare v_rows jsonb;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  select coalesce(jsonb_agg(row order by row->>'created_at' desc), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
      'code',       c.code,
      'role',       coalesce(c.role, 'pengawas'),
      'tier',       c.tier,
      'max_seats',  c.max_seats,
      'used_seats', c.used_seats,
      'is_active',  c.is_active,
      'note',       coalesce(c.note, ''),
      'expires_at', c.expires_at,
      'created_at', c.created_at,
      'used_by',    (select a.username from edusmart.user_accounts a where a.activation_id = c.id limit 1)
    ) as row
      from edusmart.activation_codes c
     where c.app_id = 'supervisi'
  ) s;

  return jsonb_build_object('ok', true, 'codes', v_rows, 'count', jsonb_array_length(v_rows));
end;
$$;

revoke all on function edusmart.fn_sv_code_list(uuid) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_code_list(uuid) to service_role;

-- ---------------------------------------------------------------------
-- 12. KODE AKTIVASI (admin) — terbitkan
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_code_issue(
  p_admin_uid uuid,
  p_codes     text[],
  p_role      text default 'pengawas',
  p_note      text default null,
  p_expires   timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare
  v_codes text[];
  v_role text := coalesce(nullif(trim(p_role), ''), 'pengawas');
  v_n int := 0;
  v_kept jsonb;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  if v_role not in ('admin', 'pengawas', 'kepala') then
    return jsonb_build_object('ok', false, 'error', 'role tidak dikenal');
  end if;

  select array_agg(distinct upper(trim(c))) into v_codes
    from unnest(coalesce(p_codes, '{}')) c
   where coalesce(trim(c), '') <> '';
  if v_codes is null or array_length(v_codes, 1) > 200 then
    return jsonb_build_object('ok', false, 'error', 'jumlah kode tidak valid (maksimal 200)');
  end if;

  insert into edusmart.activation_codes(app_id, code, tier, max_seats, used_seats, is_active, note, role, expires_at)
  select 'supervisi', c, 'pro', 1, 0, true, nullif(trim(p_note), ''), v_role, p_expires
    from unnest(v_codes) c
  on conflict (app_id, code) do nothing;
  get diagnostics v_n = row_count;

  select coalesce(jsonb_agg(code), '[]'::jsonb) into v_kept
    from edusmart.activation_codes
   where app_id = 'supervisi' and code = any(v_codes) and used_seats > 0;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', p_admin_uid, 'sv_code_issue',
          jsonb_build_object('count', v_n, 'role', v_role));

  return jsonb_build_object('ok', true, 'issued', v_n, 'already_used', v_kept);
end;
$$;

revoke all on function edusmart.fn_sv_code_issue(uuid, text[], text, text, timestamptz) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_code_issue(uuid, text[], text, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------
-- 13. KODE AKTIVASI (admin) — cabut / hapus
--     Kode yang sudah dipakai akun TIDAK boleh dihapus, hanya dicabut.
-- ---------------------------------------------------------------------
create or replace function edusmart.fn_sv_code_revoke(
  p_admin_uid uuid,
  p_codes     text[]
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare v_codes text[]; v_n int := 0;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  select array_agg(distinct upper(trim(c))) into v_codes
    from unnest(coalesce(p_codes, '{}')) c where coalesce(trim(c), '') <> '';
  if v_codes is null then
    return jsonb_build_object('ok', false, 'error', 'tidak ada kode');
  end if;

  update edusmart.activation_codes set is_active = false
   where app_id = 'supervisi' and code = any(v_codes);
  get diagnostics v_n = row_count;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', p_admin_uid, 'sv_code_revoke', jsonb_build_object('count', v_n));

  return jsonb_build_object('ok', true, 'revoked', v_n);
end;
$$;

revoke all on function edusmart.fn_sv_code_revoke(uuid, text[]) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_code_revoke(uuid, text[]) to service_role;

create or replace function edusmart.fn_sv_code_delete(
  p_admin_uid uuid,
  p_codes     text[]
)
returns jsonb
language plpgsql
security definer
set search_path to 'edusmart', 'extensions', 'public'
as $$
declare v_codes text[]; v_n int := 0; v_skip jsonb;
begin
  if not edusmart.fn_sv_is_admin(p_admin_uid) then
    return jsonb_build_object('ok', false, 'error', 'akses admin diperlukan');
  end if;

  select array_agg(distinct upper(trim(c))) into v_codes
    from unnest(coalesce(p_codes, '{}')) c where coalesce(trim(c), '') <> '';
  if v_codes is null then
    return jsonb_build_object('ok', false, 'error', 'tidak ada kode');
  end if;

  select coalesce(jsonb_agg(code), '[]'::jsonb) into v_skip
    from edusmart.activation_codes
   where app_id = 'supervisi' and code = any(v_codes) and used_seats > 0;

  delete from edusmart.activation_codes
   where app_id = 'supervisi' and code = any(v_codes) and used_seats = 0;
  get diagnostics v_n = row_count;

  insert into edusmart.audit_log(app_id, user_id, action, detail)
  values ('supervisi', p_admin_uid, 'sv_code_delete',
          jsonb_build_object('count', v_n, 'skipped', v_skip));

  return jsonb_build_object('ok', true, 'deleted', v_n, 'skipped', v_skip);
end;
$$;

revoke all on function edusmart.fn_sv_code_delete(uuid, text[]) from public, anon, authenticated;
grant execute on function edusmart.fn_sv_code_delete(uuid, text[]) to service_role;

-- ---------------------------------------------------------------------
-- 14. Hak akses tabel
--
-- PENTING: tabel user_data & cloud_backups DIPAKAI BERSAMA oleh PKG, PKKM,
-- e-RHK, dan PKPM (dipisah per app_id + RLS). JANGAN mencabut hak
-- `authenticated` di sana — aplikasi lain akan langsung rusak.
-- Isolasi data supervisi cukup dijamin dengan: aplikasi tidak pernah
-- memanggil endpoint penyimpanan, dan tidak ada RPC fn_sv_* untuk data.
-- ---------------------------------------------------------------------

-- Tabel akun & kode: tidak pernah diakses langsung dari browser.
-- Semua lewat RPC security definer di edge function (service_role).
revoke all on table edusmart.user_accounts from anon, authenticated;
revoke all on table edusmart.activation_codes from anon, authenticated;
revoke all on table edusmart.account_devices from anon, authenticated;
grant usage on schema edusmart to anon, authenticated;

-- ---------------------------------------------------------------------
-- 15. Cek akhir
-- ---------------------------------------------------------------------
do $$
begin
  raise notice 'supervisi auth layer siap: % fungsi fn_sv_*',
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'edusmart' and p.proname like 'fn\_sv\_%');
end $$;