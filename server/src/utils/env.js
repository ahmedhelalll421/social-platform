const fs = require('fs');
const path = require('path');

/**
 * Loads environment variables from server/.env when present.
 * Safe to require multiple times; dotenv ignores a second load.
 */
function loadEnv() {
  try {
    // eslint-disable-next-line global-require
    require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
  } catch (_) {
    // dotenv is a hard dependency; if it fails, env just stays unset.
  }
}

loadEnv();

module.exports = { loadEnv };
