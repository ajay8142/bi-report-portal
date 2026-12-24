// backend/controllers/mfaController.js
// Self-service TOTP MFA: setup, enable, verify (login step 2), device change,
// disable. Never logs a secret, TOTP code or backup code.
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const mfaService = require('../services/mfaService');
const tokenService = require('../services/tokenService');
const restrictionValues = require('../services/restrictionValues');

const STEP_SECONDS = 30;

function currentStep() {
  return Math.floor(Date.now() / 1000 / STEP_SECONDS);
}

async function fetchUser(userId) {
  const result = await db.execute(
    `SELECT USER_ID, USER_NAME, NAME, EMAIL, ROLE, IS_ACTIVE, PASSWORD_HASH, REPORT_LANGUAGE,
            MFA_REQUIRED, MFA_ENABLED, MFA_SECRET, MFA_PENDING_SECRET,
            MFA_FAILED_ATTEMPTS, MFA_LOCKED_UNTIL
     FROM USERS WHERE USER_ID = :id`,
    { id: userId }
  );
  return result.rows[0] || null;
}

function isLocked(user) {
  return !!user.MFA_LOCKED_UNTIL && new Date(user.MFA_LOCKED_UNTIL).getTime() > Date.now();
}

async function registerFailedAttempt(userId, currentAttempts) {
  const attempts = (currentAttempts || 0) + 1;
  if (attempts >= 5) {
    await db.execute(
      `UPDATE USERS SET MFA_FAILED_ATTEMPTS = :attempts, MFA_LOCKED_UNTIL = SYSTIMESTAMP + INTERVAL '15' MINUTE WHERE USER_ID = :id`,
      { attempts, id: userId }
    );
  } else {
    await db.execute(`UPDATE USERS SET MFA_FAILED_ATTEMPTS = :attempts WHERE USER_ID = :id`, { attempts, id: userId });
  }
}

async function resetFailedAttempts(userId) {
  await db.execute(`UPDATE USERS SET MFA_FAILED_ATTEMPTS = 0, MFA_LOCKED_UNTIL = NULL WHERE USER_ID = :id`, { id: userId });
}

// Tries the code as a TOTP against `encryptedSecret` first (consuming the
// matched time-step atomically so it can't be replayed), then as a backup
// code. Returns { ok: true, usedBackup } or { ok: false }.
async function verifyCodeAndConsume(userId, encryptedSecret, code) {
  if (!code || !encryptedSecret) return { ok: false };
  const secret = mfaService.decryptSecret(encryptedSecret);
  const delta = mfaService.checkDelta(code, secret);
  if (delta !== null) {
    const step = currentStep() + delta;
    const guard = await db.execute(
      `UPDATE USERS SET MFA_LAST_STEP = :step WHERE USER_ID = :id AND MFA_LAST_STEP < :step`,
      { step, id: userId }
    );
    if (guard.rowsAffected === 1) return { ok: true, usedBackup: false };
    // Valid code, but this exact time-step was already consumed — treat as invalid.
    return { ok: false };
  }

  const hash = mfaService.hashBackupCode(code);
  const consumed = await db.execute(
    `UPDATE USER_MFA_BACKUP_CODES SET USED_AT = SYSTIMESTAMP WHERE USER_ID = :id AND CODE_HASH = :hash AND USED_AT IS NULL`,
    { id: userId, hash }
  );
  if (consumed.rowsAffected === 1) return { ok: true, usedBackup: true };
  return { ok: false };
}

async function issueSessionTokens(user) {
  const language = (user.REPORT_LANGUAGE || 'EN').toLowerCase();
  const accessToken = tokenService.signAccessToken({ ...user, language });
  const refreshToken = await tokenService.issueRefreshToken(user.USER_ID);
  // Best-effort: prime the Account Class restriction cache for this session so
  // report runs don't each re-call the FCUBS package (see restrictionValues.js).
  if (user.ROLE === 'CLIENT' && user.USER_NAME) {
    restrictionValues.primeAccountClassCache(user.USER_NAME).catch(() => {});
  }
  return {
    token: accessToken,
    refreshToken,
    user: { id: user.USER_ID, name: user.NAME, email: user.EMAIL, role: user.ROLE, language },
  };
}

async function insertBackupCodes(userId, codes) {
  for (const code of codes) {
    await db.execute(
      `INSERT INTO USER_MFA_BACKUP_CODES (USER_ID, CODE_HASH) VALUES (:userId, :hash)`,
      { userId, hash: mfaService.hashBackupCode(code) }
    );
  }
}

// POST /mfa/setup — accepts a normal access token (opt-in from Profile) or an
// mfa_setup token (MFA_REQUIRED=1 user logging in for the first time).
exports.setup = async (req, res) => {
  const { password } = req.body;
  const user = await fetchUser(req.user.userId);
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });
  if (!user.IS_ACTIVE) return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'Account is disabled' });
  if (user.MFA_ENABLED) return res.status(409).json({ success: false, code: 'MFA_ALREADY_ENABLED', message: 'MFA is already enabled' });
  if (!(await bcrypt.compare(password, user.PASSWORD_HASH)))
    return res.status(401).json({ success: false, code: 'INVALID_PASSWORD', message: 'Incorrect password' });

  const secret = mfaService.generateSecret();
  await db.execute(`UPDATE USERS SET MFA_PENDING_SECRET = :secret WHERE USER_ID = :id`, { secret: mfaService.encryptSecret(secret), id: user.USER_ID });

  const uri = mfaService.buildOtpauthUri(user.EMAIL || user.NAME, secret);
  const qrCode = await mfaService.generateQrDataUrl(uri);
  res.json({ success: true, data: { qrCode, manualKey: secret } });
};

// POST /mfa/enable — accepts a normal access token or an mfa_setup token.
exports.enable = async (req, res) => {
  const { code } = req.body;
  const user = await fetchUser(req.user.userId);
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });
  if (!user.IS_ACTIVE) return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'Account is disabled' });
  if (user.MFA_ENABLED) return res.status(409).json({ success: false, code: 'MFA_ALREADY_ENABLED', message: 'MFA is already enabled' });
  if (!user.MFA_PENDING_SECRET) return res.status(400).json({ success: false, code: 'SETUP_NOT_STARTED', message: 'Start MFA setup first' });
  if (isLocked(user)) return res.status(423).json({ success: false, code: 'MFA_LOCKED', message: 'Too many attempts. Try again later.' });

  const result = await verifyCodeAndConsume(user.USER_ID, user.MFA_PENDING_SECRET, code);
  if (!result.ok) {
    await registerFailedAttempt(user.USER_ID, user.MFA_FAILED_ATTEMPTS);
    return res.status(401).json({ success: false, code: 'INVALID_CODE', message: 'Invalid code' });
  }

  await db.execute(
    `UPDATE USERS SET MFA_SECRET = MFA_PENDING_SECRET, MFA_PENDING_SECRET = NULL, MFA_ENABLED = 1,
            MFA_FAILED_ATTEMPTS = 0, MFA_LOCKED_UNTIL = NULL
     WHERE USER_ID = :id`,
    { id: user.USER_ID }
  );
  const backupCodes = mfaService.generateBackupCodes();
  await insertBackupCodes(user.USER_ID, backupCodes);
  await mfaService.recordAudit(user.USER_ID, 'MFA_ENABLED', user.USER_ID);

  if (req.user.purpose === 'mfa_setup') {
    const session = await issueSessionTokens(user);
    return res.json({ success: true, data: { backupCodes, ...session } });
  }
  res.json({ success: true, data: { backupCodes } });
};

// POST /mfa/verify — login step 2, only accepts an mfa_pending token.
exports.verify = async (req, res) => {
  const { code } = req.body;
  const user = await fetchUser(req.user.userId);
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });
  if (!user.IS_ACTIVE) return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'Account is disabled' });
  if (!user.MFA_ENABLED) return res.status(400).json({ success: false, message: 'MFA is not enabled for this account' });
  if (isLocked(user)) return res.status(423).json({ success: false, code: 'MFA_LOCKED', message: 'Too many attempts. Try again later.' });

  const result = await verifyCodeAndConsume(user.USER_ID, user.MFA_SECRET, code);
  if (!result.ok) {
    await registerFailedAttempt(user.USER_ID, user.MFA_FAILED_ATTEMPTS);
    return res.status(401).json({ success: false, code: 'INVALID_CODE', message: 'Invalid code' });
  }
  await resetFailedAttempts(user.USER_ID);
  const session = await issueSessionTokens(user);
  res.json({ success: true, data: session });
};

// POST /mfa/change-device/start — requires an access token, the password and
// a current code. The old device's secret is left untouched until confirm.
exports.changeDeviceStart = async (req, res) => {
  const { password, code } = req.body;
  const user = await fetchUser(req.user.userId);
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });
  if (!user.IS_ACTIVE) return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'Account is disabled' });
  if (!user.MFA_ENABLED) return res.status(400).json({ success: false, message: 'MFA is not enabled for this account' });
  if (isLocked(user)) return res.status(423).json({ success: false, code: 'MFA_LOCKED', message: 'Too many attempts. Try again later.' });
  if (!(await bcrypt.compare(password, user.PASSWORD_HASH)))
    return res.status(401).json({ success: false, code: 'INVALID_PASSWORD', message: 'Incorrect password' });

  const result = await verifyCodeAndConsume(user.USER_ID, user.MFA_SECRET, code);
  if (!result.ok) {
    await registerFailedAttempt(user.USER_ID, user.MFA_FAILED_ATTEMPTS);
    return res.status(401).json({ success: false, code: 'INVALID_CODE', message: 'Invalid code' });
  }
  await resetFailedAttempts(user.USER_ID);

  const secret = mfaService.generateSecret();
  await db.execute(`UPDATE USERS SET MFA_PENDING_SECRET = :secret WHERE USER_ID = :id`, { secret: mfaService.encryptSecret(secret), id: user.USER_ID });
  const uri = mfaService.buildOtpauthUri(user.EMAIL || user.NAME, secret);
  const qrCode = await mfaService.generateQrDataUrl(uri);
  res.json({ success: true, data: { qrCode, manualKey: secret } });
};

// POST /mfa/change-device/confirm — requires an access token and a code from
// the NEW device. Replaces the secret, invalidates old backup codes, issues 10 new ones.
exports.changeDeviceConfirm = async (req, res) => {
  const { code } = req.body;
  const user = await fetchUser(req.user.userId);
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });
  if (!user.IS_ACTIVE) return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'Account is disabled' });
  if (!user.MFA_PENDING_SECRET) return res.status(400).json({ success: false, code: 'DEVICE_CHANGE_NOT_STARTED', message: 'Start a device change first' });
  if (isLocked(user)) return res.status(423).json({ success: false, code: 'MFA_LOCKED', message: 'Too many attempts. Try again later.' });

  const result = await verifyCodeAndConsume(user.USER_ID, user.MFA_PENDING_SECRET, code);
  if (!result.ok) {
    await registerFailedAttempt(user.USER_ID, user.MFA_FAILED_ATTEMPTS);
    return res.status(401).json({ success: false, code: 'INVALID_CODE', message: 'Invalid code' });
  }

  await db.execute(
    `UPDATE USERS SET MFA_SECRET = MFA_PENDING_SECRET, MFA_PENDING_SECRET = NULL,
            MFA_FAILED_ATTEMPTS = 0, MFA_LOCKED_UNTIL = NULL
     WHERE USER_ID = :id`,
    { id: user.USER_ID }
  );
  await db.execute(`UPDATE USER_MFA_BACKUP_CODES SET USED_AT = SYSTIMESTAMP WHERE USER_ID = :id AND USED_AT IS NULL`, { id: user.USER_ID });
  const backupCodes = mfaService.generateBackupCodes();
  await insertBackupCodes(user.USER_ID, backupCodes);
  await mfaService.recordAudit(user.USER_ID, 'MFA_DEVICE_CHANGED', user.USER_ID);
  res.json({ success: true, data: { backupCodes } });
};

// POST /mfa/disable — requires an access token, password and a current code.
exports.disable = async (req, res) => {
  const { password, code } = req.body;
  const user = await fetchUser(req.user.userId);
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });
  if (!user.IS_ACTIVE) return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'Account is disabled' });
  if (user.MFA_REQUIRED) return res.status(403).json({ success: false, code: 'MFA_REQUIRED', message: 'MFA is required for this account and cannot be disabled' });
  if (!user.MFA_ENABLED) return res.status(400).json({ success: false, message: 'MFA is not enabled for this account' });
  if (isLocked(user)) return res.status(423).json({ success: false, code: 'MFA_LOCKED', message: 'Too many attempts. Try again later.' });
  if (!(await bcrypt.compare(password, user.PASSWORD_HASH)))
    return res.status(401).json({ success: false, code: 'INVALID_PASSWORD', message: 'Incorrect password' });

  const result = await verifyCodeAndConsume(user.USER_ID, user.MFA_SECRET, code);
  if (!result.ok) {
    await registerFailedAttempt(user.USER_ID, user.MFA_FAILED_ATTEMPTS);
    return res.status(401).json({ success: false, code: 'INVALID_CODE', message: 'Invalid code' });
  }

  await db.execute(
    `UPDATE USERS SET MFA_ENABLED = 0, MFA_SECRET = NULL, MFA_PENDING_SECRET = NULL,
            MFA_LAST_STEP = 0, MFA_FAILED_ATTEMPTS = 0, MFA_LOCKED_UNTIL = NULL
     WHERE USER_ID = :id`,
    { id: user.USER_ID }
  );
  await db.execute(`DELETE FROM USER_MFA_BACKUP_CODES WHERE USER_ID = :id`, { id: user.USER_ID });
  await mfaService.recordAudit(user.USER_ID, 'MFA_DISABLED', user.USER_ID);
  res.json({ success: true, message: 'MFA has been disabled' });
};
