# Central accounts, local supervisory data — staged, NOT active

## Current user requirement

- One activation code is redeemed once and bound to an account UID, NOT a device.
- Central Firebase authentication permits the same account to log in from laptop or phone.
- Admin account/code management operates through trusted server functions.
- ALL supervisory data and master records remain in each device/browser. NO supervisory dataset upload, synchronization, Firestore data listener, or server-side migration endpoint is permitted.
- Different devices have independent local datasets. Moving records is an explicit local file backup/restore operation, not account synchronization.
- Browser localStorage is on-device browser storage, not an automatically saved ordinary file on a hard drive. Clearing browser data can delete it. A downloaded backup file is needed for portable/recoverable storage.

`cloud-config.js` deliberately sets `SUPERVISI_CLOUD_ENABLED = false`. Do not claim centralized accounts are live while this is false. Existing legacy mode remains unchanged with its known local-auth limitations.

## Deployment prerequisites

1. Authorized Firebase administrator access to project `supervisi-pm-kbc-new`. The public Firebase web API key is NOT admin authorization. Never put service-account credentials or refresh tokens in this repository/chat.
2. Confirm project billing/Functions eligibility, enable Firebase Email/Password Auth, and authorize the GitHub Pages origin. Inspect existing production Firestore rules before applying new rules: do not clobber unrelated application access.
3. Review backend contracts; deploy account/code functions and strict rules. Provision a real server administrator through trusted Admin SDK tooling, never through public default passwords.
4. Run unit tests and Firebase emulator/integration tests: concurrent single-code redemption, login in two browsers, unauthorized account access, account disable/revoke and last-admin protections.
5. Verify NO supervisory data is sent to Firestore/Functions/network. Verify account changes propagate server-side while data stays local, logout/account switching isolates local records, and existing local records remain recoverable.
6. Enable the frontend switch only after server gates pass. No fallback to local plaintext authentication when cloud mode fails.

## Local-data preservation

Preserve all 12 original data keys, including general/MI and RA datasets. Do not automatically assign shared legacy browser data to the first cloud user. Offer explicit LOCAL import/copy with ownership confirmation and a local backup. Keep originals intact. Never upload `supervisi_users` plaintext passwords, local sessions, activation caches, PATs or supervisory records. Existing users need a trusted invitation/verification path into central accounts; a local editable account/password is not proof of server identity.

Account namespaced local storage must be isolated per UID and per browser. A second device starts with its own records, even when the login is identical. Backups should include both MI/general and RA datasets and exclude credentials; the legacy standard backup may omit inactive jenjang and include plaintext users, so it is not sufficient as the only migration safeguard.

## Status

Firebase administrator credentials were unavailable in the working environment. Backend deployment, provider setup, admin provisioning, production rules and real two-device login verification remain deployment gates. Cloud mode is not activated. The earlier full-cloud supervisory data synchronization design has been cancelled at the user's request.
