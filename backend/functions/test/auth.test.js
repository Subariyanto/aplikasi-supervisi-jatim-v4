"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const a = require("../src/auth");

test("active profiles exclude disabled, pending deletion, and pending claims", () => {
  assert.equal(a.isActiveProfile({role: "user"}), true);
  for (const flag of ["disabled", "pendingDeletion", "pendingClaims"]) assert.equal(a.isActiveProfile({[flag]: true}), false);
});
test("active admin count only includes fully active admins", () => {
  assert.equal(a.isActiveAdmin({role: "admin"}), true);
  assert.equal(a.isActiveAdmin({role: "admin", disabled: true}), false);
  assert.equal(a.adminCountDelta({role: "admin"}, {role: "admin", disabled: true}), -1);
  assert.equal(a.adminCountDelta({role: "admin", disabled: true}, {role: "admin", disabled: false}), 1);
  assert.equal(a.adminCountDelta({role: "user"}, {role: "user", disabled: true}), 0);
});
test("token auth_time must meet both Auth and profile revocation timestamps", () => {
  assert.equal(a.tokenIsCurrent(100, 100000, 99999), true);
  assert.equal(a.tokenIsCurrent(100, 100001, 0), false);
  assert.equal(a.tokenIsCurrent(100, 0, 100001), false);
});
