'use strict';
const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const scryptAsync = promisify(scrypt);
const KEY_LENGTH = 64;
const COST = 16384;
const SCRYPT_OPTIONS = { N: COST, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, KEY_LENGTH, SCRYPT_OPTIONS);
  return 'scrypt$' + COST + '$' + salt.toString('hex') + '$' + derived.toString('hex');
}

async function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt' || parts[1] !== String(COST) ||
      !/^[0-9a-f]{32}$/.test(parts[2]) || !/^[0-9a-f]{128}$/.test(parts[3])) return false;
  const expected = Buffer.from(parts[3], 'hex');
  const derived = await scryptAsync(password, Buffer.from(parts[2], 'hex'), KEY_LENGTH, SCRYPT_OPTIONS);
  return timingSafeEqual(derived, expected);
}
module.exports = { hashPassword, verifyPassword };
