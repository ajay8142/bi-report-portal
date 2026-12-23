const jwt = require('jsonwebtoken');
const auth = require('../middleware/auth');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

function tokenFor(purpose, extra = {}) {
  return jwt.sign({ userId: 1, ...extra, purpose }, process.env.JWT_SECRET, { expiresIn: '5m' });
}

describe('auth middleware purpose enforcement', () => {
  test('no Authorization header -> 401', () => {
    const req = { headers: {} };
    const res = mockRes();
    const next = jest.fn();
    auth(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('default export accepts only purpose=access', () => {
    const req = { headers: { authorization: `Bearer ${tokenFor('access')}` } };
    const res = mockRes();
    const next = jest.fn();
    auth(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.user.purpose).toBe('access');
  });

  test('default export rejects mfa_pending token on a normal protected route', () => {
    const req = { headers: { authorization: `Bearer ${tokenFor('mfa_pending')}` } };
    const res = mockRes();
    const next = jest.fn();
    auth(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'WRONG_TOKEN_PURPOSE' }));
  });

  test('default export rejects mfa_setup token on a normal protected route', () => {
    const req = { headers: { authorization: `Bearer ${tokenFor('mfa_setup')}` } };
    const res = mockRes();
    const next = jest.fn();
    auth(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('allowPurposes(["mfa_pending"]) rejects an access token', () => {
    const pendingOnly = auth.allowPurposes(['mfa_pending']);
    const req = { headers: { authorization: `Bearer ${tokenFor('access')}` } };
    const res = mockRes();
    const next = jest.fn();
    pendingOnly(req, res, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('allowPurposes(["access","mfa_setup"]) accepts either', () => {
    const setupOrAccess = auth.allowPurposes(['access', 'mfa_setup']);
    for (const purpose of ['access', 'mfa_setup']) {
      const req = { headers: { authorization: `Bearer ${tokenFor(purpose)}` } };
      const res = mockRes();
      const next = jest.fn();
      setupOrAccess(req, res, next);
      expect(next).toHaveBeenCalled();
    }
  });

  test('expired token -> 401', () => {
    const expired = jwt.sign({ userId: 1, purpose: 'access' }, process.env.JWT_SECRET, { expiresIn: -10 });
    const req = { headers: { authorization: `Bearer ${expired}` } };
    const res = mockRes();
    const next = jest.fn();
    auth(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });
});
