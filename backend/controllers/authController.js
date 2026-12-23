// backend/controllers/authController.js
const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const db     = require('../config/db');

exports.login = async (req, res) => {
  const { user_name, password } = req.body;
  if (!user_name || !password)
    return res.status(400).json({ success: false, message: 'Username and password required' });

  // USER_NAME is stored upper-cased (see adminController.createClient) — match that here too.
  const userName = user_name.trim().toUpperCase();
  const result = await db.execute(
    `SELECT USER_ID, NAME, EMAIL, PASSWORD_HASH, ROLE, IS_ACTIVE, REPORT_LANGUAGE FROM USERS WHERE USER_NAME = :userName`,
    { userName }
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(password, user.PASSWORD_HASH)))
    return res.status(401).json({ success: false, message: 'Invalid credentials' });
  if (!user.IS_ACTIVE)
    return res.status(403).json({ success: false, message: 'Account is disabled' });

  // A client's branch switch (clientController.switchBranch) only lasts for
  // that login — every fresh login starts over at their SMTB_USER.HOME_BRANCH,
  // never whatever branch they last switched to. Clearing CURRENT_BRANCH here
  // makes that the case: with it NULL, getBranchInfo already falls back to the
  // home branch.
  if (user.ROLE === 'CLIENT') {
    await db.execute(`UPDATE USERS SET CURRENT_BRANCH = NULL WHERE USER_ID = :id`, { id: user.USER_ID });
  }

  // Short UI/report locale code (en/fr/ar/...) — drives both the portal's own
  // language and the default report generation locale (see clientController.runReport).
  const language = (user.REPORT_LANGUAGE || 'EN').toLowerCase();

  const token = jwt.sign(
    { userId: user.USER_ID, email: user.EMAIL, role: user.ROLE, name: user.NAME, language },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
  );
  res.json({
    success: true, token,
    user: { id: user.USER_ID, name: user.NAME, email: user.EMAIL, role: user.ROLE, language },
  });
};

// Profile of whoever is logged in — shared by the admin and the user profile
// pages (the role-specific /client/profile route is CLIENT-only, so an admin
// would get a 403 there). Same shape as clientController.getProfile.
exports.getProfile = async (req, res) => {
  const result = await db.execute(
    `SELECT USER_ID, USER_NAME, NAME, EMAIL, ROLE, CREATED_AT, REPORT_LANGUAGE FROM USERS WHERE USER_ID = :id`,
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
