// backend/services/encryption.js
// AES-256-GCM encryption for MFA secrets at rest (USERS.MFA_SECRET /
// MFA_PENDING_SECRET). Key comes from MFA_ENCRYPTION_KEY (32 bytes, given as a
// 64-char hex string or a base64 string) — never logged, never derived from
// anything else stored in the DB.
const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // recommended nonce length for GCM

let cachedKey = null;

function loadKey() {
  if (cachedKey) return cachedKey;
  const raw = process.env.MFA_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error('MFA_ENCRYPTION_KEY is not set');
  }
  let key;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, 'hex');
  } else {
    key = Buffer.from(raw, 'base64');
  }
  if (key.length !== 32) {
    throw new Error('MFA_ENCRYPTION_KEY must decode to exactly 32 bytes (a 64-char hex string or base64)');
  }
  cachedKey = key;
  return cachedKey;
}

// Returns a single opaque string: base64(iv).base64(authTag).base64(ciphertext)
function encrypt(plainText) {
  const key = loadKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv.toString('base64'), authTag.toString('base64'), ciphertext.toString('base64')].join('.');
}

function decrypt(encoded) {
  const key = loadKey();
  const [ivB64, tagB64, dataB64] = String(encoded).split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Malformed encrypted value');
  }
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}

module.exports = { encrypt, decrypt };
