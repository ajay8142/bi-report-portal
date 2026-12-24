// backend/services/mfaService.js
// TOTP (Microsoft Authenticator compatible) + backup-code helpers for the MFA
// feature. Never logs a secret, code or backup code — only outcomes.
const crypto = require('crypto');
const { authenticator } = require('otplib');
const QRCode = require('qrcode');
const encryption = require('./encryption');
const db = require('../config/db');

const ISSUER = 'Profinch Solutions Private Limited';

// 6 digits, 30s step, SHA1, ±1 step clock drift — matches the spec and what
// every standard authenticator app (Microsoft/Google Authenticator) expects.
authenticator.options = {
  digits: 6,
  step: 30,
  window: 1,
  algorithm: 'sha1',
};

function generateSecret() {
  return authenticator.generateSecret();
}

function buildOtpauthUri(accountLabel, secret) {
  return authenticator.keyuri(accountLabel, ISSUER, secret);
}

async function generateQrDataUrl(otpauthUri) {
  return QRCode.toDataURL(otpauthUri);
}

// Returns the matched step delta (an integer, 0 = current step) or null if the
// token doesn't match within the configured drift window.
function checkDelta(token, secret) {
  try {
    return authenticator.checkDelta(String(token), secret);
  } catch {
    return null;
  }
}

function encryptSecret(secret) {
  return encryption.encrypt(secret);
}

function decryptSecret(encoded) {
  return encryption.decrypt(encoded);
}

// 10 backup codes, human-typeable (8 hex chars, uppercase, dash in the middle),
// returned once in plain text to the caller; only their SHA-256 hash is stored.
function generateBackupCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase(); // 10 hex chars
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return codes;
}

function hashBackupCode(code) {
  return crypto.createHash('sha256').update(String(code).trim().toUpperCase()).digest('hex');
}

// USER_MFA_AUDIT — one row per enable/disable/device-change/reset/requirement
// change. actionBy is the USER_ID who performed it (the user themself for
// self-service actions, the admin's USER_ID for admin-initiated ones).
async function recordAudit(userId, action, actionBy) {
  await db.execute(
    `INSERT INTO USER_MFA_AUDIT (USER_ID, ACTION, ACTION_BY) VALUES (:userId, :action, :actionBy)`,
    { userId, action, actionBy }
  );
}

module.exports = {
  ISSUER,
  generateSecret,
  buildOtpauthUri,
  generateQrDataUrl,
  checkDelta,
  encryptSecret,
  decryptSecret,
  generateBackupCodes,
  hashBackupCode,
  recordAudit,
};
