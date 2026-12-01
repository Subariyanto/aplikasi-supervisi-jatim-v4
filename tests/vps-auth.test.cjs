/* =====================================================================
   Uji modul auth terpusat (auth-vps.js) tanpa browser sungguhan.
   Tujuan: memastikan alur login/daftar/sesi benar-benar memakai server
   dan TIDAK lagi menyimpan password di localStorage.
   ===================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'auth-vps.js'), 'utf8');

function makeEl(extra) {
  return Object.assign(
    { value: '', textContent: '', innerHTML: '', style: {}, disabled: false, onclick: null },
    extra || {}
  );
}

function run(opts) {
  const store = Object.assign({}, opts.storage || {});
  const els = Object.assign({}, opts.els || {});
  const calls = [];
  const toasts = [];
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn) => { try { fn(); } catch (e) {} return 0; },
    alert: (m) => toasts.push(m),
    confirm: () => true,
    prompt: () => null,
    navigator: { clipboard: null },
    deviceFingerprint: () => 'web-uji-1',
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    document: {
      getElementById: (id) => (els[id] !== undefined ? els[id] : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    fetch: (url, init) => {
      calls.push({ url: url, body: init && init.body ? JSON.parse(init.body) : null, headers: (init && init.headers) || {} });
      const reply = opts.fetch ? opts.fetch(url, init) : { ok: true, status: 200, json: () => Promise.resolve({ ok: true }) };
      return Promise.resolve(reply);
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: 'auth-vps.js' });
  return { ctx, store, els, calls, toasts };
}

async function flush() {
  // Beri kesempatan rantai promise lintas-realm (vm <-> host) selesai.
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

// ---------------------------------------------------------------- ENABLED
test('modul aktif dan mengganti fungsi auth lokal', () => {
  const { ctx } = run({});
  assert.strictEqual(ctx.SupervisiVps.ENABLED, true);
  ctx.showApp = () => {}; ctx.render = () => {}; ctx.showLogin = () => {};
  ctx.SupervisiVps.install();
  assert.strictEqual(Array.isArray(ctx.getUsers()), true);
  assert.strictEqual(ctx.getUsers().length, 0, 'akun lokal harus dikosongkan');
});

test('modul tidak membocorkan password ke localStorage', () => {
  const src = SRC;
  assert.ok(!/localStorage\.setItem\([^)]*password/i.test(src), 'password tidak boleh ditulis ke localStorage');
  assert.ok(!/supervisi_users/.test(src), 'tidak boleh memakai daftar akun lokal');
});

// ---------------------------------------------------------------- LOGIN
test('login sukses menyimpan token & sesi, membuka aplikasi', async () => {
  const els = {
    loginUsername: makeEl({ value: 'uji' }),
    loginPassword: makeEl({ value: 'rahasia123' }),
    authError: makeEl(),
  };
  const { ctx, store, calls } = run({
    els,
    fetch: () => ({ ok: true, status: 200, json: () => Promise.resolve({
      ok: true, user_id: 'uid-1', username: 'uji', fullname: 'Uji Coba',
      role: 'pengawas', madrasah: 'MTs A', license_code: 'SV-X', must_change_password: false,
      token: 'TOKEN-1',
    }) }),
  });
  let shown = null;
  ctx.showApp = (s) => { shown = s; };
  ctx.render = () => {};
  ctx.SupervisiVps.install();

  ctx.doLogin();
  await flush();

  assert.strictEqual(calls.length, 1);
  assert.ok(/\/login$/.test(calls[0].url));
  assert.strictEqual(calls[0].body.username, 'uji');
  assert.strictEqual(store['supervisi_token_v1'], 'TOKEN-1');
  const sess = JSON.parse(store['supervisi_session']);
  assert.strictEqual(sess.role, 'pengawas');
  assert.strictEqual(sess.nama, 'Uji Coba');
  assert.ok(shown && shown.username === 'uji');
  assert.ok(!('supervisi_users' in store), 'tidak boleh membuat daftar akun lokal');
});

test('login gagal menampilkan pesan server', async () => {
  const els = {
    loginUsername: makeEl({ value: 'uji' }),
    loginPassword: makeEl({ value: 'salah' }),
    authError: makeEl(),
  };
  const { ctx, store } = run({
    els,
    fetch: () => ({ ok: false, status: 401, json: () => Promise.resolve({ ok: false, error: 'Username atau password salah.' }) }),
  });
  ctx.showApp = () => { throw new Error('tidak boleh membuka aplikasi'); };
  ctx.render = () => {};
  ctx.SupervisiVps.install();

  ctx.doLogin();
  await flush();

  assert.strictEqual(els.authError.textContent, 'Username atau password salah.');
  assert.ok(!('supervisi_token_v1' in store), 'token tidak boleh tersimpan saat gagal');
});

test('server tak terjangkau memberi pesan jelas, bukan masuk diam-diam', async () => {
  const els = {
    loginUsername: makeEl({ value: 'uji' }),
    loginPassword: makeEl({ value: 'rahasia123' }),
    authError: makeEl(),
  };
  const { ctx, store } = run({
    els,
    fetch: () => { throw new Error('network'); },
  });
  ctx.showApp = () => { throw new Error('tidak boleh membuka aplikasi'); };
  ctx.render = () => {};
  ctx.SupervisiVps.install();

  ctx.doLogin();
  await flush();

  assert.ok(/hubungi server/i.test(els.authError.textContent));
  assert.ok(!('supervisi_token_v1' in store));
});

// ---------------------------------------------------------------- DAFTAR
test('daftar memakai kode aktivasi di server, peran dari kode', async () => {
  const els = {
    regActivationCode: makeEl({ value: 'sv-uji-0003' }),
    regNama: makeEl({ value: 'Pengawas Baru' }),
    regUsername: makeEl({ value: 'baru' }),
    regMadrasah: makeEl({ value: 'MTs B' }),
    regPassword: makeEl({ value: 'rahasia123' }),
    regConfirm: makeEl({ value: 'rahasia123' }),
    authError: makeEl(),
    authSuccess: makeEl(),
  };
  const { ctx, store, calls } = run({
    els,
    fetch: () => ({ ok: true, status: 200, json: () => Promise.resolve({
      ok: true, user_id: 'uid-2', username: 'baru', fullname: 'Pengawas Baru',
      role: 'kepala', madrasah: 'MTs B', license_code: 'SV-UJI-0003',
      must_change_password: false, token: 'TOKEN-2',
    }) }),
  });
  ctx.showApp = () => {};
  ctx.render = () => {};
  ctx.SupervisiVps.install();

  ctx.doRegister();
  await flush();

  assert.ok(/\/activate$/.test(calls[0].url));
  assert.strictEqual(calls[0].body.code, 'SV-UJI-0003', 'kode harus dinormalisasi ke huruf besar');
  assert.strictEqual(calls[0].body.fullname, 'Pengawas Baru');
  assert.ok(/Kepala Madrasah/.test(els.authSuccess.textContent), 'peran dari server harus ditampilkan');
  assert.ok(!('supervisi_users' in store));
});

test('daftar menolak password kurang dari 8 karakter sebelum memanggil server', async () => {
  const els = {
    regActivationCode: makeEl({ value: 'SV-1' }),
    regNama: makeEl({ value: 'A' }),
    regUsername: makeEl({ value: 'abc' }),
    regPassword: makeEl({ value: 'pendek' }),
    regConfirm: makeEl({ value: 'pendek' }),
    authError: makeEl(),
    authSuccess: makeEl(),
  };
  const { ctx, calls } = run({ els });
  ctx.SupervisiVps.install();
  ctx.doRegister();
  await flush();
  assert.strictEqual(calls.length, 0, 'tidak boleh memanggil server');
  assert.ok(/delapan|8/.test(els.authError.textContent));
});

// ---------------------------------------------------------------- SESI
test('tanpa token aplikasi menampilkan login, bukan masuk otomatis', () => {
  const { ctx } = run({});
  let loginShown = false;
  ctx.showLogin = () => { loginShown = true; };
  ctx.showApp = () => { throw new Error('tidak boleh membuka aplikasi'); };
  ctx.SupervisiVps.install();
  ctx.checkAuth();
  assert.strictEqual(loginShown, true);
});

test('sesi diverifikasi ke server dan akun nonaktif langsung dikeluarkan', async () => {
  const { ctx, store } = run({
    storage: {
      supervisi_token_v1: 'TOKEN-LAMA',
      supervisi_session: JSON.stringify({ username: 'uji', nama: 'Uji', role: 'pengawas' }),
    },
    fetch: () => ({ ok: false, status: 401, json: () => Promise.resolve({ ok: false, error: 'akun dinonaktifkan' }) }),
  });
  let loginShown = false;
  ctx.showLogin = () => { loginShown = true; };
  ctx.hideApp = () => {};
  ctx.showApp = (s) => { ctx._cacheShown = s; };
  ctx.SupervisiVps.install();

  ctx.checkAuth();
  await flush();

  assert.ok(loginShown, 'harus kembali ke halaman login');
  assert.ok(!('supervisi_token_v1' in store), 'token harus dihapus');
  assert.ok(!('supervisi_session' in store), 'sesi harus dihapus');
});

test('sesi valid memperbarui data akun dari server', async () => {
  const { ctx, store } = run({
    storage: {
      supervisi_token_v1: 'TOKEN-LAMA',
      supervisi_session: JSON.stringify({ username: 'uji', nama: 'Nama Lama', role: 'pengawas' }),
    },
    fetch: () => ({ ok: true, status: 200, json: () => Promise.resolve({
      ok: true, user_id: 'uid-1', username: 'uji', fullname: 'Nama Baru',
      role: 'kepala', madrasah: 'MTs C', must_change_password: false, token: 'TOKEN-BARU',
    }) }),
  });
  ctx.showLogin = () => { throw new Error('tidak boleh ke login'); };
  ctx.hideApp = () => {};
  ctx.showApp = () => {};
  ctx.SupervisiVps.install();

  ctx.checkAuth();
  await flush();

  const sess = JSON.parse(store['supervisi_session']);
  assert.strictEqual(sess.nama, 'Nama Baru');
  assert.strictEqual(sess.role, 'kepala');
  assert.strictEqual(store['supervisi_token_v1'], 'TOKEN-BARU');
});

// ---------------------------------------------------------------- WAJIB GANTI
test('password sementara memaksa ganti password sebelum masuk', async () => {
  const els = {
    loginUsername: makeEl({ value: 'uji' }),
    loginPassword: makeEl({ value: 'sementara123' }),
    authError: makeEl(),
    authCard: makeEl(),
  };
  const { ctx } = run({
    els,
    fetch: () => ({ ok: true, status: 200, json: () => Promise.resolve({
      ok: true, user_id: 'uid-1', username: 'uji', fullname: 'Uji', role: 'pengawas',
      must_change_password: true, token: 'TOKEN-1',
    }) }),
  });
  ctx.hideApp = () => {};
  ctx.showApp = () => { throw new Error('tidak boleh langsung masuk aplikasi'); };
  ctx.render = () => {};
  ctx.SupervisiVps.install();

  ctx.doLogin();
  await flush();

  assert.ok(/Ganti Password/.test(els.authCard.innerHTML));
  assert.ok(/Password Sementara/.test(els.authCard.innerHTML));
});

// ---------------------------------------------------------------- KELOLA AKUN
test('Kelola Akun menyatakan akun tersimpan di server (bukan browser)', () => {
  const { ctx } = run({
    fetch: () => ({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, accounts: [] }) }),
  });
  ctx.SupervisiVps.install();
  const html = ctx.renderManageAccounts();
  assert.ok(/tersimpan di server/i.test(html), 'harus menyebut akun di server');
  assert.ok(!/tersimpan di browser ini/i.test(html), 'tidak boleh menyebut akun lokal browser');
  assert.ok(/Data supervisi tetap tersimpan lokal/i.test(html), 'harus menegaskan data supervisi lokal');
});

test('Kode Aktivasi menyatakan kode di server dan satu kode satu akun', () => {
  const { ctx } = run({
    fetch: () => ({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, codes: [] }) }),
  });
  ctx.activationAdminTab = 'codes';
  ctx.SupervisiVps.install();
  const html = ctx.renderActivationCodes();
  assert.ok(/Kode disimpan di server/i.test(html));
  assert.ok(/satu akun/i.test(html));
});

test('reset password admin mengirim permintaan ke server', async () => {
  const els = {
    managedPassword: makeEl({ value: 'baru12345' }),
    managedPasswordConfirm: makeEl({ value: 'baru12345' }),
    accountEditor: makeEl(),
  };
  const { ctx, calls } = run({
    els,
    storage: { supervisi_token_v1: 'TOKEN-ADMIN' },
    fetch: () => ({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, username: 'uji' }) }),
  });
  ctx.SupervisiVps.install();
  ctx.SupervisiVps.savePassword(null, 'uid-2');
  await flush();

  assert.ok(/\/account-reset$/.test(calls[0].url));
  assert.strictEqual(calls[0].body.new_password, 'baru12345');
  assert.strictEqual(calls[0].headers.Authorization, 'Bearer TOKEN-ADMIN');
});

// ---------------------------------------------------------------- DATA LOKAL
test('modul auth tidak menyentuh kunci data supervisi', () => {
  const keys = [
    'supervisi_data_v1', 'supervisi_madrasah', 'supervisi_guru', 'supervisi_pengawas',
    'supervisi_indikator', 'supervisi_ta_laporan',
  ];
  keys.forEach((k) => {
    assert.ok(SRC.indexOf(k) === -1, 'auth-vps.js tidak boleh menyentuh ' + k);
  });
});

test('tidak ada endpoint unggah data di modul klien', () => {
  ['sync', 'upload', 'dataset', 'backup_push', 'user_data'].forEach((bad) => {
    assert.ok(SRC.toLowerCase().indexOf(bad) === -1, 'tidak boleh ada jalur "' + bad + '"');
  });
});