"use strict";

const ROLES = new Set(["admin", "supervisor", "user"]);

function requireString(value, field, min, max) {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const out = value.trim();
  if (out.length < min || out.length > max) throw new Error(`${field} length must be ${min}-${max}`);
  return out;
}
function normalizeUsername(value) {
  const username = requireString(value, "username", 3, 64).normalize("NFKC").toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(username)) throw new Error("username has invalid characters");
  return username;
}
function usernameToEmail(value) { return `${normalizeUsername(value)}@accounts.supervisi.invalid`; }
function validatePassword(value) {
  if (typeof value !== "string" || value.length < 10 || value.length > 128) throw new Error("password length must be 10-128");
  return value;
}
function validateRole(value) {
  if (!ROLES.has(value)) throw new Error("invalid role");
  return value;
}
function validateCode(value) { return requireString(value, "code", 8, 128); }
module.exports = {ROLES, normalizeUsername, usernameToEmail, validatePassword, validateRole, validateCode, requireString};
