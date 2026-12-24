// backend/routes/authRoutes.js
const router   = require('express').Router();
const auth     = require('../middleware/auth');
const validate = require('../middleware/validate');
const schemas  = require('../validation/authSchemas');
const ctrl     = require('../controllers/authController');

module.exports = (limiters = {}) => {
  router.post('/login', ...[limiters.login].filter(Boolean), validate(schemas.login), ctrl.login);
  router.post('/refresh', validate(schemas.refresh), ctrl.refresh);
  router.post('/logout', validate(schemas.logout), ctrl.logout);
  router.get('/profile', auth, ctrl.getProfile);
  router.put('/profile', auth, validate(schemas.updateProfile), ctrl.updateProfile);
  router.put('/language', auth, validate(schemas.updateLanguage), ctrl.updateLanguage);
  router.put('/change-password', auth, validate(schemas.changePassword), ctrl.changePassword);
  return router;
};
