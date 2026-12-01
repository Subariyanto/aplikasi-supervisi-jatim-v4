'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'cloud-client.js'), 'utf8');
function load(extra={}) {
  function Storage(){ this.map = Object.create(null); }
  Storage.prototype.getItem=function(k){ return Object.hasOwn(this.map,k)?this.map[k]:null; };
  Storage.prototype.setItem=function(k,v){ this.map[k]=String(v); };
  Storage.prototype.removeItem=function(k){ delete this.map[k]; };
  const quietConsole={log(){},warn(){},error(){}};
  const window={ Storage, localStorage:new Storage(), SUPERVISI_CLOUD_ENABLED:false, console:quietConsole, setTimeout, clearTimeout, ...extra };
  const context={window, document:{getElementById(){return null;},body:{appendChild(){}}}, console:quietConsole, setTimeout, clearTimeout, Date};
  vm.runInNewContext(source, context, {filename:'cloud-client.js'}); return window;
}
test('cloud mode is opt-in and start is inert while disabled', async()=>{
  const w=load(); assert.equal(await w.SupervisiCloud.start(), false); assert.equal(w.SupervisiCloud._state.uid,null);
});
test('normalizes usernames and derives deterministic Firebase email', ()=>{
  const api=load().SupervisiCloud;
  assert.equal(api.normalizeUsername('  Alice.Example '),'alice.example');
  assert.throws(()=>api.normalizeUsername('Jöhn Doe!'),/Username/);
  assert.equal(api.usernameEmail(' Alice.Example '),'alice.example@accounts.supervisi.invalid');
  assert.throws(()=>api.usernameEmail('a'),/Username/);
});
test('declares twelve data keys and excludes credentials', ()=>{
  const keys=load().SupervisiCloud.dataKeys;
  assert.equal(keys.length,12); assert.equal(new Set(keys).size,12);
  for(const key of ['supervisi_users','supervisi_session','supervisi_activation','supervisi_activation_codes']) assert.equal(keys.includes(key),false);
  for(const key of ['supervisi_pembelajaran_ra_v1','supervisi_madrasah_ra','supervisi_guru_ra']) assert.equal(keys.includes(key),true);
});
test('cache keys isolate users and retain logical key', ()=>{
  const api=load().SupervisiCloud;
  assert.notEqual(api.cacheKey('u1','supervisi_data_v1'),api.cacheKey('u2','supervisi_data_v1'));
  assert.match(api.cacheKey('u1','supervisi_data_v1'),/u1:supervisi_data_v1$/);
});
test('supervisory data has no server sync or subscription path', ()=>{
  assert.doesNotMatch(source, /getSyncItem|putSyncItem|onSnapshot|subscribeData|pushValue/);
  assert.match(source, /Data lokal perangkat ini/);
});
test('missing Firebase SDK fails closed without activating legacy auth', async()=>{
  const w=load({SUPERVISI_CLOUD_ENABLED:true});
  assert.equal(await w.SupervisiCloud.start(),false); assert.equal(w.SupervisiCloud._state.started,false);
});
