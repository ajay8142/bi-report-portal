const encryption = require('../services/encryption');

describe('encryption (AES-256-GCM)', () => {
  test('round-trips a secret', () => {
    const plain = 'JBSWY3DPEHPK3PXP';
    const encrypted = encryption.encrypt(plain);
    expect(encrypted).not.toContain(plain);
    expect(encryption.decrypt(encrypted)).toBe(plain);
  });

  test('produces a different ciphertext each time (random IV)', () => {
    const a = encryption.encrypt('same-secret');
    const b = encryption.encrypt('same-secret');
    expect(a).not.toBe(b);
  });

  test('rejects a tampered ciphertext', () => {
    const encrypted = encryption.encrypt('JBSWY3DPEHPK3PXP');
    const [iv, tag, data] = encrypted.split('.');
    const tampered = [iv, tag, Buffer.from('tampered').toString('base64')].join('.');
    expect(() => encryption.decrypt(tampered)).toThrow();
    void data;
  });
});
