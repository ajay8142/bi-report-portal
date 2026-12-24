jest.mock('../config/db');
jest.mock('bcryptjs');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const authController = require('../controllers/authController');
const tokenService = require('../services/tokenService');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

const baseUser = {
  USER_ID: 1, NAME: 'Alice', EMAIL: 'a@b.com', PASSWORD_HASH: 'hash',
  ROLE: 'CLIENT', IS_ACTIVE: 1, REPORT_LANGUAGE: 'EN', MFA_REQUIRED: 0, MFA_ENABLED: 0,
};

describe('authController.login', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    bcrypt.compare.mockResolvedValue(true);
  });

  test('rejects wrong credentials', async () => {
    db.execute.mockResolvedValueOnce({ rows: [] });
    const req = { body: { user_name: 'nobody', password: 'x' } };
    const res = mockRes();
    await authController.login(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('rejects a disabled account', async () => {
    db.execute.mockResolvedValueOnce({ rows: [{ ...baseUser, IS_ACTIVE: 0 }] });
    const req = { body: { user_name: 'alice', password: 'x' } };
    const res = mockRes();
    await authController.login(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('MFA off: issues a normal access + refresh token', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [baseUser] }) // SELECT USERS
      .mockResolvedValueOnce({ rows: [], rowsAffected: 0 }) // UPDATE CURRENT_BRANCH
      .mockResolvedValueOnce({ rows: [], rowsAffected: 1 }); // INSERT USER_REFRESH_TOKENS
    const req = { body: { user_name: 'alice', password: 'x' } };
    const res = mockRes();
    await authController.login(req, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.success).toBe(true);
    expect(payload.mfa_required).toBeUndefined();
    expect(payload.mfa_setup_required).toBeUndefined();
    expect(tokenService.verify(payload.token).purpose).toBe('access');
    expect(payload.refreshToken).toEqual(expect.any(String));
  });

  test('MFA enabled: returns only mfa_required + a 5-minute mfa_pending token, no access/refresh token', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_ENABLED: 1 }] })
      .mockResolvedValueOnce({ rows: [], rowsAffected: 0 }); // UPDATE CURRENT_BRANCH
    const req = { body: { user_name: 'alice', password: 'x' } };
    const res = mockRes();
    await authController.login(req, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.mfa_required).toBe(true);
    expect(payload.token).toBeDefined();
    expect(payload.refreshToken).toBeUndefined();
    expect(tokenService.verify(payload.token).purpose).toBe('mfa_pending');
  });

  test('MFA required but not set up: returns mfa_setup_required + a 10-minute mfa_setup token', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_REQUIRED: 1, MFA_ENABLED: 0 }] })
      .mockResolvedValueOnce({ rows: [], rowsAffected: 0 });
    const req = { body: { user_name: 'alice', password: 'x' } };
    const res = mockRes();
    await authController.login(req, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.mfa_setup_required).toBe(true);
    expect(payload.refreshToken).toBeUndefined();
    expect(tokenService.verify(payload.token).purpose).toBe('mfa_setup');
  });
});

describe('authController.refresh', () => {
  beforeEach(() => jest.clearAllMocks());

  test('refuses refresh when MFA is required but not yet enabled', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ ID: 1, USER_ID: 1, EXPIRES_AT: new Date(Date.now() + 100000), REVOKED_AT: null }] }) // lookup
      .mockResolvedValueOnce({ rowsAffected: 1 }) // atomic revoke
      .mockResolvedValueOnce({ rows: [], rowsAffected: 1 }) // issue new refresh token
      .mockResolvedValueOnce({ rows: [{ ...baseUser, MFA_REQUIRED: 1, MFA_ENABLED: 0 }] }) // SELECT USERS
      .mockResolvedValueOnce({ rowsAffected: 1 }); // revoke on rejection
    const req = { body: { refreshToken: 'some-raw-token' } };
    const res = mockRes();
    await authController.refresh(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });
});
