/* =====================================================================
   Auth terpusat untuk Aplikasi Supervisi PM KBC Jatim v4
   Backend: VPS EduSmartDigital — api.pokjawasjember.com

   YANG DI SERVER : akun, kode aktivasi, status aktif, peran.
   YANG DI LOKAL  : seluruh data supervisi/madrasah/guru/penilaian.

   Prinsip keamanan:
   - Password TIDAK PERNAH disimpan di browser. Hanya token sesi.
   - Tidak ada fallback ke auth lokal plaintext. Bila server tidak dapat
     dihubungi, pengguna tidak bisa masuk (fail closed).
   - Fungsi auth lokal lama diganti seluruhnya oleh modul ini.
   ===================================================================== */
(function () {
  'use strict';

  var API = 'https://api.pokjawasjember.com/functions/v1/supervisi-auth';
  var ENABLED = true;
  var SESSION_KEY = 'supervisi_session';
  var TOKEN_KEY = 'supervisi_token_v1';
  var ROLE_LABEL = { admin: 'Administrator', pengawas: 'Pengawas', kepala: 'Kepala Madrasah' };
  var OFFLINE_MSG = 'Tidak dapat menghubungi server. Periksa koneksi internet lalu coba lagi.';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t) { try { localStorage.setItem(TOKEN_KEY, t || ''); } catch (e) {} }
  function clearToken() { try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} }

  function deviceId() {
    try {
      if (typeof deviceFingerprint === 'function') return deviceFingerprint();
    } catch (e) {}
    return 'web-unknown';
  }

  // Panggil endpoint. Melempar error dengan pesan siap tampil.
  function api(path, body, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    var t = token();
    if (opts.auth && t) headers['Authorization'] = 'Bearer ' + t;

    var req;
    try {
      req = fetch(API + '/' + path, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body || {})
      });
    } catch (e) {
      return Promise.reject(new Error(OFFLINE_MSG));
    }

    return Promise.resolve(req).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || data.ok === false) {
          var msg = data.error || 'Permintaan gagal (' + res.status + ').';
          var err = new Error(msg);
          err.status = res.status;
          throw err;
        }
        return data;
      });
    }, function () {
      throw new Error(OFFLINE_MSG);
    });
  }

  // ---------- sesi ----------
  function toSession(u) {
    return {
      username: u.username,
      nama: u.fullname || u.username,
      role: u.role || 'pengawas',
      madrasah: u.madrasah || '',
      user_id: u.user_id,
      license: u.license_code || '',
      must_change_password: !!u.must_change_password
    };
  }

  function saveSession(s) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) {}
  }
  function readSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY)) || null; } catch (e) { return null; }
  }
  function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} }

  function authError(msg) {
    var el = document.getElementById('authError');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
  }
  function authSuccess(msg) {
    var el = document.getElementById('authSuccess');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
  }

  // ---------- login / daftar ----------
  function doLogin() {
    var usernameEl = document.getElementById('loginUsername');
    var passwordEl = document.getElementById('loginPassword');
    var username = (usernameEl ? usernameEl.value : '').trim();
    var password = passwordEl ? passwordEl.value : '';
    var errEl = document.getElementById('authError');
    if (errEl) errEl.style.display = 'none';

    if (!username || !password) {
      authError('Username dan password harus diisi.');
      return;
    }

    var btn = document.querySelector('#authCard .btn-auth');
    if (btn) { btn.disabled = true; btn.textContent = 'Memeriksa…'; }

    api('login', { username: username, password: password, device: deviceId() })
      .then(function (r) {
        setToken(r.token);
        var s = toSession(r);
        saveSession(s);
        if (s.must_change_password) { showPasswordChangeRequired(s); return; }
        if (typeof showApp === 'function') showApp(s);
        if (typeof render === 'function') render();
      })
      .catch(function (e) {
        authError(e.message);
      })
      .then(function () {
        if (btn) { btn.disabled = false; btn.textContent = 'Login'; }
      });
  }

  function doRegister() {
    var g = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var code = (g('regActivationCode') || '').trim().toUpperCase();
    var nama = (g('regNama') || '').trim();
    var username = (g('regUsername') || '').trim();
    var password = g('regPassword');
    var confirm = g('regConfirm');
    var madrasah = (g('regMadrasah') || '').trim();
    var errEl = document.getElementById('authError');
    var sucEl = document.getElementById('authSuccess');
    if (errEl) errEl.style.display = 'none';
    if (sucEl) sucEl.style.display = 'none';

    if (!code || !nama || !username || !password || !confirm) {
      authError('Kode aktivasi dan semua kolom wajib diisi.');
      return;
    }
    if (username.length < 3) { authError('Username minimal 3 karakter.'); return; }
    if (!/^[A-Za-z0-9._-]+$/.test(username)) {
      authError('Username hanya boleh huruf, angka, titik, garis bawah, dan strip.');
      return;
    }
    if (password.length < 8) { authError('Password minimal 8 karakter.'); return; }
    if (password !== confirm) { authError('Konfirmasi password tidak cocok.'); return; }

    var btn = document.querySelector('#authCard .btn-auth');
    if (btn) { btn.disabled = true; btn.textContent = 'Mendaftar…'; }

    api('activate', {
      code: code, username: username, password: password,
      fullname: nama, madrasah: madrasah, device: deviceId()
    })
      .then(function (r) {
        setToken(r.token);
        var s = toSession(r);
        saveSession(s);
        authSuccess('Pendaftaran berhasil. Peran akun: ' + (ROLE_LABEL[s.role] || s.role) + '.');
        setTimeout(function () {
          if (typeof showApp === 'function') showApp(s);
          if (typeof render === 'function') render();
        }, 900);
      })
      .catch(function (e) {
        authError(e.message);
      })
      .then(function () {
        if (btn) { btn.disabled = false; btn.textContent = 'Daftar'; }
      });
  }

  // ---------- pemeriksaan sesi saat aplikasi dibuka ----------
  var verifying = false;
  function checkAuth() {
    var t = token();
    var s = readSession();

    if (!t || !s || !s.username) { clearSession(); clearToken(); if (typeof showLogin === 'function') showLogin(); return; }

    // Tampilkan dulu dari cache supaya aplikasi tidak berkedip,
    // lalu pastikan ke server bahwa akun masih aktif.
    if (typeof showApp === 'function') showApp(s);

    if (verifying) return;
    verifying = true;
    api('session', {}, { auth: true })
      .then(function (r) {
        setToken(r.token);
        var fresh = toSession(r);
        saveSession(fresh);
        if (typeof showApp === 'function') showApp(fresh);
        if (fresh.must_change_password) showPasswordChangeRequired(fresh);
      })
      .catch(function (e) {
        clearSession(); clearToken();
        if (typeof hideApp === 'function') hideApp();
        if (typeof showLogin === 'function') showLogin();
        setTimeout(function () { authError(e.message); }, 120);
      })
      .then(function () { verifying = false; });
  }

  function doLogout() {
    if (!confirm('Yakin ingin logout?')) return;
    clearSession();
    clearToken();
    if (typeof showLogin === 'function') showLogin();
  }

  // ---------- wajib ganti password ----------
  function showPasswordChangeRequired(session) {
    if (typeof hideApp === 'function') hideApp();
    var card = document.getElementById('authCard');
    if (!card) return;
    card.innerHTML =
      '<h2>🔐 Ganti Password</h2>' +
      '<p class="auth-subtitle">Password akun Anda baru direset administrator. Buat password baru sebelum melanjutkan.</p>' +
      '<div class="auth-error" id="authError" style="display:none"></div>' +
      '<div class="auth-success" id="authSuccess" style="display:none"></div>' +
      '<div class="form-group"><label>Password Sementara</label><input type="password" id="forceOldPass" autocomplete="current-password"></div>' +
      '<div class="form-group"><label>Password Baru (minimal 8 karakter)</label><input type="password" id="forceNewPass" autocomplete="new-password"></div>' +
      '<div class="form-group"><label>Konfirmasi Password Baru</label><input type="password" id="forceConfirmPass" autocomplete="new-password"></div>' +
      '<button class="btn-auth" id="btnForceChange">Simpan Password Baru</button>' +
      '<div class="auth-link"><a id="btnForceLogout">Keluar</a></div>';

    var btn = document.getElementById('btnForceChange');
    if (btn) btn.onclick = function () { submitForcedChange(session); };
    var out = document.getElementById('btnForceLogout');
    if (out) out.onclick = doLogout;
  }

  function submitForcedChange(session) {
    var oldP = (document.getElementById('forceOldPass') || {}).value || '';
    var newP = (document.getElementById('forceNewPass') || {}).value || '';
    var conf = (document.getElementById('forceConfirmPass') || {}).value || '';

    if (!oldP || !newP || !conf) { authError('Semua kolom wajib diisi.'); return; }
    if (newP.length < 8) { authError('Password baru minimal 8 karakter.'); return; }
    if (newP !== conf) { authError('Konfirmasi password tidak cocok.'); return; }

    var btn = document.getElementById('btnForceChange');
    if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan…'; }

    api('change-password', { old_password: oldP, new_password: newP }, { auth: true })
      .then(function () {
        session.must_change_password = false;
        saveSession(session);
        if (typeof showApp === 'function') showApp(session);
        if (typeof render === 'function') render();
      })
      .catch(function (e) {
        authError(e.message);
        if (btn) { btn.disabled = false; btn.textContent = 'Simpan Password Baru'; }
      });
  }

  // ---------- ubah password mandiri (menu) ----------
  function doUbahPassword() {
    var g = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var oldP = g('oldPass'), newP = g('newPass'), conf = g('confirmNewPass');
    var errEl = document.getElementById('ubahError');
    var sucEl = document.getElementById('ubahSuccess');
    if (errEl) errEl.style.display = 'none';
    if (sucEl) sucEl.style.display = 'none';

    var fail = function (m) { if (errEl) { errEl.textContent = m; errEl.style.display = 'block'; } };
    if (!oldP || !newP || !conf) { fail('Semua kolom harus diisi.'); return; }
    if (newP.length < 8) { fail('Password baru minimal 8 karakter.'); return; }
    if (newP !== conf) { fail('Konfirmasi password baru tidak cocok.'); return; }

    api('change-password', { old_password: oldP, new_password: newP }, { auth: true })
      .then(function () {
        if (sucEl) { sucEl.textContent = 'Password berhasil diubah.'; sucEl.style.display = 'block'; }
        ['oldPass', 'newPass', 'confirmNewPass'].forEach(function (id) {
          var el = document.getElementById(id); if (el) el.value = '';
        });
      })
      .catch(function (e) { fail(e.message); });
  }

  // ---------- KELOLA AKUN (server) ----------
  var accountsCache = [];

  function renderManageAccounts() {
    accountsCache = [];
    setTimeout(loadAccounts, 0);
    return '<div class="card"><h2>👥 Kelola Akun</h2>' +
      (typeof renderActivationAdminTabs === 'function' ? renderActivationAdminTabs() : '') +
      '<p style="color:#64748b;margin:10px 0 20px">Akun tersimpan di server, bukan di browser ini. ' +
      'Akun yang dibuat di laptop lain langsung tampil di sini, dan dapat dipakai login di perangkat mana pun. ' +
      'Data supervisi tetap tersimpan lokal di tiap perangkat dan tidak ikut terkirim ke server.</p>' +
      '<div class="form-group" style="margin-top:18px"><label for="adminSearch-accounts">🔎 Pencarian</label>' +
      '<input type="search" id="adminSearch-accounts" placeholder="Cari nama, username, atau peran..." autocomplete="off" ' +
      'oninput="SupervisiVps.filterAccounts(this.value)"><small id="adminSearchCount-accounts" aria-live="polite"></small></div>' +
      '<div style="overflow:auto"><table id="adminAccountsTable" class="instrumen-table"><thead><tr>' +
      '<th>Nama</th><th>Username</th><th>Peran</th><th>Status</th><th>Aksi</th></tr></thead>' +
      '<tbody id="adminAccountsBody"><tr><td colspan="5" style="text-align:center;color:#64748b">Memuat akun dari server…</td></tr></tbody>' +
      '</table></div><div id="accountEditor" style="margin-top:20px"></div></div>';
  }

  function loadAccounts() {
    api('account-list', {}, { auth: true })
      .then(function (r) {
        accountsCache = Array.isArray(r.accounts) ? r.accounts : [];
        paintAccounts(accountsCache);
      })
      .catch(function (e) {
        var body = document.getElementById('adminAccountsBody');
        if (body) body.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#b91c1c">Gagal memuat akun: ' + esc(e.message) + '</td></tr>';
      });
  }

  function currentUsername() {
    var s = readSession();
    return s && s.username ? s.username : '';
  }

  function paintAccounts(list) {
    var body = document.getElementById('adminAccountsBody');
    if (!body) return;
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="5" style="text-align:center">Belum ada akun.</td></tr>';
      return;
    }
    var me = currentUsername();
    body.innerHTML = list.map(function (a) {
      var isMe = a.username === me;
      var active = a.is_active !== false;
      return '<tr data-search="' + esc((a.fullname + ' ' + a.username + ' ' + a.role + ' ' + (a.madrasah || '')).toLowerCase()) + '">' +
        '<td>' + esc(a.fullname || '-') + (isMe ? ' <small>(Anda)</small>' : '') +
        (a.madrasah ? '<br><small style="color:#64748b">' + esc(a.madrasah) + '</small>' : '') + '</td>' +
        '<td>' + esc(a.username) + '</td>' +
        '<td>' + esc(ROLE_LABEL[a.role] || a.role) + '</td>' +
        '<td>' + (active ? 'Aktif' : '<span style="color:#b91c1c">Nonaktif</span>') +
        '<br><small style="color:#64748b">' + (a.device_count || 0) + ' perangkat</small></td>' +
        '<td style="white-space:nowrap">' +
        '<button class="btn btn-sm btn-warning" onclick="SupervisiVps.editAccount(\'' + esc(a.user_id) + '\')">✏️ Edit</button> ' +
        '<button class="btn btn-sm btn-info" onclick="SupervisiVps.resetPassword(\'' + esc(a.user_id) + '\')">🔐 Reset</button> ' +
        '<button class="btn btn-sm ' + (active ? 'btn-secondary' : 'btn-success') + '" ' + (isMe ? 'disabled title="Akun yang sedang dipakai"' : '') +
        ' onclick="SupervisiVps.toggleAccount(\'' + esc(a.user_id) + '\',' + (active ? 'false' : 'true') + ')">' + (active ? '⏸️ Nonaktifkan' : '▶️ Aktifkan') + '</button> ' +
        '<button class="btn btn-sm btn-danger" ' + (isMe ? 'disabled title="Akun yang sedang dipakai tidak dapat dihapus"' : '') +
        ' onclick="SupervisiVps.deleteAccount(\'' + esc(a.user_id) + '\')">🗑️ Hapus</button></td></tr>';
    }).join('');
    filterAccounts('');
  }

  function filterAccounts(q) {
    q = (q || '').trim().toLowerCase();
    var body = document.getElementById('adminAccountsBody');
    if (!body) return;
    var rows = body.querySelectorAll('tr[data-search]');
    var shown = 0;
    rows.forEach(function (tr) {
      var hit = !q || (tr.getAttribute('data-search') || '').indexOf(q) !== -1;
      tr.hidden = !hit;
      if (hit) shown++;
    });
    var cnt = document.getElementById('adminSearchCount-accounts');
    if (cnt) cnt.textContent = q ? ('Menampilkan ' + shown + ' dari ' + rows.length + ' akun') : (rows.length + ' akun');
  }

  function findAccount(uid) {
    for (var i = 0; i < accountsCache.length; i++) if (accountsCache[i].user_id === uid) return accountsCache[i];
    return null;
  }

  function editAccount(uid) {
    var a = findAccount(uid);
    var box = document.getElementById('accountEditor');
    if (!a || !box) return;
    var isMe = a.username === currentUsername();
    box.innerHTML = '<h3>Edit Akun: ' + esc(a.username) + '</h3>' +
      '<form onsubmit="SupervisiVps.saveAccount(event,\'' + esc(uid) + '\')">' +
      '<div class="form-group"><label for="managedName">Nama Lengkap</label><input id="managedName" required value="' + esc(a.fullname || '') + '"></div>' +
      '<div class="form-group"><label>Username</label><input disabled value="' + esc(a.username) + '"></div>' +
      '<div class="form-group"><label for="managedMadrasah">Madrasah</label><input id="managedMadrasah" value="' + esc(a.madrasah || '') + '"></div>' +
      '<div class="form-group"><label for="managedRole">Peran</label><select id="managedRole" ' + (isMe ? 'disabled' : '') + '>' +
      ['admin', 'pengawas', 'kepala'].map(function (r) {
        return '<option value="' + r + '"' + (a.role === r ? ' selected' : '') + '>' + (ROLE_LABEL[r] || r) + '</option>';
      }).join('') + '</select>' + (isMe ? '<small style="color:#64748b">Peran akun sendiri tidak dapat diubah.</small>' : '') + '</div>' +
      '<button class="btn btn-primary" type="submit">💾 Simpan</button> ' +
      '<button class="btn btn-secondary" type="button" onclick="document.getElementById(\'accountEditor\').innerHTML=\'\'">Batal</button></form>';
  }

  function saveAccount(event, uid) {
    if (event) event.preventDefault();
    var nama = (document.getElementById('managedName') || {}).value || '';
    var madrasah = (document.getElementById('managedMadrasah') || {}).value || '';
    var roleEl = document.getElementById('managedRole');
    var role = roleEl && !roleEl.disabled ? roleEl.value : null;

    if (!nama.trim()) { alert('Nama wajib diisi.'); return; }

    var payload = { user_id: uid, fullname: nama.trim(), madrasah: madrasah.trim() };
    if (role) payload.role = role;

    api('account-save', payload, { auth: true })
      .then(function () { alert('Akun berhasil diperbarui di server.'); loadAccounts(); })
      .catch(function (e) { alert('Gagal menyimpan: ' + e.message); });
  }

  function resetPassword(uid) {
    var a = findAccount(uid);
    var box = document.getElementById('accountEditor');
    if (!a || !box) return;
    box.innerHTML = '<h3>Reset Password: ' + esc(a.username) + '</h3>' +
      '<form onsubmit="SupervisiVps.savePassword(event,\'' + esc(uid) + '\')">' +
      '<div class="form-group"><label for="managedPassword">Password baru (minimal 8 karakter)</label>' +
      '<input id="managedPassword" type="password" minlength="8" required autocomplete="new-password"></div>' +
      '<div class="form-group"><label for="managedPasswordConfirm">Konfirmasi password baru</label>' +
      '<input id="managedPasswordConfirm" type="password" minlength="8" required autocomplete="new-password"></div>' +
      '<p style="color:#64748b;font-size:.85rem">Pengguna akan diminta mengganti password ini saat login berikutnya.</p>' +
      '<button class="btn btn-primary" type="submit">Simpan Password</button> ' +
      '<button class="btn btn-secondary" type="button" onclick="document.getElementById(\'accountEditor\').innerHTML=\'\'">Batal</button></form>';
  }

  function savePassword(event, uid) {
    if (event) event.preventDefault();
    var p = (document.getElementById('managedPassword') || {}).value || '';
    var c = (document.getElementById('managedPasswordConfirm') || {}).value || '';
    if (p.length < 8) { alert('Password minimal 8 karakter.'); return; }
    if (p !== c) { alert('Konfirmasi password tidak cocok.'); return; }

    api('account-reset', { user_id: uid, new_password: p }, { auth: true })
      .then(function () {
        alert('Password berhasil direset di server. Sampaikan password sementara kepada pengguna.');
        document.getElementById('accountEditor').innerHTML = '';
        loadAccounts();
      })
      .catch(function (e) { alert('Gagal reset password: ' + e.message); });
  }

  function toggleAccount(uid, active) {
    var a = findAccount(uid);
    if (!a) return;
    var msg = active ? ('Aktifkan kembali akun ' + a.username + '?') : ('Nonaktifkan akun ' + a.username + '? Pengguna tidak akan bisa login sampai diaktifkan lagi.');
    if (!confirm(msg)) return;

    api('account-active', { user_id: uid, active: !!active }, { auth: true })
      .then(function () { loadAccounts(); })
      .catch(function (e) { alert('Gagal mengubah status: ' + e.message); });
  }

  function deleteAccount(uid) {
    var a = findAccount(uid);
    if (!a) return;
    if (!confirm('Hapus akun ' + a.username + ' dari server?\n\nData supervisi di perangkat tidak terhapus, tetapi akun ini tidak bisa login lagi. Kode aktivasi yang sudah dipakai tetap terhitung terpakai.')) return;

    api('account-delete', { user_id: uid }, { auth: true })
      .then(function () { alert('Akun dihapus dari server.'); loadAccounts(); })
      .catch(function (e) { alert('Gagal menghapus akun: ' + e.message); });
  }

  // ---------- KODE AKTIVASI (server) ----------
  var codesCache = [];

  function renderActivationCodes() {
    if (typeof activationAdminTab !== 'undefined' && activationAdminTab === 'accounts') return renderManageAccounts();
    codesCache = [];
    setTimeout(loadCodes, 0);
    return '<div class="card"><h2>🔑 Kode Aktivasi</h2>' +
      '<div class="activation-admin-toolbar" style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:14px 0">' +
      (typeof renderActivationAdminTabs === 'function' ? renderActivationAdminTabs() : '') +
      '<div class="btn-group activation-admin-actions" style="margin:0">' +
      '<button class="btn btn-primary" onclick="SupervisiVps.issueCode(\'pengawas\')">+ Kode Pengawas</button>' +
      '<button class="btn btn-success" onclick="SupervisiVps.issueCode(\'kepala\')">+ Kode Kepala Madrasah</button>' +
      '<button class="btn btn-info" onclick="SupervisiVps.issueBulk()">+ Terbitkan 10 Kode</button>' +
      '<button class="btn btn-info" onclick="SupervisiVps.issueSeveral()">+ Terbitkan Kode Beberapa</button>' +
      '</div></div>' +
      '<p style="color:#64748b;margin:10px 0 20px">Kode disimpan di server. Satu kode hanya dapat dipakai untuk satu akun, ' +
      'dan akun tersebut bisa dipakai login di perangkat mana pun.</p>' +
      '<div class="form-group" style="margin-top:18px"><label for="adminSearch-codes">🔎 Pencarian</label>' +
      '<input type="search" id="adminSearch-codes" placeholder="Cari kode, pengguna, peran, atau status..." autocomplete="off" ' +
      'oninput="SupervisiVps.filterCodes(this.value)"><small id="adminSearchCount-codes" aria-live="polite"></small></div>' +
      '<div style="overflow:auto;margin-top:20px"><table id="adminCodesTable" class="instrumen-table"><thead><tr>' +
      '<th>Kode</th><th>Peran</th><th>Dipakai oleh</th><th>Status</th><th>Aksi</th></tr></thead>' +
      '<tbody id="adminCodesBody"><tr><td colspan="5" style="text-align:center;color:#64748b">Memuat kode dari server…</td></tr></tbody>' +
      '</table></div></div>';
  }

  function loadCodes() {
    api('code-list', {}, { auth: true })
      .then(function (r) {
        codesCache = Array.isArray(r.codes) ? r.codes : [];
        paintCodes(codesCache);
      })
      .catch(function (e) {
        var body = document.getElementById('adminCodesBody');
        if (body) body.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#b91c1c">Gagal memuat kode: ' + esc(e.message) + '</td></tr>';
      });
  }

  function codeStatus(c) {
    if (c.used_seats > 0) return 'Sudah dipakai';
    if (c.is_active === false) return 'Dicabut';
    if (c.expires_at && new Date(c.expires_at) < new Date()) return 'Kedaluwarsa';
    return 'Belum dipakai';
  }

  function paintCodes(list) {
    var body = document.getElementById('adminCodesBody');
    if (!body) return;
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="5" style="text-align:center">Belum ada kode aktivasi. Terbitkan lewat tombol di atas.</td></tr>';
      return;
    }
    body.innerHTML = list.map(function (c) {
      var st = codeStatus(c);
      var used = c.used_seats > 0;
      var search = (c.code + ' ' + (c.used_by || '') + ' ' + c.role + ' ' + st + ' ' + (c.note || '')).toLowerCase();
      return '<tr data-search="' + esc(search) + '">' +
        '<td style="font-family:monospace">' + esc(c.code) + '</td>' +
        '<td>' + esc(ROLE_LABEL[c.role] || c.role || 'Pengawas') + '</td>' +
        '<td>' + esc(c.used_by || '-') + '</td>' +
        '<td>' + esc(st) + (c.expires_at ? '<br><small style="color:#64748b">s.d. ' + esc(String(c.expires_at).slice(0, 10)) + '</small>' : '') + '</td>' +
        '<td style="white-space:nowrap">' +
        '<button class="btn btn-sm btn-info" title="Salin kode" onclick="SupervisiVps.copyCode(\'' + esc(c.code) + '\')">📋</button> ' +
        (used
          ? '<span style="color:#64748b;font-size:.8rem">terpakai</span>'
          : '<button class="btn btn-sm btn-warning" title="Cabut kode" onclick="SupervisiVps.revokeCode(\'' + esc(c.code) + '\')">🚫 Cabut</button> ' +
            '<button class="btn btn-sm btn-danger" title="Hapus kode" onclick="SupervisiVps.deleteCode(\'' + esc(c.code) + '\')">🗑️</button>') +
        '</td></tr>';
    }).join('');
    filterCodes('');
  }

  function filterCodes(q) {
    q = (q || '').trim().toLowerCase();
    var body = document.getElementById('adminCodesBody');
    if (!body) return;
    var rows = body.querySelectorAll('tr[data-search]');
    var shown = 0;
    rows.forEach(function (tr) {
      var hit = !q || (tr.getAttribute('data-search') || '').indexOf(q) !== -1;
      tr.hidden = !hit;
      if (hit) shown++;
    });
    var cnt = document.getElementById('adminSearchCount-codes');
    if (cnt) cnt.textContent = q ? ('Menampilkan ' + shown + ' dari ' + rows.length + ' kode') : (rows.length + ' kode');
  }

  function randomCode(role) {
    var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var s = '';
    for (var i = 0; i < 8; i++) s += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    return 'SV-' + (role === 'kepala' ? 'KAMAD' : role === 'admin' ? 'ADMIN' : 'PENGAWAS') + '-' + s;
  }

  function issueCode(role) {
    if (!confirm('Terbitkan satu kode aktivasi untuk peran ' + (ROLE_LABEL[role] || role) + '?')) return;
    var code = randomCode(role);
    api('code-issue', { codes: [code], role: role, note: '' }, { auth: true })
      .then(function (r) {
        if (r.issued > 0) {
          alert('Kode aktivasi berhasil diterbitkan:\n\n' + code + '\n\nSatu kode hanya untuk satu akun. Simpan dan berikan kepada penerima.');
          loadCodes();
        } else {
          alert('Kode gagal diterbitkan (kemungkinan bentrok). Silakan coba lagi.');
        }
      })
      .catch(function (e) { alert('Gagal menerbitkan kode: ' + e.message); });
  }

  function issueSeveral() {
    var input = prompt('Jumlah kode yang akan diterbitkan (1–200):', '10');
    if (input === null) return;
    input = input.trim();
    if (!/^\d+$/.test(input) || Number(input) < 1 || Number(input) > 200) {
      alert('Jumlah kode harus bilangan bulat antara 1 dan 200.');
      return;
    }
    issueBulk(Number(input));
  }

  function issueBulk(count) {
    count = typeof count === 'number' ? count : 10;
    var role = prompt('Peran untuk ' + count + ' kode:\nKetik pengawas atau kepala', 'pengawas');
    if (role === null) return;
    role = role.trim().toLowerCase();
    if (role !== 'pengawas' && role !== 'kepala') { alert('Peran harus pengawas atau kepala.'); return; }

    var list = [];
    for (var i = 0; i < count; i++) list.push(randomCode(role));

    api('code-issue', { codes: list, role: role, note: '' }, { auth: true })
      .then(function (r) {
        alert(r.issued + ' kode ' + role + ' berhasil diterbitkan:\n\n' + list.join('\n'));
        loadCodes();
      })
      .catch(function (e) { alert('Gagal menerbitkan kode: ' + e.message); });
  }

  function revokeCode(code) {
    if (!confirm('Cabut kode ' + code + '? Kode yang dicabut tidak bisa dipakai mendaftar.')) return;
    api('code-revoke', { codes: [code] }, { auth: true })
      .then(function () { loadCodes(); })
      .catch(function (e) { alert('Gagal mencabut kode: ' + e.message); });
  }

  function deleteCode(code) {
    if (!confirm('Hapus kode ' + code + ' dari server?')) return;
    api('code-delete', { codes: [code] }, { auth: true })
      .then(function (r) {
        if (r.skipped && r.skipped.length) {
          alert('Kode tidak dihapus karena sudah dipakai akun. Gunakan Cabut bila ingin menonaktifkannya.');
        }
        loadCodes();
      })
      .catch(function (e) { alert('Gagal menghapus kode: ' + e.message); });
  }

  function copyCode(code) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(function () { alert('Kode disalin: ' + code); },
        function () { prompt('Salin kode berikut:', code); });
    } else {
      prompt('Salin kode berikut:', code);
    }
  }

  // ---------- pemasangan ----------
  function install() {
    if (!ENABLED) return;
    // Fungsi auth lokal diganti seluruhnya.
    window.doLogin = doLogin;
    window.doRegister = doRegister;
    window.checkAuth = checkAuth;
    window.doLogout = doLogout;
    window.doUbahPassword = doUbahPassword;
    window.renderManageAccounts = renderManageAccounts;
    window.renderActivationCodes = renderActivationCodes;
    window.issueActivationCode = issueCode;
    window.issueBulkActivationCodes = issueBulk;
    window.deleteActivationCode = function (i) { var c = codesCache[i]; if (c) deleteCode(c.code); };
    window.copyActivationCode = function (i) { var c = codesCache[i]; if (c) copyCode(c.code); };
    // Cegah fallback ke auth lokal plaintext.
    window.getUsers = function () { return []; };
    window.saveUsers = function () {};
    window.initDefaultAdmin = function () {};
    // Panel akun tidak boleh diakses role selain admin.
    window.requireAccountAdmin = function () {
      var s = readSession();
      if (!s || s.role !== 'admin') {
        alert('Akses ditolak. Hanya administrator yang dapat mengelola akun.');
        return false;
      }
      return true;
    };
  }

  window.SupervisiVps = {
    ENABLED: ENABLED,
    install: install,
    api: api,
    filterAccounts: filterAccounts,
    filterCodes: filterCodes,
    editAccount: editAccount,
    saveAccount: saveAccount,
    resetPassword: resetPassword,
    savePassword: savePassword,
    toggleAccount: toggleAccount,
    deleteAccount: deleteAccount,
    issueCode: issueCode,
    issueBulk: issueBulk,
    issueSeveral: issueSeveral,
    revokeCode: revokeCode,
    deleteCode: deleteCode,
    copyCode: copyCode,
    session: readSession,
    token: token
  };
})();