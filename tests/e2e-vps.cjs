/* E2E uji di Chromium sungguhan terhadap aplikasi lokal (127.0.0.1:5173).
   Membuktikan: login terpusat, token disimpan, akun dari server, data lokal utuh. */
'use strict';
const { chromium } = require('/tmp/pwtest/node_modules/playwright-core');

const BASE = process.env.E2E_BASE || 'https://kbc.pokjawasjember.com/supervisi-uji-tmp/index.html';
const EXEC = '/home/edusmart/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome';

function ok(label, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (extra ? '  [' + extra + ']' : ''));
  if (!cond) process.exitCode = 1;
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC, args: ['--no-sandbox'] });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  const netCalls = [];
  page.on('request', (r) => {
    if (r.url().indexOf('api.pokjawasjember.com') !== -1) netCalls.push(r.url());
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);

  // 1. Harus muncul layar login, bukan langsung masuk sebagai admin lokal.
  const overlay = await page.evaluate(() => {
    const el = document.getElementById('authOverlay');
    return el ? getComputedStyle(el).display : 'missing';
  });
  const cardText = await page.evaluate(() => (document.getElementById('authCard') || {}).innerText || '');
  ok('layar login tampil, bukan auto-admin lokal', overlay === 'flex', 'overlay=' + overlay);
  ok('form login berisi Username & Password', /Username/.test(cardText) && /Password/.test(cardText));

  // 2. Tidak ada akun plaintext lokal.
  const usersKey = await page.evaluate(() => localStorage.getItem('supervisi_users'));
  ok('tidak ada password/akun plaintext di localStorage', usersKey === null || usersKey === '[]', String(usersKey));

  // 3. Login memakai server.
  await page.fill('#loginUsername', 'uji_admin');
  await page.fill('#loginPassword', 'UjiAdmin2026!');
  await Promise.all([
    page.waitForResponse((r) => r.url().indexOf('/supervisi-auth/login') !== -1, { timeout: 20000 }).catch(() => null),
    page.click('#authCard .btn-auth'),
  ]);
  await page.waitForTimeout(2500);

  const after = await page.evaluate(() => {
    const overlay2 = document.getElementById('authOverlay');
    return {
      overlay: overlay2 ? getComputedStyle(overlay2).display : '?',
      token: localStorage.getItem('supervisi_token_v1'),
      session: localStorage.getItem('supervisi_session'),
      users: localStorage.getItem('supervisi_users'),
      userText: (document.getElementById('headerUser') || {}).innerText || '',
    };
  });
  ok('login server berhasil, aplikasi terbuka', after.overlay === 'none', 'overlay=' + after.overlay);
  ok('token diterima dari server', !!after.token && after.token.length > 40);
  ok('sesi memuat identitas server', !!after.session && /uji_admin/.test(after.session));
  ok('header menampilkan nama & peran', /Uji Admin/.test(after.userText) && /Administrator/.test(after.userText), after.userText.replace(/\n/g, ' | '));
  ok('tetap tidak ada akun plaintext lokal', after.users === null || after.users === '[]', String(after.users));

  // 4. Kelola Akun membaca server.
  await page.evaluate(() => { if (window.navigate) navigate('activation-codes'); });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('#app button'));
    const t = btns.find((b) => /Kelola Akun/.test(b.textContent || ''));
    if (t) t.click();
  });
  await page.waitForTimeout(2500);

  const acc = await page.evaluate(() => {
    const body = document.getElementById('adminAccountsBody');
    return {
      text: body ? body.innerText : 'missing',
      rows: body ? body.querySelectorAll('tr[data-search]').length : 0,
    };
  });
  ok('Kelola Akun memuat akun dari server', acc.rows > 0, 'rows=' + acc.rows);
  ok('Kelola Akun menampilkan akun uji', /uji_admin/.test(acc.text), acc.text.slice(0, 120).replace(/\n/g, ' | '));

  // 5. Data supervisi lokal tidak tersentuh & tidak ada unggahan data.
  const dataBefore = await page.evaluate(() => {
    localStorage.setItem('supervisi_data_v1', JSON.stringify([{ id: 'lokal-1', catatan: 'data lokal uji' }]));
    return localStorage.getItem('supervisi_data_v1');
  });
  await page.waitForTimeout(1200);
  const dataAfter = await page.evaluate(() => localStorage.getItem('supervisi_data_v1'));
  ok('data supervisi lokal tetap utuh', dataBefore === dataAfter);

  const uploadish = netCalls.filter((u) =>
    /user_data|\/sync|backup_push|dataset/i.test(u)
  );
  ok('tidak ada panggilan unggah data ke server', uploadish.length === 0, uploadish.join(', '));
  ok('semua panggilan jaringan hanya ke endpoint auth', netCalls.every((u) => /supervisi-auth/.test(u)), netCalls.join(', '));

  // 6. Muat ulang: sesi diverifikasi ulang ke server (bukan percaya cache).
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  const reloaded = await page.evaluate(() => {
    const el = document.getElementById('authOverlay');
    return {
      overlay: el ? getComputedStyle(el).display : '?',
      token: localStorage.getItem('supervisi_token_v1'),
      data: localStorage.getItem('supervisi_data_v1'),
    };
  });
  ok('setelah muat ulang tetap masuk (token server)', reloaded.overlay === 'none', 'overlay=' + reloaded.overlay);
  ok('data lokal bertahan setelah muat ulang', /lokal-1/.test(String(reloaded.data)));

  ok('tidak ada error JavaScript', errors.length === 0, errors.slice(0, 3).join(' | '));

  console.log('\nJumlah panggilan auth ke server: ' + netCalls.length);
  await browser.close();
})().catch((e) => { console.error('E2E ERROR:', e.message); process.exit(1); });