'use strict';
const path = require('node:path');
const express = require('express');
const VIEWS_DIR = path.join(__dirname, '..', '..', 'views');
const router = express.Router();
function sendView(res, name, opts = {}) {
  res.setHeader('Cache-Control', 'no-store');
  if (opts.noReferrer) res.setHeader('Referrer-Policy', 'no-referrer');
  res.type('html');
  res.sendFile(path.join(VIEWS_DIR, name));
}
router.get('/', (req, res) => res.redirect(302, '/signup'));
router.get('/signup', (req, res) => sendView(res, 'signup.html'));
router.get('/login', (req, res) => sendView(res, 'login.html'));
router.get('/forgot-password', (req, res) => sendView(res, 'forgot-password.html', { noReferrer: true }));
router.get('/reset-password', (req, res) => sendView(res, 'reset-password.html', { noReferrer: true }));
router.get('/account', (req, res) => sendView(res, 'account.html'));
router.get('/settings', (req, res) => sendView(res, 'settings.html'));
router.get('/chat', (req, res) => {
  if (!require('../auth/session').currentSession(req, req.app.locals.store)) return res.redirect(302, '/login');
  sendView(res, 'chat.html');
});
module.exports = router;
