// backend/services/tokenService.js
// JWT issuance/verification (with a `purpose` claim enforced by middleware/auth.js)
// plus the opaque refresh-token store (USER_REFRESH_TOKENS). Refresh tokens are
// high-entropy random strings, not JWTs, so they're hashed with plain SHA-256
// (not bcrypt/argon2 — that slow hashing is for low-entropy human passwords,
// not a 256-bit random token) before being stored, and rotated on every use.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('../config/db');

const ACCESS_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '8h';
const MFA_PENDING_EXPIRES_IN = '5m';
const MFA_SETUP_EXPIRES_IN = '10m';
const REFRESH_EXPIRES_IN = process.env.REFRESH_TOKEN_EXPIRES_IN || '30d';

function signAccessToken(user) {
  return jwt.sign(
    { userId: user.USER_ID ?? user.userId, email: user.EMAIL ?? user.email, role: user.ROLE ?? user.role, name: user.NAME ?? user.name, language: user.language, purpose: 'access' },
    process.env.JWT_SECRET,
    { expiresIn: ACCESS_EXPIRES_IN }
  );
}

function signMfaPendingToken(user) {
  return jwt.sign(
    { userId: user.USER_ID ?? user.userId, purpose: 'mfa_pending' },
    process.env.JWT_SECRET,
    { expiresIn: MFA_PENDING_EXPIRES_IN }
  );
}

function signMfaSetupToken(user) {
  return jwt.sign(
    { userId: user.USER_ID ?? user.userId, email: user.EMAIL ?? user.email, role: user.ROLE ?? user.role, name: user.NAME ?? user.name, language: user.language, purpose: 'mfa_setup' },
    process.env.JWT_SECRET,
    { expiresIn: MFA_SETUP_EXPIRES_IN }
  );
}

function verify(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

// Parses "30d" / "12h" / "45m" / "60s" into milliseconds. Falls back to days
// when no unit is given.
function parseDurationMs(spec) {
  const match = /^(\d+)\s*(d|h|m|s)?$/i.exec(String(spec).trim());
  if (!match) throw new Error(`Invalid duration: ${spec}`);
  const value = Number(match[1]);
  const unit = (match[2] || 'd').toLowerCase();
  const factor = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
  return value * factor;
}

function hashRefreshToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

async function issueRefreshToken(userId) {
  const rawToken = crypto.randomBytes(40).toString('hex');
  const tokenHash = hashRefreshToken(rawToken);
  const expiresAt = new Date(Date.now() + parseDurationMs(REFRESH_EXPIRES_IN));
  await db.execute(
    `INSERT INTO USER_REFRESH_TOKENS (USER_ID, TOKEN_HASH, EXPIRES_AT) VALUES (:userId, :tokenHash, :expiresAt)`,
    { userId, tokenHash, expiresAt }
  );
  return rawToken;
}

// Validates + revokes the presented refresh token and issues a new one
// (rotation), returning { userId, rawToken } or null if invalid/expired/revoked/reused.
async function rotateRefreshToken(rawToken) {
  const tokenHash = hashRefreshToken(rawToken);
  const found = await db.execute(
    `SELECT ID, USER_ID, EXPIRES_AT, REVOKED_AT FROM USER_REFRESH_TOKENS WHERE TOKEN_HASH = :tokenHash`,
    { tokenHash }
  );
  const row = found.rows[0];
  if (!row || row.REVOKED_AT || new Date(row.EXPIRES_AT).getTime() < Date.now()) return null;

  // Atomic revoke: only proceed if this call is the one that revokes it (guards
  // against a raced double-use of the same refresh token).
  const revoked = await db.execute(
    `UPDATE USER_REFRESH_TOKENS SET REVOKED_AT = SYSTIMESTAMP WHERE ID = :id AND REVOKED_AT IS NULL`,
    { id: row.ID }
  );
  if (revoked.rowsAffected !== 1) return null;

  const newRawToken = await issueRefreshToken(row.USER_ID);
  return { userId: row.USER_ID, rawToken: newRawToken };
}

async function revokeRefreshToken(rawToken) {
  const tokenHash = hashRefreshToken(rawToken);
  await db.execute(
    `UPDATE USER_REFRESH_TOKENS SET REVOKED_AT = SYSTIMESTAMP WHERE TOKEN_HASH = :tokenHash AND REVOKED_AT IS NULL`,
    { tokenHash }
  );
}

async function revokeAllUserRefreshTokens(userId) {
  await db.execute(
    `UPDATE USER_REFRESH_TOKENS SET REVOKED_AT = SYSTIMESTAMP WHERE USER_ID = :userId AND REVOKED_AT IS NULL`,
    { userId }
  );
}

module.exports = {
  signAccessToken,
  signMfaPendingToken,
  signMfaSetupToken,
  verify,
  issueRefreshToken,
  rotateRefreshToken,
  revokeRefreshToken,
  revokeAllUserRefreshTokens,
};
