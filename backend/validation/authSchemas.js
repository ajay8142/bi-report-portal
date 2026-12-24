// backend/validation/authSchemas.js
const Joi = require('joi');
const { passwordComplexity, reportLanguage } = require('./common');

module.exports = {
  login: {
    body: Joi.object({
      user_name: Joi.string().trim().min(1).required(),
      password: Joi.string().required(),
    }),
  },

  changePassword: {
    body: Joi.object({
      currentPassword: Joi.string().required(),
      newPassword: passwordComplexity,
    }),
  },

  // Self-service: only the display name. Email and the USER_NAME (their
  // Flexcube id) are not user-editable.
  updateProfile: {
    body: Joi.object({
      name: Joi.string().trim().min(1).max(100).required(),
    }),
  },

  updateLanguage: {
    body: Joi.object({
      language: reportLanguage.required(),
    }),
  },

  refresh: {
    body: Joi.object({ refreshToken: Joi.string().required() }),
  },

  logout: {
    body: Joi.object({ refreshToken: Joi.string().allow('').optional() }),
  },
};
