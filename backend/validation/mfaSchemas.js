// backend/validation/mfaSchemas.js
const Joi = require('joi');

// Codes are kept as strings (not numbers) everywhere so a leading zero in a
// TOTP code ("012345") survives — see frontend MFA screens.
const code = Joi.string().trim().min(6).max(11).required(); // 6-digit TOTP or XXXXX-XXXXX backup code

module.exports = {
  setup: {
    body: Joi.object({ password: Joi.string().required() }),
  },

  enable: {
    body: Joi.object({ code }),
  },

  verify: {
    body: Joi.object({ code }),
  },

  changeDeviceStart: {
    body: Joi.object({ password: Joi.string().required(), code }),
  },

  changeDeviceConfirm: {
    body: Joi.object({ code }),
  },

  disable: {
    body: Joi.object({ password: Joi.string().required(), code }),
  },
};
