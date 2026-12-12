'use strict';

const path = require('path');
const express = require('express');

const VIEWS_DIR = path.join(__dirname, '..', '..', 'views');
const router = express.Router();

function sendView(res, fileName) {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(VIEWS_DIR, fileName));
}

router.get('/', (req, res) => {
  res.redirect(302, '/signup');
});

router.get('/signup', (req, res) => {
  sendView(res, 'signup.html');
});

router.get('/login', (req, res) => {
  sendView(res, 'login.html');
});

module.exports = router;
