// backend/middleware/auth.js
const jwt = require('jsonwebtoken');

function verifyRequest(req, res, allowedPurposes) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ success: false, code: 'NO_TOKEN', message: 'No token provided' });
    return false;
  }
  let payload;
  try {
    payload = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET);
  } catch {
    res.status(401).json({ success: false, code: 'TOKEN_EXPIRED', message: 'Invalid or expired token' });
    return false;
  }
  // Every token minted by this app carries a `purpose` claim (tokenService.js).
  // A route only accepts the purposes it explicitly allows, so a short-lived
  // mfa_pending/mfa_setup token can never be replayed against a normal
  // protected API, and vice versa.
  if (!allowedPurposes.includes(payload.purpose)) {
    res.status(401).json({ success: false, code: 'WRONG_TOKEN_PURPOSE', message: 'This token cannot be used here' });
    return false;
  }
  req.user = payload;
  return true;
}

// Default: ordinary protected routes, requires a normal 'access' token.
function auth(req, res, next) {
  if (verifyRequest(req, res, ['access'])) next();
}

// For the handful of MFA routes that also accept an mfa_pending / mfa_setup
// token (e.g. /mfa/verify only takes mfa_pending; /mfa/setup and /mfa/enable
// take either a normal access token or an mfa_setup token).
auth.allowPurposes = (purposes) => (req, res, next) => {
  if (verifyRequest(req, res, purposes)) next();
};

module.exports = auth;
