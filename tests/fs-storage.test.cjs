'use strict';
// Regression tests for the direct-to-hardisk storage feature in index.html.
// Extracts the FS_* block and runs it in a VM with a mock localStorage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('// ===== PENYIMPANAN LANGSUNG KE FILE HARDISK');
const end = html.indexOf('// ===== BACKUP & RESTORE =====');
assert.ok(start > 0 && end > start, 'storage block must exist before backup section');
const block = html.slice(start, end);
assert.ok(!/supervisi_users|supervisi_session|supervisi_activation|getUsers|saveUsers/i.test(block), 'storage block must not read/write credentials');

// Keys declared elsewhere in index.html are inlined here to keep the block self-contained.
const KEY_DECLS = `
const APP_KEY='supervisi_data_v1',APP_KEY_RA='supervisi_pembelajaran_ra_v1';
const MADRASAH_KEY='supervisi_madrasah',MADRASAH_KEY_RA='supervisi_madrasah_ra';
const GURU_KEY='supervisi_guru',GURU_KEY_RA='supervisi_guru_ra';
const PENGAWAS_KEY='supervisi_pengawas',INDIKATOR_KEY='supervisi_indikator';
const KOKURIKULER_KEY='supervisi_kokurikuler',EKSTRAKURIKULER_KEY='supervisi_ekstrakurikuler';
const IKLIM_MADRASAH_KEY='supervisi_iklim_madrasah',TA_LAPORAN_KEY='supervisi_ta_laporan';
`;

function load(initial = {}) {
  function Storage() { this.map = Object.assign(Object.create(null), initial); }
  Storage.prototype.getItem = function (k) { return Object.hasOwn(this.map, k) ? this.map[k] : null; };
  Storage.prototype.setItem = function (k, v) { this.map[k] = String(v); };
  Storage.prototype.removeItem = function (k) { delete this.map[k]; };
  const localStorage = new Storage();
  const quiet = { log() {}, warn() {}, error() {} };
  const window = { localStorage, isSecureContext: true, addEventListener() {}, setTimeout, clearTimeout };
  const context = {
    window, localStorage, console: quiet, setTimeout, clearTimeout, Promise, Date, JSON, Object, Array,
    String, Number, Boolean, Error, alert() {}, confirm() { return true; }, render() {},
  };
  context.window.document = { getElementById() { return null; } };
  context.document = context.window.document;
  vm.createContext(context);
  // runInContext keeps const/let bindings inside the sandbox global scope.
  vm.runInContext(KEY_DECLS + block, context, { filename: 'fs-storage.js' });
  return { window, context, localStorage };
}

test('covers all twelve data keys and never credentials', () => {
  const { window } = load();
  const keys = window.SupervisiFsStorage.dataKeys();
  assert.equal(keys.length, 12);
  assert.equal(new Set(keys).size, 12);
  for (const banned of ['supervisi_users', 'supervisi_session', 'supervisi_activation', 'supervisi_activation_codes']) {
    assert.equal(keys.includes(banned), false, banned + ' must be excluded');
  }
  assert.ok(keys.includes('supervisi_pembelajaran_ra_v1'));
  assert.ok(keys.includes('supervisi_madrasah_ra'));
  assert.ok(keys.includes('supervisi_guru_ra'));
});

test('collect produces a local-data payload with parsed values and no secrets', () => {
  const { window, localStorage } = load({
    supervisi_data_v1: JSON.stringify([{ id: 's1', nilai: 3 }]),
    supervisi_madrasah_ra: JSON.stringify([{ id: 'm-ra' }]),
    supervisi_indikator: JSON.stringify({ a: 1 }),
    supervisi_users: JSON.stringify([{ username: 'admin', password: 'x' }]),
    supervisi_session: JSON.stringify({ username: 'admin' }),
  });
  const payload = window.SupervisiFsStorage.collect();
  assert.equal(payload.format, 'local-data');
  assert.equal(payload.app, 'aplikasi-supervisi-jatim-v4');
  assert.deepEqual(payload.data.supervisi_data_v1, [{ id: 's1', nilai: 3 }]);
  assert.deepEqual(payload.data.supervisi_madrasah_ra, [{ id: 'm-ra' }]);
  assert.equal(Object.hasOwn(payload.data, 'supervisi_users'), false);
  assert.equal(Object.hasOwn(payload.data, 'supervisi_session'), false);
  assert.ok(!/"x"|evil|supervisi_users|supervisi_session/.test(JSON.stringify(payload)), 'no credential values in payload');
  assert.equal(localStorage.getItem('supervisi_users') !== null, true, 'legacy key must be left untouched');
});

test('empty detection distinguishes blank, empty-array and real data', () => {
  const { window } = load();
  const isEmpty = window.SupervisiFsStorage.isEmpty;
  assert.equal(isEmpty(null), true);
  assert.equal(isEmpty({ data: {} }), true);
  assert.equal(isEmpty({ data: { supervisi_data_v1: [] } }), true);
  assert.equal(isEmpty({ data: { supervisi_data_v1: '[]' } }), true);
  assert.equal(isEmpty({ data: { supervisi_indikator: {} } }), true);
  assert.equal(isEmpty({ data: { supervisi_data_v1: [{ id: 'x' }] } }), false);
});

test('restoring applies only known keys and ignores unknown/injected ones', () => {
  // Fresh sandbox so the helper writes to the same localStorage inspected below.
  const fresh = load({ supervisi_data_v1: JSON.stringify([]) });
  vm.runInContext('fsApplyPayload', fresh.context)({
    supervisi_data_v1: [{ id: 'restored' }],
    supervisi_users: [{ username: 'evil', password: 'p' }],
    supervisi_activation_codes: [{ code: 'X' }],
  });
  assert.deepEqual(JSON.parse(fresh.localStorage.getItem('supervisi_data_v1')), [{ id: 'restored' }]);
  assert.equal(fresh.localStorage.getItem('supervisi_users'), null);
  assert.equal(fresh.localStorage.getItem('supervisi_activation_codes'), null);
});

test('auto-save is skipped when device data is empty but the file already has data', async () => {
  const { window, context } = load({}); // localStorage empty
  let written = false;
  const fakeHandle = {
    name: 'data-supervisi.json',
    async queryPermission() { return 'granted'; },
    async createWritable() { written = true; return { async write() {}, async close() {} }; },
    async getFile() { return { size: 0, async text() { return ''; } }; },
  };
  context.fsHandle = fakeHandle;
  context.fsEnabled = true;
  context.fsFileHasData = true;
  const result = await context.fsWriteNow(true);
  assert.equal(result, false);
  assert.equal(written, false, 'auto-save must not blank a file that already holds data');
  assert.equal(context.fsStatus, 'dilewati');
  void window;
});

test('manual save still writes when the user explicitly asks', async () => {
  const { context } = load({});
  let payload = '';
  context.fsHandle = {
    name: 'data.json',
    async queryPermission() { return 'granted'; },
    async createWritable() { return { async write(t) { payload = t; }, async close() {} }; },
    async getFile() { return { size: 0, async text() { return ''; } }; },
  };
  context.fsEnabled = true;
  context.fsFileHasData = true;
  const ok = await context.fsWriteNow(false);
  assert.equal(ok, true);
  assert.equal(JSON.parse(payload).format, 'local-data');
  assert.equal(context.fsFileHasData, false);
});

test('hooks data-key writes only, and never fires without a connected file', () => {
  const { context, localStorage } = load({ supervisi_data_v1: JSON.stringify([]) });
  context.fsInstallHooks();
  // Hooks installed: setItem still works for both data and credential keys.
  localStorage.setItem('supervisi_data_v1', JSON.stringify([{ id: 1 }]));
  localStorage.setItem('supervisi_users', JSON.stringify([]));
  assert.deepEqual(JSON.parse(localStorage.getItem('supervisi_data_v1')), [{ id: 1 }]);
  assert.equal(JSON.parse(localStorage.getItem('supervisi_users')).length, 0);
  assert.equal(context.fsDirty, false, 'no scheduling while no file is connected');
});

test('metadata persists file name/last save but no payload', async () => {
  const { context, localStorage } = load({});
  context.fsHandle = { name: 'D-data.json', async queryPermission() { return 'granted'; }, async createWritable() { return { async write() {}, async close() {} }; }, async getFile() { return { size: 0, async text() { return ''; } }; } };
  context.fsEnabled = true;
  await context.fsWriteNow(false);
  const meta = JSON.parse(localStorage.getItem('supervisi_fs_meta_v1'));
  assert.equal(meta.fileName, 'D-data.json');
  assert.equal(meta.enabled, true);
  assert.ok(meta.lastSaved);
  assert.ok(!/password|supervisi_users/i.test(localStorage.getItem('supervisi_fs_meta_v1')));
});