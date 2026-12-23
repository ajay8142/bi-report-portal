jest.mock('../config/db');
const db = require('../config/db');
const tokenService = require('../services/tokenService');

const user = { USER_ID: 42, EMAIL: 'a@b.com', ROLE: 'CLIENT', NAME: 'Alice', language: 'en' };

describe('tokenService JWTs', () => {
  test('access token carries purpose=access and the normal claims', () => {
    const token = tokenService.signAccessToken(user);
    const payload = tokenService.verify(token);
    expect(payload.purpose).toBe('access');
    expect(payload.userId).toBe(42);
    expect(payload.role).toBe('CLIENT');
  });

  test('mfa_pending token only carries userId + purpose', () => {
    const token = tokenService.signMfaPendingToken(user);
    const payload = tokenService.verify(token);
    expect(payload.purpose).toBe('mfa_pending');
    expect(payload.userId).toBe(42);
    expect(payload.role).toBeUndefined();
  });

  test('mfa_setup token carries normal claims with purpose=mfa_setup', () => {
    const token = tokenService.signMfaSetupToken(user);
    const payload = tokenService.verify(token);
    expect(payload.purpose).toBe('mfa_setup');
    expect(payload.email).toBe('a@b.com');
  });
});

describe('tokenService refresh tokens', () => {
  beforeEach(() => jest.clearAllMocks());

  test('issueRefreshToken inserts a hashed token, never the raw one', async () => {
    db.execute.mockResolvedValue({ rows: [], rowsAffected: 1 });
    const raw = await tokenService.issueRefreshToken(42);
    expect(raw).toEqual(expect.any(String));
    const [sql, binds] = db.execute.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO USER_REFRESH_TOKENS/);
    expect(binds.tokenHash).not.toBe(raw);
    expect(binds.tokenHash).toHaveLength(64); // sha256 hex
  });

  test('rotateRefreshToken rejects an unknown token', async () => {
    db.execute.mockResolvedValueOnce({ rows: [] }); // SELECT finds nothing
    const result = await tokenService.rotateRefreshToken('bogus-token');
    expect(result).toBeNull();
  });

  test('rotateRefreshToken rejects an expired token', async () => {
    db.execute.mockResolvedValueOnce({
      rows: [{ ID: 1, USER_ID: 42, EXPIRES_AT: new Date(Date.now() - 1000), REVOKED_AT: null }],
    });
    const result = await tokenService.rotateRefreshToken('expired-token');
    expect(result).toBeNull();
  });

  test('rotateRefreshToken rejects an already-revoked token', async () => {
    db.execute.mockResolvedValueOnce({
      rows: [{ ID: 1, USER_ID: 42, EXPIRES_AT: new Date(Date.now() + 100000), REVOKED_AT: new Date() }],
    });
    const result = await tokenService.rotateRefreshToken('reused-token');
    expect(result).toBeNull();
  });

  test('rotateRefreshToken rejects when the atomic revoke races and loses (replay)', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ ID: 1, USER_ID: 42, EXPIRES_AT: new Date(Date.now() + 100000), REVOKED_AT: null }] })
      .mockResolvedValueOnce({ rowsAffected: 0 }); // another request revoked it first
    const result = await tokenService.rotateRefreshToken('raced-token');
    expect(result).toBeNull();
  });

  test('rotateRefreshToken succeeds and issues a new token on a valid, unused one', async () => {
    db.execute
      .mockResolvedValueOnce({ rows: [{ ID: 1, USER_ID: 42, EXPIRES_AT: new Date(Date.now() + 100000), REVOKED_AT: null }] })
      .mockResolvedValueOnce({ rowsAffected: 1 }) // atomic revoke succeeds
      .mockResolvedValueOnce({ rows: [], rowsAffected: 1 }); // issueRefreshToken's INSERT
    const result = await tokenService.rotateRefreshToken('good-token');
    expect(result).toEqual({ userId: 42, rawToken: expect.any(String) });
  });
});
