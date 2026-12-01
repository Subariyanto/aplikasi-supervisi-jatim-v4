"use strict";
const test = require("node:test"); const assert = require("node:assert/strict"); const v = require("../src/validation"); const a = require("../src/auth");
test("normalizes username and maps deterministic synthetic email", () => assert.equal(v.usernameToEmail(" Alice-01 "), "alice-01@accounts.supervisi.invalid"));
test("rejects unsafe username", () => assert.throws(() => v.normalizeUsername("a@b.com")));
test("password policy", () => { assert.throws(() => v.validatePassword("short")); assert.equal(v.validatePassword("long-enough-password"), "long-enough-password"); });
test("auth gates", () => { assert.throws(() => a.requireSignedIn({}), /UNAUTHENTICATED/); assert.throws(() => a.requireAdmin({auth:{uid:"u",token:{}}}), /PERMISSION_DENIED/); assert.equal(a.requireAdmin({auth:{uid:"u",token:{admin:true}}}), "u"); });
