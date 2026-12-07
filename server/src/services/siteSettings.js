'use strict';
// Admin-controlled site settings backed by app_settings (key/value).
// Single source of truth for defaults + validation; cached briefly so
// hot paths (maintenance gate, register, upload) stay cheap.
const prisma = require('../db/prisma');

const DEFAULTS = {
  site_name: 'Social',
  site_tagline: 'Connect · Share · Belong',
  registration_open: '1',
  email_verification_required: '1',
  maintenance_mode: '0',
  maintenance_message: 'We are doing some maintenance and will be back soon.',
  announcement_enabled: '0',
  announcement_text: '',
  max_upload_mb: '50',
  feed_algorithm_enabled: '1',
  reels_algorithm_enabled: '1',
  verification_price: '',
  verification_instructions:
    'To get verified, contact the site admin to complete payment, then submit your request here with the transaction number.',
  verification_promo_enabled: '1',
  verification_promo_headline: '',
  verification_trial_enabled: '1',
  report_auto_hide_threshold: '5',
};

const BOOL_KEYS = [
  'registration_open', 'email_verification_required', 'maintenance_mode',
  'announcement_enabled', 'feed_algorithm_enabled', 'reels_algorithm_enabled',
  'verification_promo_enabled', 'verification_trial_enabled',
];
const TEXT_LIMITS = {
  site_name: 60, site_tagline: 120, maintenance_message: 500,
  announcement_text: 500, verification_price: 200,
  verification_instructions: 4000, verification_promo_headline: 200,
};

let cache = null;
let cacheAt = 0;
const TTL_MS = 5000;

async function rawSettings() {
  if (cache && Date.now() - cacheAt < TTL_MS) return cache;
  const rows = await prisma.appSetting.findMany({
    where: { key: { in: Object.keys(DEFAULTS) } },
  }).catch(() => []);
  const map = { ...DEFAULTS };
  for (const r of rows) if (r.value != null) map[r.key] = String(r.value);
  cache = map;
  cacheAt = Date.now();
  return map;
}

function shape(map) {
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (BOOL_KEYS.includes(k)) out[k] = v !== '0';
    else if (k === 'max_upload_mb' || k === 'report_auto_hide_threshold') out[k] = Number(v) || Number(DEFAULTS[k]);
    else out[k] = v;
  }
  return out;
}

async function getSiteSettings() {
  return shape(await rawSettings());
}

function publicSettings(s) {
  return {
    site_name: s.site_name,
    site_tagline: s.site_tagline,
    registration_open: s.registration_open,
    email_verification_required: s.email_verification_required,
    maintenance_mode: s.maintenance_mode,
    maintenance_message: s.maintenance_message,
    announcement_enabled: s.announcement_enabled,
    announcement_text: s.announcement_text,
    max_upload_mb: s.max_upload_mb,
  };
}

/** Validate + persist a partial update. Returns {settings, changed:[keys]}. */
async function updateSiteSettings(body, userId) {
  const updates = {};
  for (const key of Object.keys(DEFAULTS)) {
    if (!(key in (body || {}))) continue;
    const v = body[key];
    if (BOOL_KEYS.includes(key)) {
      if (typeof v !== 'boolean') throw Object.assign(new Error(`${key} must be true or false`), { status: 400, code: 'validation_error' });
      updates[key] = v ? '1' : '0';
    } else if (key === 'max_upload_mb') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 1 || n > 200) throw Object.assign(new Error('max_upload_mb must be between 1 and 200'), { status: 400, code: 'validation_error' });
      updates[key] = String(Math.round(n));
    } else if (key === 'report_auto_hide_threshold') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 100) throw Object.assign(new Error('report_auto_hide_threshold must be between 1 and 100'), { status: 400, code: 'validation_error' });
      updates[key] = String(n);
    } else {
      if (typeof v !== 'string') throw Object.assign(new Error(`${key} must be text`), { status: 400, code: 'validation_error' });
      const text = v.trim().slice(0, TEXT_LIMITS[key] || 500);
      if (key === 'site_name' && !text) throw Object.assign(new Error('site_name cannot be empty'), { status: 400, code: 'validation_error' });
      updates[key] = text;
    }
  }
  const changed = Object.keys(updates);
  if (!changed.length) throw Object.assign(new Error('No settings provided'), { status: 400, code: 'validation_error' });
  for (const [key, value] of Object.entries(updates)) {
    await prisma.appSetting.upsert({
      where: { key },
      create: { key, value, updated_by: userId },
      update: { value, updated_by: userId },
    });
  }
  cache = null;
  return { settings: await getSiteSettings(), changed };
}

module.exports = { DEFAULTS, getSiteSettings, publicSettings, updateSiteSettings };
