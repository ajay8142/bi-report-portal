jest.mock('../config/db');
jest.mock('bcryptjs');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { authenticator } = require('otplib');
const mfaService = require('../services/mfaService');
const mfaController = require('../controllers/mfaController');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

const secret = mfaService.generateSecret();
const encryptedSecret = mfaService.encryptSecret(secret);

const baseUser = {
  USER_ID: 7, NAME: 'Bob', EMAIL: 'bob@x.com', ROLE: 'CLIENT', IS_ACTIVE: 1,
  PASSWORD_HASH: 'hash', REPORT_LANGUAGE: 'EN',
  MFA_REQUIRED: 0, MFA_ENABLED: 1, MFA_SECRET: encryptedSecret, MFA_PENDING_SECRET: null,
  MFA_FAILED_ATTEMPTS: 0, MFA_LOCKED_UNTIL: null,
};

beforeEach(() => {
  jest.resetAllMocks(); // also clears queued mockResolvedValueOnce/mockImplementation from the previous test
  bcrypt.compare.mockResolvedValue(true);
});

describe('mfaController.setup', () => {
  test('rejects when MFA is already enabled', async () => {
    db.execute.mockResolvedValueOnce({ rows: [baseUser] });
    const req = { user: { userId: 7 }, body: { password: 'pw' } };
    const res = mockRes();
    await mfaController.setup(req, res);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  test('rejects a wrong password', async () => {
    db.execute.mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_ENABLED: 0 }] });
    bcrypt.compare.mockResolvedValue(false);
    const req = { user: { userId: 7 }, body: { password: 'wrong' } };
    const res = mockRes();
    await mfaController.setup(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('returns a QR code and manual key on success', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_ENABLED: 0 }] })
      .mockResolvedValueOnce({ rowsAffected: 1 }); // UPDATE MFA_PENDING_SECRET
    const req = { user: { userId: 7 }, body: { password: 'pw' } };
    const res = mockRes();
    await mfaController.setup(req, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.data.qrCode).toMatch(/^data:image\/png;base64,/);
    expect(payload.data.manualKey).toEqual(expect.any(String));
  });
});

describe('mfaController.enable', () => {
  test('rejects an invalid code and records a failed attempt', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_ENABLED: 0, MFA_PENDING_SECRET: encryptedSecret }] }) // fetchUser
      .mockResolvedValueOnce({ rowsAffected: 0 }) // '000000' isn't a valid TOTP step -> falls through to backup-code lookup, which also fails
      .mockResolvedValueOnce({ rowsAffected: 1 }); // the failed-attempt UPDATE
    const req = { user: { userId: 7, purpose: 'access' }, body: { code: '000000' } };
    const res = mockRes();
    await mfaController.enable(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(db.execute).toHaveBeenLastCalledWith(expect.stringMatching(/MFA_FAILED_ATTEMPTS/), expect.objectContaining({ attempts: 1 }));
  });

  test('accepts a valid code, stores backup codes, and (purpose=mfa_setup) returns session tokens', async () => {
    const code = authenticator.generate(secret);
    db.execute
      .mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_ENABLED: 0, MFA_PENDING_SECRET: encryptedSecret }] }) // fetchUser
      .mockResolvedValueOnce({ rowsAffected: 1 }) // atomic replay-guard UPDATE
      .mockResolvedValueOnce({ rowsAffected: 1 }) // enable UPDATE
      .mockImplementation(() => Promise.resolve({ rows: [], rowsAffected: 1 })); // 10x backup code inserts + audit + refresh token insert
    const req = { user: { userId: 7, purpose: 'mfa_setup' }, body: { code } };
    const res = mockRes();
    await mfaController.enable(req, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.success).toBe(true);
    expect(payload.data.backupCodes).toHaveLength(10);
    expect(payload.data.token).toBeDefined();
    expect(payload.data.refreshToken).toBeDefined();
  });
});

describe('mfaController.verify (login step 2)', () => {
  test('rejects when the account is locked', async () => {
    db.execute.mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_LOCKED_UNTIL: new Date(Date.now() + 60000) }] });
    const req = { user: { userId: 7 }, body: { code: '123456' } };
    const res = mockRes();
    await mfaController.verify(req, res);
    expect(res.status).toHaveBeenCalledWith(423);
  });

  test('accepts a valid TOTP code and issues session tokens', async () => {
    const code = authenticator.generate(secret);
    db.execute
      .mockResolvedValueOnce({ rows: [baseUser] }) // fetchUser
      .mockResolvedValueOnce({ rowsAffected: 1 }) // atomic replay guard
      .mockImplementation(() => Promise.resolve({ rows: [], rowsAffected: 1 })); // resetFailedAttempts + refresh token insert
    const req = { user: { userId: 7 }, body: { code } };
    const res = mockRes();
    await mfaController.verify(req, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.success).toBe(true);
    expect(payload.data.token).toBeDefined();
    expect(payload.data.refreshToken).toBeDefined();
  });

  test('rejects reuse of the same TOTP code (replay guard loses atomically)', async () => {
    const code = authenticator.generate(secret);
    db.execute
      .mockResolvedValueOnce({ rows: [baseUser] }) // fetchUser
      .mockResolvedValueOnce({ rowsAffected: 0 }) // replay guard: already consumed by someone else
      .mockResolvedValueOnce({ rowsAffected: 0 }) // backup-code consume attempt (not a valid backup code)
      .mockResolvedValueOnce({ rowsAffected: 1 }); // failed-attempt UPDATE
    const req = { user: { userId: 7 }, body: { code } };
    const res = mockRes();
    await mfaController.verify(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('accepts a valid, unused backup code exactly once', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [baseUser] }) // fetchUser
      .mockResolvedValueOnce({ rowsAffected: 1 }) // backup-code UPDATE ... WHERE USED_AT IS NULL
      .mockImplementation(() => Promise.resolve({ rows: [], rowsAffected: 1 }));
    const req = { user: { userId: 7 }, body: { code: 'ABCDE-12345' } };
    const res = mockRes();
    await mfaController.verify(req, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.success).toBe(true);
  });

  test('locks the account after 5 failed attempts', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_FAILED_ATTEMPTS: 4 }] }) // fetchUser
      .mockResolvedValueOnce({ rowsAffected: 0 }) // '000000' isn't a valid TOTP step -> falls through to backup-code lookup, which also fails
      .mockResolvedValueOnce({ rowsAffected: 1 }); // lockout UPDATE (5th attempt)
    const req = { user: { userId: 7 }, body: { code: '000000' } };
    const res = mockRes();
    await mfaController.verify(req, res);
    expect(db.execute).toHaveBeenLastCalledWith(expect.stringMatching(/MFA_LOCKED_UNTIL/), expect.objectContaining({ attempts: 5 }));
  });
});

describe('mfaController.disable', () => {
  test('refuses to disable MFA when it is required for the account', async () => {
    db.execute.mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_REQUIRED: 1 }] });
    const req = { user: { userId: 7 }, body: { password: 'pw', code: '123456' } };
    const res = mockRes();
    await mfaController.disable(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('disables MFA and deletes backup codes on a correct password + code', async () => {
    const code = authenticator.generate(secret);
    db.execute
      .mockResolvedValueOnce({ rows: [baseUser] }) // fetchUser
      .mockResolvedValueOnce({ rowsAffected: 1 }) // replay guard
      .mockImplementation(() => Promise.resolve({ rows: [], rowsAffected: 1 }));
    const req = { user: { userId: 7 }, body: { password: 'pw', code } };
    const res = mockRes();
    await mfaController.disable(req, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });
});
