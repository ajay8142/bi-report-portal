// backend/controllers/authController.js
const bcrypt = require('bcryptjs');
const db     = require('../config/db');
const tokenService = require('../services/tokenService');
const restrictionValues = require('../services/restrictionValues');

exports.login = async (req, res) => {
  const { user_name, password } = req.body;
  if (!user_name || !password)
    return res.status(400).json({ success: false, message: 'Username and password required' });

  // USER_NAME is stored upper-cased (see adminController.createClient) — match that here too.
  const userName = user_name.trim().toUpperCase();
  const result = await db.execute(
    `SELECT USER_ID, NAME, EMAIL, PASSWORD_HASH, ROLE, IS_ACTIVE, REPORT_LANGUAGE, MFA_REQUIRED, MFA_ENABLED
     FROM USERS WHERE USER_NAME = :userName`,
    { userName }
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(password, user.PASSWORD_HASH)))
    return res.status(401).json({ success: false, message: 'Invalid credentials' });
  if (!user.IS_ACTIVE)
    return res.status(403).json({ success: false, message: 'Account is disabled' });

  // The client branch-switcher feature was removed (nothing writes
  // CURRENT_BRANCH any more — see clientController.resolveCurrentBranch), but
  // clear any value left over from before that removal so a user who last
  // switched branches under the old feature doesn't keep resolving to it.
  if (user.ROLE === 'CLIENT') {
    await db.execute(`UPDATE USERS SET CURRENT_BRANCH = NULL WHERE USER_ID = :id`, { id: user.USER_ID });
  }

  // Short UI/report locale code (en/fr/ar/...) — drives both the portal's own
  // language and the default report generation locale (see clientController.runReport).
  const language = (user.REPORT_LANGUAGE || 'EN').toLowerCase();

  // Password is correct — but MFA may still gate the actual session. Neither
  // branch below issues an access or refresh token.
  if (user.MFA_ENABLED) {
    return res.json({ success: true, mfa_required: true, token: tokenService.signMfaPendingToken(user) });
  }
  if (user.MFA_REQUIRED) {
    return res.json({ success: true, mfa_setup_required: true, token: tokenService.signMfaSetupToken({ ...user, language }) });
  }

  const token = tokenService.signAccessToken({ ...user, language });
  const refreshToken = await tokenService.issueRefreshToken(user.USER_ID);
  // Best-effort: prime the Account Class restriction cache for this session so
  // report runs don't each re-call the FCUBS package (see restrictionValues.js).
  if (user.ROLE === 'CLIENT') {
    restrictionValues.primeAccountClassCache(userName).catch(() => {});
  }
  res.json({
    success: true, token, refreshToken,
    user: { id: user.USER_ID, name: user.NAME, email: user.EMAIL, role: user.ROLE, language },
  });
};

// POST /auth/refresh — rotates the refresh token (old one is revoked, a new
// one issued) and mints a fresh access token. Refused if the account now
// requires MFA setup that was never completed, so that user has to log in
// again and go through /mfa/setup — a stale refresh token can't skip it.
exports.refresh = async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken) return res.status(400).json({ success: false, message: 'refreshToken is required' });

  const rotated = await tokenService.rotateRefreshToken(refreshToken);
  if (!rotated) return res.status(401).json({ success: false, code: 'INVALID_REFRESH_TOKEN', message: 'Invalid or expired refresh token' });

  const result = await db.execute(
    `SELECT USER_ID, NAME, EMAIL, ROLE, IS_ACTIVE, REPORT_LANGUAGE, MFA_REQUIRED, MFA_ENABLED FROM USERS WHERE USER_ID = :id`,
    { id: rotated.userId }
  );
  const user = result.rows[0];
  if (!user || !user.IS_ACTIVE) {
    await tokenService.revokeRefreshToken(rotated.rawToken);
    return res.status(403).json({ success: false, message: 'Account is disabled' });
  }
  if (user.MFA_REQUIRED && !user.MFA_ENABLED) {
    await tokenService.revokeRefreshToken(rotated.rawToken);
    return res.status(403).json({ success: false, code: 'MFA_SETUP_REQUIRED', message: 'MFA setup is required — please log in again' });
  }

  const language = (user.REPORT_LANGUAGE || 'EN').toLowerCase();
  const token = tokenService.signAccessToken({ ...user, language });
  res.json({
    success: true, token, refreshToken: rotated.rawToken,
    user: { id: user.USER_ID, name: user.NAME, email: user.EMAIL, role: user.ROLE, language },
  });
};

// POST /auth/logout — revokes the presented refresh token so it can't be used again.
exports.logout = async (req, res) => {
  const { refreshToken } = req.body;
  if (refreshToken) await tokenService.revokeRefreshToken(refreshToken);
  res.json({ success: true, message: 'Logged out' });
};

// Profile of whoever is logged in — shared by the admin and the user profile
// pages (the role-specific /client/profile route is CLIENT-only, so an admin
// would get a 403 there). Same shape as clientController.getProfile.
exports.getProfile = async (req, res) => {
  const result = await db.execute(
    `SELECT USER_ID, USER_NAME, NAME, EMAIL, ROLE, CREATED_AT, REPORT_LANGUAGE, RESTRICTION_FROM, MFA_REQUIRED, MFA_ENABLED FROM USERS WHERE USER_ID = :id`,
    { id: req.user.userId }
  );
  if (!result.rows.length)
    return res.status(404).json({ success: false, message: 'User not found' });
  const row = result.rows[0];
  res.json({ success: true, data: { ...row, language: (row.REPORT_LANGUAGE || 'EN').toLowerCase() } });
};

// Self-service display-name change (Profile page's "Edit Profile"). Email and
// USER_NAME (their Flexcube id) are never user-editable, so this only ever
// touches NAME.
exports.updateProfile = async (req, res) => {
  const name = req.body.name.trim();
  await db.execute(
    `UPDATE USERS SET NAME = :name, UPDATED_AT = SYSTIMESTAMP WHERE USER_ID = :id`,
    { name, id: req.user.userId }
  );
  res.json({ success: true, data: { name } });
};

// Self-service language change (Profile page's Preferences tab). Takes effect
// immediately: clientController.runReport reads USERS.REPORT_LANGUAGE fresh
// on every run rather than from the JWT, so no re-login is needed.
exports.updateLanguage = async (req, res) => {
  const { language } = req.body; // already upper-cased and validated by authSchemas.updateLanguage
  await db.execute(
    `UPDATE USERS SET REPORT_LANGUAGE = :language, UPDATED_AT = SYSTIMESTAMP WHERE USER_ID = :id`,
    { language, id: req.user.userId }
  );
  res.json({ success: true, data: { language: language.toLowerCase() } });
};

exports.changePassword = async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword)
    return res.status(400).json({ success: false, message: 'Both fields are required' });
  if (!/^(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*]).{8,}$/.test(newPassword))
    return res.status(400).json({ success: false, message: 'Password: min 8 chars, 1 uppercase, 1 number, 1 special char' });

  const result = await db.execute(`SELECT PASSWORD_HASH FROM USERS WHERE USER_ID = :id`, { id: req.user.userId });
  if (!(await bcrypt.compare(currentPassword, result.rows[0].PASSWORD_HASH)))
    return res.status(400).json({ success: false, message: 'Current password is incorrect' });

  const hash = await bcrypt.hash(newPassword, 12);
  await db.execute(
    `UPDATE USERS SET PASSWORD_HASH = :hash, UPDATED_AT = SYSTIMESTAMP WHERE USER_ID = :id`,
    { hash, id: req.user.userId }
  );
  res.json({ success: true, message: 'Password updated successfully' });
};
