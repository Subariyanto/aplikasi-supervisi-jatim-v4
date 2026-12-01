"use strict";
const {onCall, HttpsError} = require("firebase-functions/v2/https");
const {setGlobalOptions} = require("firebase-functions/v2/options");
const admin = require("firebase-admin");
const crypto = require("node:crypto");
const v = require("./validation");
const gates = require("./auth");

admin.initializeApp();
setGlobalOptions({region: "us-central1", maxInstances: 50, enforceAppCheck: true});
const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

function fail(err) {
  if (err instanceof HttpsError) throw err;
  const map = {UNAUTHENTICATED: "unauthenticated", PERMISSION_DENIED: "permission-denied"};
  if (map[err.message]) throw new HttpsError(map[err.message], err.message);
  if (/must|invalid|required|length|serializable|characters/.test(err.message || "")) throw new HttpsError("invalid-argument", err.message);
  console.error(err);
  throw new HttpsError("internal", "Operation failed");
}
function callable(handler) { return onCall(async req => { try { return await handler(req); } catch (e) { return fail(e); } }); }
async function signedUid(req) {
  const uid = gates.requireSignedIn(req);
  const [profile, user] = await Promise.all([db.collection("profiles").doc(uid).get(), admin.auth().getUser(uid)]);
  if (!profile.exists) throw new HttpsError("permission-denied", "Active profile required");
  const p = profile.data();
  if (!gates.isActiveProfile(p) || user.disabled) throw new HttpsError("permission-denied", "Account is disabled or provisioning is incomplete");
  const authValidAfter = Date.parse(user.tokensValidAfterTime || 0) || 0;
  const profileValidAfter = p.validAfter?.toMillis?.() || 0;
  if (!gates.tokenIsCurrent(req.auth.token.auth_time, authValidAfter, profileValidAfter)) throw new HttpsError("unauthenticated", "Session is stale; sign in again");
  return {uid, profile: p};
}
async function adminUid(req) {
  const live = await signedUid(req);
  if (live.profile.role !== "admin" || req.auth.token.admin !== true) throw new HttpsError("permission-denied", "Live administrator role required");
  return live.uid;
}
function audit(tx, action, actorUid, targetUid, details = {}) {
  tx.set(db.collection("auditLogs").doc(), {action, actorUid, targetUid: targetUid || null, details, at: FieldValue.serverTimestamp()});
}
function codeHash(code) { return crypto.createHash("sha256").update(code, "utf8").digest("hex"); }

exports.registerAccount = callable(async req => {
  if (req.auth) throw new HttpsError("failed-precondition", "Sign out before registration");
  const username = v.normalizeUsername(req.data?.username);
  const password = v.validatePassword(req.data?.password);
  const nama = v.requireString(req.data?.nama, "nama", 1, 120);
  const requestedRole = v.validateRole(req.data?.role || "user");
  const hash = codeHash(v.validateCode(req.data?.code));
  const email = v.usernameToEmail(username);
  let user; let committed = false;
  try {
    user = await admin.auth().createUser({email, password, displayName: nama, emailVerified: true, disabled: false});
    // Assign claims before consuming the one-time code. A claims failure leaves
    // no committed Firestore identity and the catch path can delete Auth safely.
    await admin.auth().setCustomUserClaims(user.uid, {admin: requestedRole === "admin", role: requestedRole});
    const profileRef = db.collection("profiles").doc(user.uid);
    const usernameRef = db.collection("usernames").doc(username);
    const codeRef = db.collection("registrationCodes").doc(hash);
    await db.runTransaction(async tx => {
      const [u, c] = await Promise.all([tx.get(usernameRef), tx.get(codeRef)]);
      if (u.exists) throw new HttpsError("already-exists", "Username already exists");
      if (!c.exists) throw new HttpsError("permission-denied", "Invalid registration code");
      const cd = c.data();
      // Any historic used marker is terminal: never infer/reopen legacy codes.
      if (cd.used === true || ["used", "revoked", "expired", "disabled"].includes(cd.status) || cd.revoked === true || cd.disabled === true || cd.usedByUid || cd.active === false) throw new HttpsError("failed-precondition", "Registration code already used, revoked, expired, or inactive");
      if (cd.expiresAt && cd.expiresAt.toMillis() <= Date.now()) throw new HttpsError("failed-precondition", "Registration code expired");
      if (cd.role && cd.role !== requestedRole) throw new HttpsError("permission-denied", "Code is not valid for requested role");
      if (requestedRole === "admin" && !cd.issuedByUid) throw new HttpsError("permission-denied", "Administrator codes must be administrator-issued");
      tx.create(usernameRef, {uid: user.uid, createdAt: FieldValue.serverTimestamp()});
      tx.create(profileRef, {uid: user.uid, username, nama, role: requestedRole, disabled: false, pendingClaims: true, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()});
      tx.update(codeRef, {used: true, status: "used", active: false, usedByUid: user.uid, usedAt: FieldValue.serverTimestamp()});
      audit(tx, "account.register", user.uid, user.uid, {role: requestedRole, codeId: hash});
    });
    committed = true;
    await db.runTransaction(async tx => {
      const p = await tx.get(profileRef);
      if (!p.exists) throw new Error("Committed profile missing during activation");
      if (p.data().pendingClaims !== true) return;
      tx.update(profileRef, {pendingClaims: false, validAfter: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()});
      if (requestedRole === "admin") tx.set(db.doc("system/accountStats"), {adminCount: FieldValue.increment(1)}, {merge: true});
    });
    return {uid: user.uid, username, role: requestedRole};
  } catch (err) {
    if (user && !committed) {
      try { await admin.auth().deleteUser(user.uid); } catch (cleanup) { console.error("orphan cleanup failed", user.uid, cleanup); }
    }
    throw err;
  }
});

exports.getAccount = callable(async req => {
  const live = await signedUid(req);
  const caller = live.uid;
  const target = req.data?.uid || caller;
  if (target !== caller && live.profile.role !== "admin") throw new Error("PERMISSION_DENIED");
  const snap = await db.collection("profiles").doc(target).get();
  if (!snap.exists) throw new HttpsError("not-found", "Account not found");
  return snap.data();
});

exports.listAccounts = callable(async req => {
  await adminUid(req);
  const limit = Math.min(Math.max(Number(req.data?.limit) || 50, 1), 100);
  let query = db.collection("profiles").orderBy("username").limit(limit);
  if (req.data?.afterUsername) query = query.startAfter(v.normalizeUsername(req.data.afterUsername));
  const snap = await query.get();
  return {accounts: snap.docs.map(d => d.data())};
});

exports.editAccount = callable(async req => {
  const actor = await adminUid(req);
  const uid = v.requireString(req.data?.uid, "uid", 1, 128);
  const nama = req.data?.nama === undefined ? undefined : v.requireString(req.data.nama, "nama", 1, 120);
  const role = req.data?.role === undefined ? undefined : v.validateRole(req.data.role);
  if (uid === actor && role && role !== "admin") throw new HttpsError("failed-precondition", "Admins cannot demote themselves");
  const ref = db.collection("profiles").doc(uid);
  let finalRole;
  await db.runTransaction(async tx => {
    const [snap, stats] = await Promise.all([tx.get(ref), tx.get(db.doc("system/accountStats"))]);
    if (!snap.exists) throw new HttpsError("not-found", "Account not found");
    const oldRole = snap.data().role;
    finalRole = role || oldRole;
    const before = snap.data();
    const wasActiveAdmin = gates.isActiveAdmin(before);
    const willBeActiveAdmin = gates.isActiveAdmin({...before, role: finalRole});
    if (wasActiveAdmin && !willBeActiveAdmin && (stats.data()?.adminCount || 0) <= 1) throw new HttpsError("failed-precondition", "Cannot demote the last admin");
    const updates = {updatedAt: FieldValue.serverTimestamp(), validAfter: FieldValue.serverTimestamp()};
    if (nama !== undefined) updates.nama = nama;
    if (role !== undefined) updates.role = role;
    tx.update(ref, updates);
    if (wasActiveAdmin !== willBeActiveAdmin) tx.set(db.doc("system/accountStats"), {adminCount: FieldValue.increment(willBeActiveAdmin ? 1 : -1)}, {merge: true});
    audit(tx, "account.edit", actor, uid, {namaChanged: nama !== undefined, oldRole, role: finalRole});
  });
  await admin.auth().updateUser(uid, nama === undefined ? {} : {displayName: nama});
  await admin.auth().setCustomUserClaims(uid, {admin: finalRole === "admin", role: finalRole});
  await admin.auth().revokeRefreshTokens(uid);
  return {ok: true};
});

exports.resetAccountPassword = callable(async req => {
  const actor = await adminUid(req); const uid = v.requireString(req.data?.uid, "uid", 1, 128); const password = v.validatePassword(req.data?.newPassword);
  await admin.auth().updateUser(uid, {password}); await admin.auth().revokeRefreshTokens(uid);
  await db.collection("auditLogs").add({action: "account.password_reset", actorUid: actor, targetUid: uid, at: FieldValue.serverTimestamp()});
  return {ok: true};
});

exports.setAccountDisabled = callable(async req => {
  const actor = await adminUid(req); const uid = v.requireString(req.data?.uid, "uid", 1, 128); const disabled = req.data?.disabled;
  if (typeof disabled !== "boolean") throw new HttpsError("invalid-argument", "disabled must be boolean");
  if (uid === actor && disabled) throw new HttpsError("failed-precondition", "Cannot disable yourself");
  const ref = db.collection("profiles").doc(uid);
  await db.runTransaction(async tx => {
    const [p, s] = await Promise.all([tx.get(ref), tx.get(db.doc("system/accountStats"))]);
    if (!p.exists) throw new HttpsError("not-found", "Account not found");
    const delta = gates.adminCountDelta(p.data(), {...p.data(), disabled});
    if (delta < 0 && (s.data()?.adminCount || 0) <= 1) throw new HttpsError("failed-precondition", "Cannot disable the last admin");
    tx.update(ref, {disabled, updatedAt: FieldValue.serverTimestamp(), validAfter: FieldValue.serverTimestamp()});
    if (delta) tx.set(db.doc("system/accountStats"), {adminCount: FieldValue.increment(delta)}, {merge: true});
    audit(tx, disabled ? "account.disable" : "account.enable", actor, uid);
  });
  await admin.auth().updateUser(uid, {disabled}); await admin.auth().revokeRefreshTokens(uid); return {ok: true};
});

exports.deleteAccount = callable(async req => {
  const actor = await adminUid(req); const uid = v.requireString(req.data?.uid, "uid", 1, 128);
  if (uid === actor) throw new HttpsError("failed-precondition", "Cannot delete yourself");
  const profileRef = db.collection("profiles").doc(uid);
  await db.runTransaction(async tx => {
    const [p, s] = await Promise.all([tx.get(profileRef), tx.get(db.doc("system/accountStats"))]);
    if (!p.exists) throw new HttpsError("not-found", "Account not found");
    if (p.data().role === "admin" && !p.data().disabled && (s.data()?.adminCount || 0) <= 1) throw new HttpsError("failed-precondition", "Cannot delete the last admin");
    tx.update(profileRef, {disabled: true, pendingDeletion: true, updatedAt: FieldValue.serverTimestamp()});
    if (p.data().role === "admin" && !p.data().disabled) tx.set(db.doc("system/accountStats"), {adminCount: FieldValue.increment(-1)}, {merge: true});
    audit(tx, "account.delete", actor, uid);
  });
  await admin.auth().revokeRefreshTokens(uid); await admin.auth().deleteUser(uid);
  const p = await profileRef.get();
  if (p.exists) { const batch = db.batch(); batch.delete(profileRef); batch.delete(db.collection("usernames").doc(p.data().username)); await batch.commit(); }
  return {ok: true};
});

exports.issueRegistrationCode = callable(async req => {
  const actor = await adminUid(req); const role = v.validateRole(req.data?.role || "user");
  const ttlHours = Math.min(Math.max(Number(req.data?.ttlHours) || 24, 1), 24 * 30);
  const raw = crypto.randomBytes(24).toString("base64url"); const hash = codeHash(raw);
  await db.collection("registrationCodes").doc(hash).create({role, active: true, used: false, status: "issued", issuedByUid: actor, issuedAt: FieldValue.serverTimestamp(), expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + ttlHours * 3600000)});
  await db.collection("auditLogs").add({action: "code.issue", actorUid: actor, targetUid: null, details: {codeId: hash, role, ttlHours}, at: FieldValue.serverTimestamp()});
  return {code: raw, role, expiresAtMillis: Date.now() + ttlHours * 3600000};
});
