"use strict";
function requireSignedIn(request) {
  if (!request || !request.auth || !request.auth.uid) throw new Error("UNAUTHENTICATED");
  return request.auth.uid;
}
function requireAdmin(request) {
  const uid = requireSignedIn(request);
  if (request.auth.token.admin !== true) throw new Error("PERMISSION_DENIED");
  return uid;
}
function isActiveProfile(profile) {
  return !!profile && profile.disabled !== true && profile.pendingDeletion !== true && profile.pendingClaims !== true;
}
function isActiveAdmin(profile) {
  return isActiveProfile(profile) && profile.role === "admin";
}
function adminCountDelta(before, after) {
  return Number(isActiveAdmin(after)) - Number(isActiveAdmin(before));
}
function tokenIsCurrent(authTimeSeconds, authValidAfterMillis, profileValidAfterMillis) {
  const issued = Number(authTimeSeconds || 0) * 1000;
  return issued >= Number(authValidAfterMillis || 0) && issued >= Number(profileValidAfterMillis || 0);
}
module.exports = {requireSignedIn, requireAdmin, isActiveProfile, isActiveAdmin, adminCountDelta, tokenIsCurrent};
