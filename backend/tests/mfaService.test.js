const { authenticator } = require('otplib');
const mfaService = require('../services/mfaService');

describe('mfaService TOTP', () => {
  test('generateSecret/buildOtpauthUri/checkDelta round-trip with the issuer label', () => {
    const secret = mfaService.generateSecret();
    const uri = mfaService.buildOtpauthUri('user@example.com', secret);
    expect(uri).toContain('issuer=');
    expect(decodeURIComponent(uri)).toContain(mfaService.ISSUER);

    const validCode = authenticator.generate(secret);
    expect(mfaService.checkDelta(validCode, secret)).toBe(0);
  });

  test('rejects a wrong code', () => {
    const secret = mfaService.generateSecret();
    const wrongCode = String((Number(authenticator.generate(secret)) + 1) % 1000000).padStart(6, '0');
    expect(mfaService.checkDelta(wrongCode, secret)).toBeNull();
  });

  test('encryptSecret/decryptSecret round-trip', () => {
    const secret = mfaService.generateSecret();
    const encrypted = mfaService.encryptSecret(secret);
    expect(mfaService.decryptSecret(encrypted)).toBe(secret);
  });

  test('generateBackupCodes gives 10 unique, hashable codes', () => {
    const codes = mfaService.generateBackupCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    const hash1 = mfaService.hashBackupCode(codes[0]);
    const hash2 = mfaService.hashBackupCode(codes[0].toLowerCase());
    expect(hash1).toBe(hash2); // case-insensitive, since users may type lowercase
    expect(hash1).not.toBe(mfaService.hashBackupCode(codes[1]));
  });
});
