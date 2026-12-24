// backend/routes/mfaRoutes.js
const router = require('express').Router();
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');
const schemas = require('../validation/mfaSchemas');
const ctrl = require('../controllers/mfaController');

// setup/enable accept either a normal access token (opt-in from Profile) or an
// mfa_setup token (first login for a MFA_REQUIRED user). verify only ever
// accepts the short-lived mfa_pending token issued by login step 1.
const setupOrAccess = auth.allowPurposes(['access', 'mfa_setup']);
const pendingOnly = auth.allowPurposes(['mfa_pending']);

router.post('/setup', setupOrAccess, validate(schemas.setup), ctrl.setup);
router.post('/enable', setupOrAccess, validate(schemas.enable), ctrl.enable);
router.post('/verify', pendingOnly, validate(schemas.verify), ctrl.verify);
router.post('/change-device/start', auth, validate(schemas.changeDeviceStart), ctrl.changeDeviceStart);
router.post('/change-device/confirm', auth, validate(schemas.changeDeviceConfirm), ctrl.changeDeviceConfirm);
router.post('/disable', auth, validate(schemas.disable), ctrl.disable);

module.exports = router;
