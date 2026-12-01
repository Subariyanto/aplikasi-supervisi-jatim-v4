"use strict";
const admin = require("firebase-admin");
admin.initializeApp();
const uid = process.argv[2];
if (!uid || !/^[-A-Za-z0-9_]{1,128}$/.test(uid)) { console.error("Usage: node scripts/bootstrap-admin.js <EXPLICIT_FIREBASE_AUTH_UID>"); process.exit(2); }
(async () => {
  const db = admin.firestore(); const auth = admin.auth(); const user = await auth.getUser(uid); const ref = db.collection("profiles").doc(uid);
  await db.runTransaction(async tx => {
    const p = await tx.get(ref); if (!p.exists) throw new Error("Profile must already exist; bootstrap does not create accounts");
    if (p.data().role !== "admin") { tx.update(ref, {role: "admin", updatedAt: admin.firestore.FieldValue.serverTimestamp()}); tx.set(db.doc("system/accountStats"), {adminCount: admin.firestore.FieldValue.increment(1)}, {merge: true}); }
    tx.set(db.collection("auditLogs").doc(), {action: "admin.bootstrap", actorUid: uid, targetUid: uid, details: {operatorEmail: user.email || null}, at: admin.firestore.FieldValue.serverTimestamp()});
  });
  await auth.setCustomUserClaims(uid, {admin: true, role: "admin"}); await auth.revokeRefreshTokens(uid); console.log(`Bootstrapped admin UID ${uid}`);
})().catch(e => { console.error(e); process.exit(1); });
