/* Supervisi cloud client (opt-in). Requires Firebase compat auth, firestore and functions. */
(function (w) {
  'use strict';

  var DATA_KEYS = [
    'supervisi_data_v1', 'supervisi_madrasah', 'supervisi_madrasah_ra',
    'supervisi_guru', 'supervisi_guru_ra', 'supervisi_pengawas',
    'supervisi_indikator', 'supervisi_kokurikuler',
    'supervisi_pembelajaran_ra_v1', 'supervisi_ekstrakurikuler',
    'supervisi_iklim_madrasah', 'supervisi_ta_laporan'
  ];
  var KEY_SET = Object.create(null);
  DATA_KEYS.forEach(function (k) { KEY_SET[k] = true; });
  var PREFIX = '__supervisi_cloud_v1__:';
  var state = { started: false, uid: null, profile: null, auth: null, db: null, fn: null,
    unsub: null, originals: null, revisions: Object.create(null), applying: false,
    timers: Object.create(null), conflicts: Object.create(null), pending: Object.create(null), generation: 0 }; 

  function normalizeUsername(value) {
    var u=String(value || '').trim().normalize('NFKC').toLowerCase();
    if(u.length<3||u.length>64||!/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(u)) throw new Error('Username 3–64 karakter; gunakan huruf kecil, angka, titik, garis bawah, atau tanda hubung, tanpa simbol di awal/akhir.');
    return u;
  }
  function usernameEmail(value) {
    return normalizeUsername(value) + '@accounts.supervisi.invalid';
  }
  function cacheKey(uid, key) { return PREFIX + uid + ':' + key; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function callable(name, data) { return state.fn.httpsCallable(name)(data || {}).then(function (r) { return r && r.data; }); }
  function names() { return Object.assign({ register: 'registerAccount', profile: 'getAccount', listAccounts: 'listAccounts', updateAccount: 'editAccount', resetPassword: 'resetAccountPassword', deleteAccount: 'deleteAccount', issueCode: 'issueRegistrationCode' }, w.SUPERVISI_CLOUD_FUNCTIONS || {}); }
  function friendly(e) {
    var code = String(e && e.code || '').replace('functions/', '').replace('auth/', '');
    var map = { 'invalid-credential':'Username atau password salah.', 'user-not-found':'Username atau password salah.', 'wrong-password':'Username atau password salah.', 'email-already-in-use':'Username sudah digunakan.', 'permission-denied':'Akses ditolak oleh server.', 'unauthenticated':'Sesi berakhir. Silakan login kembali.', 'unavailable':'Layanan cloud sedang tidak tersedia.' };
    return map[code] || (e && e.message) || 'Terjadi kesalahan pada layanan cloud.';
  }
  function setError(id, message) { var el = document.getElementById(id); if (el) { el.textContent = message; el.style.display = message ? 'block' : 'none'; } }
  function setStatus(text, kind) {
    var el = document.getElementById('supervisiCloudStatus');
    if (el) { el.textContent = text; el.setAttribute('data-state', kind || 'info'); }
  }
  function ensurePanel() {
    if (!state.uid || document.getElementById('supervisiCloudPanel')) return;
    var host = document.getElementById('appLayout') || document.body;
    var p = document.createElement('div'); p.id = 'supervisiCloudPanel';
    p.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:9998;background:#fff;border:1px solid #cbd5e1;border-radius:9px;padding:9px 12px;box-shadow:0 3px 12px #0002;font:12px sans-serif;max-width:340px';
    p.innerHTML = '<strong>☁ Akun terpusat</strong> <span id="supervisiCloudStatus" aria-live="polite">• Data lokal perangkat ini</span>';
    host.appendChild(p);
  }
  function removePanel() { var p = document.getElementById('supervisiCloudPanel'); if (p) p.remove(); }

  function installStorageGateway() {
    if (state.originals) return;
    var proto = w.Storage && w.Storage.prototype;
    if (!proto) throw new Error('Storage API tidak tersedia.');
    state.originals = { getItem: proto.getItem, setItem: proto.setItem, removeItem: proto.removeItem };
    proto.getItem = function (key) {
      if (state.uid && KEY_SET[key]) return state.originals.getItem.call(this, cacheKey(state.uid, key));
      return state.originals.getItem.call(this, key);
    };
    proto.setItem = function (key, value) {
      if (state.uid && KEY_SET[key]) {
        state.originals.setItem.call(this, cacheKey(state.uid, key), String(value));
        if (!state.applying) queueWrite(key, String(value));
        return;
      }
      return state.originals.setItem.call(this, key, value);
    };
    proto.removeItem = function (key) {
      if (state.uid && KEY_SET[key]) {
        state.originals.removeItem.call(this, cacheKey(state.uid, key));
        if (!state.applying) queueWrite(key, null);
        return;
      }
      return state.originals.removeItem.call(this, key);
    };
  }
  function rawGet(key) { return state.originals.getItem.call(w.localStorage, key); }
  function rawSet(key, value) { state.originals.setItem.call(w.localStorage, key, value); }
  function rawRemove(key) { state.originals.removeItem.call(w.localStorage, key); }

  function queueWrite() {
    /* Deliberately local-only: the storage gateway already saved into the UID namespace. */
    setStatus('• Data lokal perangkat ini', 'local');
  }


  function showCloudLogin() {
    if (typeof w.hideApp === 'function') w.hideApp();
    var card = document.getElementById('authCard'); if (!card) return;
    card.innerHTML = '<h2>🔐 Login Cloud</h2><p class="auth-subtitle">Data akun diverifikasi oleh server</p><div class="auth-error" id="authError"></div><div class="form-group"><label>Username</label><input id="loginUsername" autocomplete="username"></div><div class="form-group"><label>Password</label><input id="loginPassword" type="password" autocomplete="current-password"></div><button class="btn-auth" onclick="doLogin()">Login</button><div class="auth-link">Belum punya akun? <a onclick="showRegister()">Daftar dengan kode akun</a></div>';
  }
  function showCloudRegister() {
    if (typeof w.hideApp === 'function') w.hideApp();
    var card = document.getElementById('authCard'); if (!card) return;
    card.innerHTML = '<h2>📝 Daftar Akun Cloud</h2><div class="auth-error" id="authError"></div><div class="auth-success" id="authSuccess"></div><div class="form-group"><label>Kode akun (sekali pakai)</label><input id="regActivationCode"></div><div class="form-group"><label>Nama lengkap</label><input id="regNama"></div><div class="form-group"><label>Username</label><input id="regUsername" autocomplete="username"></div><div class="form-group"><label>Role</label><select id="regRole"><option value="pengawas">Pengawas</option><option value="kepala">Kepala Madrasah</option></select></div><div class="form-group"><label>Password (minimal 8 karakter)</label><input id="regPassword" type="password" minlength="8" autocomplete="new-password"></div><div class="form-group"><label>Konfirmasi password</label><input id="regConfirm" type="password" minlength="8" autocomplete="new-password"></div><button class="btn-auth" onclick="doRegister()">Daftar</button><div class="auth-link">Sudah punya akun? <a onclick="showLogin()">Login</a></div>';
  }
  async function login() {
    setError('authError', '');
    try { var email = usernameEmail(document.getElementById('loginUsername').value); var password = document.getElementById('loginPassword').value; if (!password) throw new Error('Password wajib diisi.'); await state.auth.signInWithEmailAndPassword(email, password); }
    catch (e) { setError('authError', friendly(e)); }
  }
  async function register() {
    setError('authError', '');
    try {
      var password = document.getElementById('regPassword').value, confirm = document.getElementById('regConfirm').value;
      if (password.length < 8) throw new Error('Password minimal 8 karakter.'); if (password !== confirm) throw new Error('Konfirmasi password tidak cocok.');
      var username = normalizeUsername(document.getElementById('regUsername').value); usernameEmail(username);
      await callable(names().register, { code: document.getElementById('regActivationCode').value.trim(), nama: document.getElementById('regNama').value.trim(), role: document.getElementById('regRole').value, username: username, password: password });
      var suc = document.getElementById('authSuccess'); if (suc) { suc.textContent = 'Registrasi berhasil. Silakan login.'; suc.style.display = 'block'; } setTimeout(showCloudLogin, 800);
    } catch (e) { setError('authError', friendly(e)); }
  }
  async function logout() { if (w.confirm && !w.confirm('Yakin ingin logout?')) return; await state.auth.signOut(); }
  async function changePassword() {
    var err=document.getElementById('ubahError'), suc=document.getElementById('ubahSuccess');
    if(err)err.style.display='none'; if(suc)suc.style.display='none';
    try {
      var oldPass=document.getElementById('oldPass').value, next=document.getElementById('newPass').value, confirmNext=document.getElementById('confirmNewPass').value;
      if(next.length<8)throw new Error('Password baru minimal 8 karakter.'); if(next!==confirmNext)throw new Error('Konfirmasi password baru tidak cocok.');
      var user=state.auth.currentUser; if(!user)throw new Error('Sesi berakhir. Silakan login kembali.');
      var credential=w.firebase.auth.EmailAuthProvider.credential(user.email,oldPass);
      await user.reauthenticateWithCredential(credential); await user.updatePassword(next);
      if(suc){suc.textContent='Password berhasil diubah.';suc.style.display='block';}
      ['oldPass','newPass','confirmNewPass'].forEach(function(id){var el=document.getElementById(id);if(el)el.value='';});
    } catch(e){if(err){err.textContent=friendly(e);err.style.display='block';}}
  }

  async function enterUser(user) {
    try {
      var profile = await callable(names().profile, {}); if (!profile || profile.disabled || !profile.uid) throw new Error('Profil belum diizinkan oleh server.');
      state.uid = user.uid; state.generation++; state.profile = profile; ensurePanel(); setStatus('• Data lokal perangkat ini','local');
      var session = { uid:user.uid, username:profile.username, nama:profile.name || profile.nama || profile.username, role:profile.role };
      if (typeof w.showApp === 'function') w.showApp(session); if (typeof w.render === 'function') w.render();
    } catch (e) { await state.auth.signOut(); showCloudLogin(); setError('authError', friendly(e)); }
  }
  function leaveUser() {
    Object.keys(state.timers).forEach(function (k) { clearTimeout(state.timers[k]); }); state.timers = Object.create(null);
    if (state.unsub) state.unsub(); state.unsub = null; state.generation++; state.uid = null; state.profile = null; state.revisions = Object.create(null); state.pending=Object.create(null); state.conflicts = Object.create(null); removePanel(); showCloudLogin();
  }
  function migrateLegacy() {
    if (!state.uid || !w.confirm('Impor data lama hanya ke penyimpanan lokal akun ini pada perangkat ini? Data tidak dikirim ke server.')) return;
    var backup={createdAt:new Date().toISOString(),values:{}}, found=[];
    DATA_KEYS.forEach(function(k){var v=rawGet(k);if(v!=null){backup.values[k]=v;found.push(k);}});
    if(!found.length){w.alert('Tidak ada data aplikasi lama untuk diimpor.');return;}
    rawSet(PREFIX+'local-import-backup:'+Date.now(),JSON.stringify(backup));
    found.forEach(function(k){rawSet(cacheKey(state.uid,k),backup.values[k]);});
    w.alert('Impor lokal selesai. Data tidak dikirim ke server. Muat ulang tampilan bila diperlukan.');
  }


  var issuedCodes=[];
  function codeShell() { return '<div class="card"><h2>🔑 Kode Registrasi Cloud</h2><p>Kode diterbitkan server dan hanya ditampilkan sekali. Tidak ada sinkronisasi GitHub/local yang menjadi sumber otoritas.</p><div class="btn-group"><button class="btn btn-primary" onclick="issueActivationCode(\'pengawas\')">+ Kode Pengawas</button><button class="btn btn-success" onclick="issueActivationCode(\'kepala\')">+ Kode Kepala</button><button class="btn btn-info" onclick="issueBulkActivationCodes()">+ Terbitkan 10 Kode</button></div><div id="cloudIssuedCodes" style="margin-top:15px">'+(issuedCodes.length?issuedCodes.map(function(x,i){return '<div><code>'+esc(x.code)+'</code> — '+esc(x.role)+' <button onclick="copyActivationCode('+i+')">Salin</button></div>';}).join(''):'<p>Belum ada kode yang diterbitkan pada sesi ini.</p>')+'</div></div>'; }
  async function issueCode(role) { try { var r=await callable(names().issueCode,{role:role}); if(!r||!r.code)throw new Error('Server tidak mengembalikan kode.'); issuedCodes.unshift({code:r.code,role:role}); if(typeof w.render==='function')w.render(); return r.code; } catch(e){w.alert(friendly(e));return null;} }
  async function issueBulkCodes() { var role=w.prompt('Role untuk 10 kode: pengawas atau kepala','pengawas'); if(role==null)return; role=role.trim().toLowerCase(); if(['pengawas','kepala'].indexOf(role)<0){w.alert('Role harus pengawas atau kepala.');return;} for(var i=0;i<10;i++){if(!await issueCode(role))break;} }
  function copyCode(index) { var c=issuedCodes[index];if(!c)return; if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(c.code).then(function(){w.alert('Kode disalin.');},function(){w.prompt('Salin kode:',c.code);});else w.prompt('Salin kode:',c.code); }
  function unsupportedCodeMutation(){w.alert('Kode sekali pakai tidak dapat diedit, dibuka kembali, atau dihapus dari browser. Status dijaga oleh server.');}
  function adminShell() { setTimeout(loadAccounts, 0); return '<div class="card"><h2>👥 Kelola Akun Cloud</h2><p>Daftar dan perubahan akun berasal dari server.</p><div class="form-group"><label>Pencarian</label><input id="cloudAccountSearch" oninput="SupervisiCloud.filterAccounts(this.value)"></div><div id="cloudAccounts">Memuat…</div><div id="accountEditor"></div></div>'; }
  var accountRows = [];
  async function loadAccounts() { var el=document.getElementById('cloudAccounts'); if(!el)return; try { var r=await callable(names().listAccounts, {}); accountRows=Array.isArray(r)?r:(r.accounts||[]); drawAccounts(''); } catch(e){el.textContent='Gagal memuat akun: '+friendly(e);} }
  function drawAccounts(q) { var el=document.getElementById('cloudAccounts'); if(!el)return; q=String(q||'').toLowerCase(); var rows=accountRows.filter(function(a){return [a.name,a.nama,a.username,a.role].join(' ').toLowerCase().indexOf(q)>=0;}); el.innerHTML='<div style="overflow:auto"><table class="instrumen-table"><tr><th>Nama</th><th>Username</th><th>Role</th><th>Aksi</th></tr>'+rows.map(function(a){var id=esc(a.uid);return '<tr><td>'+esc(a.name||a.nama)+'</td><td>'+esc(a.username)+'</td><td>'+esc(a.role)+'</td><td><button onclick="SupervisiCloud.editAccount(\''+id+'\')">Edit</button> <button onclick="SupervisiCloud.resetAccount(\''+id+'\')">Reset</button> <button onclick="SupervisiCloud.deleteAccount(\''+id+'\')">Hapus</button></td></tr>';}).join('')+'</table></div>'; }
  function editAccount(uid) { var a=accountRows.find(function(x){return x.uid===uid;}), host=document.getElementById('accountEditor'); if(!a||!host)return; host.innerHTML='<h3>Edit akun</h3><input id="cloudEditName" value="'+esc(a.name||a.nama)+'"><select id="cloudEditRole">'+['admin','pengawas','kepala'].map(function(r){return '<option '+(a.role===r?'selected':'')+'>'+r+'</option>';}).join('')+'</select><button onclick="SupervisiCloud.saveAccount(\''+esc(uid)+'\')">Simpan</button>'; }
  async function saveAccount(uid) { try { await callable(names().updateAccount,{uid:uid,nama:document.getElementById('cloudEditName').value.trim(),role:document.getElementById('cloudEditRole').value}); await loadAccounts(); } catch(e){w.alert(friendly(e));} }
  async function resetAccount(uid) { var p=w.prompt('Password baru (minimal 8 karakter):'); if(p==null)return; if(p.length<8){w.alert('Password minimal 8 karakter.');return;} try{await callable(names().resetPassword,{uid:uid,newPassword:p});w.alert('Password diperbarui.');}catch(e){w.alert(friendly(e));} }
  async function deleteAccount(uid) { if(!w.confirm('Hapus akun ini? Tindakan ini diproses dan dijaga oleh server.'))return; try{await callable(names().deleteAccount,{uid:uid});await loadAccounts();}catch(e){w.alert(friendly(e));} }

  function overrideLegacy() {
    w.checkAuth = function () { var u=state.auth.currentUser; if(u) enterUser(u); else showCloudLogin(); };
    w.showLogin=showCloudLogin; w.showRegister=showCloudRegister; w.doLogin=login; w.doRegister=register; w.doLogout=logout; w.doUbahPassword=changePassword;
    w.getSession=function(){ return state.uid && state.profile ? {uid:state.uid,username:state.profile.username,nama:state.profile.name||state.profile.nama,role:state.profile.role} : null; };
    w.saveSession=function(){}; w.clearSession=function(){}; w.getUsers=function(){return[];}; w.saveUsers=function(){throw new Error('Akun cloud hanya dapat diubah melalui server.');}; w.initDefaultAdmin=function(){};
    w.renderManageAccounts=adminShell; w.editManagedAccount=function(){return loadAccounts();}; w.saveManagedAccount=function(e){if(e)e.preventDefault();}; w.resetManagedAccountPassword=function(){return loadAccounts();}; w.saveManagedAccountPassword=function(e){if(e)e.preventDefault();}; w.deleteManagedAccount=function(){return loadAccounts();};
    w.renderActivationCodes=codeShell; w.showActivationSync=function(){var app=document.getElementById('app');if(app)app.innerHTML=codeShell();}; w.issueActivationCode=issueCode; w.issueBulkActivationCodes=issueBulkCodes; w.copyActivationCode=copyCode; w.editActivationCode=unsupportedCodeMutation; w.deleteActivationCode=unsupportedCodeMutation;
  }
  function start() {
    if (state.started) return Promise.resolve(); state.started=true;
    if (!w.SUPERVISI_CLOUD_ENABLED) return Promise.resolve(false);
    try {
      if (!w.firebase || !w.firebase.auth || !w.firebase.firestore || !w.firebase.functions) throw new Error('Firebase Auth/Firestore/Functions SDK belum tersedia.');
      if (!w.firebase.appCheck) throw new Error('Firebase App Check SDK belum tersedia.');
      var provider=w.SUPERVISI_APP_CHECK_PROVIDER;
      if (!provider) {
        if (!w.SUPERVISI_APP_CHECK_SITE_KEY) throw new Error('Konfigurasi App Check belum tersedia.');
        if (!w.firebase.appCheck.ReCaptchaV3Provider) throw new Error('Provider Firebase App Check tidak tersedia.');
        provider=new w.firebase.appCheck.ReCaptchaV3Provider(w.SUPERVISI_APP_CHECK_SITE_KEY);
      } else if (typeof provider==='function') provider=provider(w.firebase);
      if (!provider) throw new Error('Provider App Check tidak valid.');
      w.firebase.appCheck().activate(provider, true);
      state.auth=w.firebase.auth(); state.db=w.firebase.firestore(); state.fn=w.firebase.functions(); installStorageGateway(); overrideLegacy();
      state.auth.onAuthStateChanged(function(u){ if(u)enterUser(u); else leaveUser(); }); return Promise.resolve(true);
    } catch(e) { state.started=false; if(w.console)console.error('[SupervisiCloud]',e); showCloudLogin(); setError('authError','Mode cloud belum tersedia: '+friendly(e)); return Promise.resolve(false); }
  }

  w.SupervisiCloud = { start:start, normalizeUsername:normalizeUsername, usernameEmail:usernameEmail, dataKeys:DATA_KEYS.slice(), cacheKey:cacheKey, migrateLegacy:migrateLegacy, filterAccounts:drawAccounts, editAccount:editAccount, saveAccount:saveAccount, resetAccount:resetAccount, deleteAccount:deleteAccount, _state:state };
})(window);
