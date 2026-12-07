'use strict';
// Regression tests for role-sensitive backup/restore in index.html.
// Functions are extracted and run in a VM so no browser is required.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFunction(name) {
  const marker = 'function ' + name + '(';
  const start = html.indexOf(marker);
  assert.ok(start >= 0, name + ' must exist in index.html');
  const open = html.indexOf('{', start);
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = open; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error('Unclosed function ' + name);
}

const source = ['applyRoleVisibility', 'exportBackup', 'importRestore']
  .map(extractFunction).join('\n');

function load(role) {
  const navs = ['backup-restore', 'activation-codes'].map((nav) => ({
    nav,
    style: {},
    classList: { contains() { return false; } },
    getAttribute(name) { return name === 'data-nav' ? this.nav : null; },
    closest() { return null; },
  }));
  const storage = Object.create(null);
  const savedUsers = [];
  const alerts = [];
  let downloadedBlob = null;
  let renders = 0;

  function Blob(parts, options) { this.parts = parts; this.options = options; }
  function FileReader() {}
  FileReader.prototype.readAsText = function (file) {
    this.onload({ target: { result: file.text } });
  };

  const context = {
    console: { log() {}, warn() {}, error() {} },
    Date, JSON, Array, Object, String, Error,
    KOKURIKULER_KEY: 'kokurikuler',
    EKSTRAKURIKULER_KEY: 'ekstrakurikuler',
    IKLIM_MADRASAH_KEY: 'iklim',
    INDIKATOR_KEY: 'indikator',
    getSession: () => ({ role }),
    getPengawas: () => [{ id: 'p1' }],
    getMadrasah: () => [{ id: 'm1' }],
    getGuru: () => [{ id: 'g1' }],
    getData: () => [{ id: 's1' }],
    getUsers: () => [{ username: 'admin' }],
    savePengawas() {}, saveMadrasah() {}, saveGuru() {}, saveData() {},
    saveUsers(users) { savedUsers.push(users); },
    localStorage: {
      getItem(key) { return Object.hasOwn(storage, key) ? storage[key] : null; },
      setItem(key, value) { storage[key] = String(value); },
    },
    document: {
      querySelectorAll(selector) { return selector === '[data-nav]' ? navs : []; },
      createElement() { return { click() {} }; },
    },
    Blob,
    URL: {
      createObjectURL(blob) { downloadedBlob = blob; return 'blob:test'; },
      revokeObjectURL() {},
    },
    FileReader,
    confirm: () => true,
    alert(message) { alerts.push(message); },
    render() { renders++; },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'backup-access.js' });
  return {
    context, navs, storage, savedUsers, alerts,
    getBackup() { return JSON.parse(downloadedBlob.parts.join('')); },
    get renders() { return renders; },
  };
}

for (const role of ['admin', 'pengawas', 'kepala']) {
  test('backup-restore is visible for ' + role + ' while activation-codes remains admin-only', () => {
    const env = load(role);
    env.context.applyRoleVisibility(role);
    const backup = env.navs.find((el) => el.nav === 'backup-restore');
    const activation = env.navs.find((el) => el.nav === 'activation-codes');
    assert.equal(backup.style.display, '', 'backup-restore should be exposed');
    assert.equal(activation.style.display, role === 'admin' ? '' : 'none');
  });
}

test('exportBackup includes users for admin', () => {
  const env = load('admin');
  env.context.exportBackup();
  assert.deepEqual(env.getBackup().users, [{ username: 'admin' }]);
});

for (const role of ['pengawas', 'kepala']) {
  test('exportBackup omits users for ' + role, () => {
    const env = load(role);
    env.context.exportBackup();
    assert.equal(Object.hasOwn(env.getBackup(), 'users'), false);
  });
}

test('importRestore permits admin to restore users', () => {
  const env = load('admin');
  const target = { files: [{ text: JSON.stringify({ users: [{ username: 'restored' }] }) }], value: 'backup.json' };
  env.context.importRestore({ target });
  assert.equal(env.savedUsers.length, 1);
  assert.deepEqual(env.savedUsers[0], [{ username: 'restored' }]);
  assert.equal(target.value, '');
});

for (const role of ['pengawas', 'kepala']) {
  test('importRestore ignores users for ' + role, () => {
    const env = load(role);
    const target = { files: [{ text: JSON.stringify({ users: [{ username: 'injected' }] }) }], value: 'backup.json' };
    env.context.importRestore({ target });
    assert.equal(env.savedUsers.length, 0, 'non-admin must not restore account data');
    assert.equal(env.renders, 1, 'ordinary restore flow should still complete');
  });
}
