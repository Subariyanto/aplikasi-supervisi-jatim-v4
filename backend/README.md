# Secure Firebase backend (not deployed)

Deploy-ready Firebase Functions/Firestore configuration for project `supervisi-pm-kbc-new`. Functions run in `us-central1`, use Admin SDK, and require App Check. **This repository has not been deployed.** Before enabling frontend cloud mode, register the web app with Firebase App Check, choose and configure a supported provider (recommended: reCAPTCHA Enterprise), place only its public site key in frontend configuration, initialize App Check before calling Functions, and verify enforcement in staging. Never put a reCAPTCHA secret or service-account credential in the client. Install with `cd functions && npm ci` (or `npm install` before a lockfile exists), test with `npm test`, then deploy only after security review with `firebase deploy` from this directory.

## Identity model

Username is NFKC-normalized, trimmed, lowercased, and restricted to `[a-z0-9._-]`; Auth email is deterministically `<normalized-username>@accounts.supervisi.invalid`. Passwords go directly to Firebase Auth and are never stored in Firestore, logs, docs, or migration files. Profiles live at `profiles/{uid}` and custom claims mirror `role`/`admin`. Clients must refresh their ID token after role changes.

## Callable API

All callables use `us-central1`. Except registration, callers must authenticate; administrative calls additionally require the `admin: true` custom claim.

- `registerAccount({username,password,nama,role,code})` — signed-out registration. Hashes code, creates Auth user, then transactionally reserves unique username, consumes code once, creates a provisioning-gated profile/audit, sets claims, and activates the profile. It deletes the Auth user only if the Firestore transaction did not commit; a post-commit claims failure leaves a recoverable `pendingClaims` profile rather than losing the consumed code/profile.
- `getAccount({uid?})` — own profile, or any profile for admin.
- `listAccounts({limit?,afterUsername?})` — admin; max 100.
- `editAccount({uid,nama?,role?})` — admin; blocks self-demotion and last-active-admin demotion; updates claims and revokes sessions.
- `resetAccountPassword({uid,newPassword})` — admin; Admin SDK update + token revocation.
- `setAccountDisabled({uid,disabled})` — admin; blocks self-disable/last-active-admin disable; revokes sessions.
- `deleteAccount({uid})` — admin; blocks self/last-active-admin deletion, marks pending deletion transactionally, revokes and deletes Auth, then removes profile/username index.
- `issueRegistrationCode({role,ttlHours?})` — admin only; raw code returned once, only SHA-256 hash stored. Codes are base64url and **case-sensitive**: clients must preserve the exact string and must not uppercase/lowercase it.
## Accounts only; application data stays local

Firebase centralizes only authentication, account profiles, registration codes, administrative account operations, and audit records. There are no dataset upload, download, migration, or synchronization endpoints. All supervision and master datasets remain exclusively in each laptop/browser's local storage. The client must never send those datasets to Firestore or Functions. Firestore rules explicitly deny all access to `accountData` and `datasets`, in addition to the default deny rule.

Firestore permits direct reads only when the caller has a live, active, fully provisioned profile; users may read their own profile and live admins may read profiles. All client writes, code records, stats, username index, and audit logs are denied. Writes go through callable authorization. Callables additionally verify Firebase Auth state, the live profile role/status, custom claims, and token issuance time against Auth revocation and profile `validAfter`, so stale demoted/revoked sessions are rejected.

## Admin bootstrap (trusted CLI only)

There is no public bootstrap/default credential/backdoor. First create/register a normal profile, then from a trusted operator machine using Application Default Credentials and an **explicit UID**:

```sh
cd functions
GOOGLE_APPLICATION_CREDENTIALS=/secure/service-account.json node scripts/bootstrap-admin.js EXACT_AUTH_UID
```

The script refuses to create an account and only promotes the supplied existing UID. Secure/delete local credentials afterward. Never bundle service-account JSON in the app.

## Registration-code compatibility and migration

Canonical documents are `registrationCodes/{sha256(rawCode)}`. A code is unusable if any terminal legacy indication exists: `used == true`, `status == "used"`, `usedByUid` exists, or `active == false`; it is never automatically reopened.

Safe migration is explicit and offline: export/back up legacy data; inventory and deduplicate codes; classify every used/unknown code as terminal; create hashed docs with `used:true,status:"used",active:false` for terminal codes and only verified-unused codes as `used:false,status:"issued",active:true`; reconcile `system/accountStats.adminCount` to active admin profiles; test against emulators; then cut over. Never upload old plaintext passwords or codes automatically. Existing users should use Firebase Auth import with supported password hashes only when parameters are known, otherwise force a reset/invite flow.

Any legacy client-side bootstrap administrator, default local admin, or backdoor must not grant cloud authority. Cloud administration is determined exclusively by verified Firebase ID-token custom claims set through the trusted explicit-UID bootstrap script or secured backend operations. Keep frontend cloud mode disabled until the first real admin is bootstrapped and emulator/integration checks pass.

## Operational notes

Admin-count safety relies on all role/disable/delete operations using these serialized Firestore transactions. Do not modify profiles or the counter manually except a reviewed repair. Audit records intentionally exclude passwords and raw registration codes. Configure retention/export and alerting for `auditLogs`. The delete operation is retry-safe operationally but Firestore cleanup after Auth deletion should be monitored; `pendingDeletion` allows repair if cleanup fails.
