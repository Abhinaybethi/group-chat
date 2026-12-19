'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Environment configuration loader.
 *
 * Cove reads configuration from `process.env`. In production the variables are
 * supplied by the process manager (PM2, systemd, container runtime), but for
 * local development they usually live in a `.env` file next to `package.json`.
 *
 * This module loads that file without adding a runtime dependency:
 *
 *  - Node >= 20.12 exposes `process.loadEnvFile()`, which is used when present.
 *  - A tiny parser is used as a fallback for older runtimes.
 *
 * Variables that are already present in `process.env` always win, so an
 * explicit shell override (or a PM2 `--env` flag) takes precedence over the
 * file. The `.env` file itself is git-ignored and is never served to clients.
 */

const DEFAULT_ENV_FILE = path.join(process.cwd(), '.env');

/**
 * Parse the contents of a dotenv-style file.
 * @param {string} text
 * @returns {Object<string,string>}
 */
function parseEnvFile(text) {
  const parsed = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(separator + 1).trim();
    if (value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

/**
 * Load environment variables from a dotenv-style file.
 *
 * The file is parsed in-process rather than through `process.loadEnvFile()`:
 * the built-in loader writes to the real process environment, which is not
 * visible from every runtime that embeds Cove (test runners, workers), and it
 * behaves differently depending on the Node version in use. The explicit
 * parser keeps one predictable rule everywhere: a variable that already
 * exists in `process.env` is never overwritten by the file.
 *
 * @param {{file?: string}} [options]
 * @returns {{loaded: boolean, path: string, loader: string|null, reason: string|null}}
 */
function loadEnv(options = {}) {
  const file = options.file || DEFAULT_ENV_FILE;

  let stat = null;
  try {
    stat = fs.statSync(file);
  } catch {
    return { loaded: false, path: file, loader: null, reason: 'MISSING' };
  }
  if (!stat.isFile()) {
    return { loaded: false, path: file, loader: null, reason: 'NOT_A_FILE' };
  }

  try {
    const parsed = parseEnvFile(fs.readFileSync(file, 'utf8'));
    let applied = 0;
    for (const [key, value] of Object.entries(parsed)) {
      if (!Object.prototype.hasOwnProperty.call(process.env, key)) {
        process.env[key] = value;
        applied += 1;
      }
    }
    return { loaded: true, path: file, loader: 'manual', applied, reason: null };
  } catch (error) {
    return { loaded: false, path: file, loader: null, reason: 'READ_FAILED:' + error.message };
  }
}

module.exports = { loadEnv, parseEnvFile, DEFAULT_ENV_FILE };
