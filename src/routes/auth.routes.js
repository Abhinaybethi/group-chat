'use strict';

const express = require('express');
const { validateSignup, validateLogin } = require('../../public/js/validation');

const router = express.Router();

const PHASE_2_MESSAGE =
  'Your details passed validation. Account creation is not enabled in Phase 1 — nothing was saved. Secure authentication will be connected in Phase 2.';

const PHASE_2_LOGIN_MESSAGE =
  'Your details passed validation. Sign-in is not enabled in Phase 1. Secure authentication, sessions and password storage will be connected in Phase 2.';

function noStore(res) {
  res.setHeader('Cache-Control', 'no-store');
}

/**
 * Phase 1 deliberately stops at validation. There is no database, no session
 * and no password storage. The 200 response confirms validation only and
 * explicitly reports `authenticated: false`, so nothing can be mistaken for
 * a real account creation or login.
 */
router.post('/signup', (req, res) => {
  noStore(res);
  const body = req.body || {};
  const result = validateSignup({
    fullName: body.fullName,
    email: body.email,
    phone: body.phone,
    country: body.country,
    password: body.password
  });

  if (!result.valid) {
    return res.status(422).json({
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Please correct the highlighted fields.',
      errors: result.errors
    });
  }

  return res.status(200).json({
    ok: true,
    validated: true,
    authenticated: false,
    code: 'AUTH_NOT_IMPLEMENTED',
    phase: 2,
    message: PHASE_2_MESSAGE
  });
});

router.post('/login', (req, res) => {
  noStore(res);
  const body = req.body || {};
  const result = validateLogin({
    identifier: body.identifier,
    password: body.password
  });

  if (!result.valid) {
    return res.status(422).json({
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Please correct the highlighted fields.',
      errors: result.errors
    });
  }

  return res.status(200).json({
    ok: true,
    validated: true,
    authenticated: false,
    code: 'AUTH_NOT_IMPLEMENTED',
    phase: 2,
    message: PHASE_2_LOGIN_MESSAGE
  });
});

module.exports = router;
