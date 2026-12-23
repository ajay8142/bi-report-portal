// backend/tests/setup.js — env vars every test needs, loaded before any test file.
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.JWT_EXPIRES_IN = '8h';
process.env.MFA_ENCRYPTION_KEY = require('crypto').createHash('sha256').update('test-mfa-key').digest('hex'); // 64 hex chars = 32 bytes
process.env.REFRESH_TOKEN_EXPIRES_IN = '30d';
