'use strict';
/**
 * Developer app management (session-authenticated, used by
 * Settings → Developers). The public API itself lives at /api/v1
 * (middleware/v1.js) and authenticates with API keys, not sessions.
 */
const express = require('express');
const crypto = require('crypto');
const prisma = require('../db/prisma');
const { requireAuth } = require('../middleware/auth');
const { z, validateBody } = require('../middleware/validate');
const { badRequest, notFound, forbidden } = require('../middleware/errorHandler');
const { writeAudit } = require('../middleware/audit');
const dev = require('../services/developerApi');

const router = express.Router();
router.use(requireAuth);

const MAX_APPS_PER_USER = 10;
const MAX_KEYS_PER_APP = 5;
const MAX_WEBHOOKS_PER_APP = 5;

function serializeApp(app) {
  return {
    id: app.id,
    name: app.name,
    description: app.description,
    scopes: dev.parseScopes(app.scopes),
    rate_limit_per_min: app.rate_limit_per_min,
    is_active: app.is_active,
    created_at: app.created_at,
    keys: (app.keys || []).map((k) => ({
      id: k.id, name: k.name, key_prefix: k.key_prefix,
      usage_count: k.usage_count, last_used_at: k.last_used_at,
      last_used_ip: k.last_used_ip, expires_at: k.expires_at,
      revoked_at: k.revoked_at, created_at: k.created_at,
    })),
    webhooks: (app.webhooks || []).map((w) => ({
      id: w.id, url: w.url,
      events: (() => { try { return JSON.parse(w.events || '[]'); } catch { return []; } })(),
      is_active: w.is_active, failure_count: w.failure_count,
      last_delivered_at: w.last_delivered_at, last_status: w.last_status,
      created_at: w.created_at,
    })),
  };
}

async function ownApp(req, id) {
  const app = await prisma.developerApp.findUnique({
    where: { id: Number(id) },
    include: { keys: { orderBy: { id: 'asc' } }, webhooks: { orderBy: { id: 'asc' } } },
  });
  if (!app) throw notFound('App not found');
  if (app.owner_id !== req.userId) throw forbidden('Not your app');
  return app;
}

router.get('/scopes', (req, res) => {
  const isAdmin = ['admin', 'super_admin'].includes(req.user.role);
  res.json({
    scopes: Object.entries(dev.SCOPES)
      .filter(([name]) => isAdmin || !dev.ADMIN_SCOPES.includes(name))
      .map(([name, description]) => ({ name, description, admin_only: dev.ADMIN_SCOPES.includes(name) })),
    webhook_events: dev.WEBHOOK_EVENTS,
    default_scopes: dev.DEFAULT_SCOPES,
  });
});

router.get('/apps', async (req, res, next) => {
  try {
    const apps = await prisma.developerApp.findMany({
      where: { owner_id: req.userId },
      include: { keys: { orderBy: { id: 'asc' } }, webhooks: { orderBy: { id: 'asc' } } },
      orderBy: { id: 'asc' },
    });
    res.json({ items: apps.map(serializeApp) });
  } catch (err) { next(err); }
});

router.post('/apps', validateBody(z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).optional(),
  scopes: z.array(z.string()).max(30).optional(),
})), async (req, res, next) => {
  try {
    const count = await prisma.developerApp.count({ where: { owner_id: req.userId } });
    if (count >= MAX_APPS_PER_USER) throw badRequest(`Maximum ${MAX_APPS_PER_USER} apps per account`);
    const scopes = dev.validateScopes(req.body.scopes || dev.DEFAULT_SCOPES, req.user);
    const app = await prisma.developerApp.create({
      data: {
        owner_id: req.userId,
        name: req.body.name,
        description: req.body.description || null,
        scopes: JSON.stringify(scopes),
        // Admins (platform keys) get a higher default limit.
        rate_limit_per_min: ['admin', 'super_admin'].includes(req.user.role) ? 600 : 120,
      },
      include: { keys: true, webhooks: true },
    });
    // First key is created with the app and shown exactly once.
    const generated = dev.generateApiKey();
    const key = await prisma.apiKey.create({
      data: { app_id: app.id, name: 'Default key', key_prefix: generated.prefix, key_hash: generated.hash },
    });
    writeAudit(req.userId, 'developer.app.create', { appId: app.id, scopes }, req.ip);
    res.status(201).json({
      ...serializeApp({ ...app, keys: [key] }),
      api_key: generated.key,
      warning: 'Save this API key now — it is shown only once and cannot be recovered.',
    });
  } catch (err) { next(err); }
});

router.patch('/apps/:id', validateBody(z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  scopes: z.array(z.string()).max(30).optional(),
  is_active: z.boolean().optional(),
})), async (req, res, next) => {
  try {
    const app = await ownApp(req, req.params.id);
    const data = {};
    if (req.body.name !== undefined) data.name = req.body.name;
    if (req.body.description !== undefined) data.description = req.body.description;
    if (req.body.is_active !== undefined) data.is_active = req.body.is_active;
    if (req.body.scopes !== undefined) {
      data.scopes = JSON.stringify(dev.validateScopes(req.body.scopes, req.user));
    }
    const updated = await prisma.developerApp.update({
      where: { id: app.id }, data,
      include: { keys: { orderBy: { id: 'asc' } }, webhooks: { orderBy: { id: 'asc' } } },
    });
    writeAudit(req.userId, 'developer.app.update', { appId: app.id }, req.ip);
    res.json(serializeApp(updated));
  } catch (err) { next(err); }
});

router.delete('/apps/:id', async (req, res, next) => {
  try {
    const app = await ownApp(req, req.params.id);
    await prisma.developerApp.delete({ where: { id: app.id } });
    writeAudit(req.userId, 'developer.app.delete', { appId: app.id }, req.ip);
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

router.post('/apps/:id/keys', validateBody(z.object({
  name: z.string().trim().max(80).optional(),
  expires_in_days: z.number().int().min(1).max(3650).optional(),
})), async (req, res, next) => {
  try {
    const app = await ownApp(req, req.params.id);
    const active = app.keys.filter((k) => !k.revoked_at).length;
    if (active >= MAX_KEYS_PER_APP) throw badRequest(`Maximum ${MAX_KEYS_PER_APP} active keys per app`);
    const generated = dev.generateApiKey();
    const key = await prisma.apiKey.create({
      data: {
        app_id: app.id,
        name: req.body.name || null,
        key_prefix: generated.prefix,
        key_hash: generated.hash,
        expires_at: req.body.expires_in_days
          ? new Date(Date.now() + req.body.expires_in_days * 86400000) : null,
      },
    });
    writeAudit(req.userId, 'developer.key.create', { appId: app.id, keyId: key.id }, req.ip);
    res.status(201).json({
      id: key.id, name: key.name, key_prefix: key.key_prefix,
      api_key: generated.key, expires_at: key.expires_at, created_at: key.created_at,
      warning: 'Save this API key now — it is shown only once and cannot be recovered.',
    });
  } catch (err) { next(err); }
});

router.post('/apps/:id/keys/:keyId/rotate', async (req, res, next) => {
  try {
    const app = await ownApp(req, req.params.id);
    const old = app.keys.find((k) => k.id === Number(req.params.keyId));
    if (!old) throw notFound('Key not found');
    const generated = dev.generateApiKey();
    const [, key] = await prisma.$transaction([
      prisma.apiKey.update({ where: { id: old.id }, data: { revoked_at: new Date() } }),
      prisma.apiKey.create({
        data: { app_id: app.id, name: old.name, key_prefix: generated.prefix, key_hash: generated.hash, expires_at: old.expires_at },
      }),
    ]);
    writeAudit(req.userId, 'developer.key.rotate', { appId: app.id, keyId: key.id }, req.ip);
    res.status(201).json({
      id: key.id, name: key.name, key_prefix: key.key_prefix,
      api_key: generated.key, created_at: key.created_at,
      warning: 'Old key revoked. Save the new key now — shown only once.',
    });
  } catch (err) { next(err); }
});

router.delete('/apps/:id/keys/:keyId', async (req, res, next) => {
  try {
    const app = await ownApp(req, req.params.id);
    const key = app.keys.find((k) => k.id === Number(req.params.keyId));
    if (!key) throw notFound('Key not found');
    await prisma.apiKey.update({ where: { id: key.id }, data: { revoked_at: new Date() } });
    writeAudit(req.userId, 'developer.key.revoke', { appId: app.id, keyId: key.id }, req.ip);
    res.json({ revoked: true });
  } catch (err) { next(err); }
});

router.post('/apps/:id/webhooks', validateBody(z.object({
  url: z.string().trim().max(500),
  events: z.array(z.enum(dev.WEBHOOK_EVENTS)).min(1),
})), async (req, res, next) => {
  try {
    const app = await ownApp(req, req.params.id);
    if (app.webhooks.length >= MAX_WEBHOOKS_PER_APP) {
      throw badRequest(`Maximum ${MAX_WEBHOOKS_PER_APP} webhooks per app`);
    }
    if (!dev.isSafeWebhookUrl(req.body.url)) {
      throw badRequest('Webhook URL must be a public https:// URL');
    }
    const secret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
    const hook = await prisma.webhook.create({
      data: { app_id: app.id, url: req.body.url, events: JSON.stringify(req.body.events), secret },
    });
    writeAudit(req.userId, 'developer.webhook.create', { appId: app.id, webhookId: hook.id }, req.ip);
    res.status(201).json({
      id: hook.id, url: hook.url, events: req.body.events,
      secret, is_active: true, created_at: hook.created_at,
      warning: 'Save the signing secret now — verify X-Social-Signature: sha256=HMAC_SHA256(secret, raw_body).',
    });
  } catch (err) { next(err); }
});

router.delete('/apps/:id/webhooks/:webhookId', async (req, res, next) => {
  try {
    const app = await ownApp(req, req.params.id);
    const hook = app.webhooks.find((w) => w.id === Number(req.params.webhookId));
    if (!hook) throw notFound('Webhook not found');
    await prisma.webhook.delete({ where: { id: hook.id } });
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

router.get('/apps/:id/usage', async (req, res, next) => {
  try {
    const app = await ownApp(req, req.params.id);
    const total = app.keys.reduce((sum, k) => sum + k.usage_count, 0);
    const deliveries = await prisma.webhookDelivery.findMany({
      where: { webhook: { app_id: app.id } },
      orderBy: { id: 'desc' }, take: 20,
      select: { id: true, event: true, status: true, attempts: true, response_status: true, created_at: true },
    });
    res.json({
      app_id: app.id, total_requests: total, rate_limit_per_min: app.rate_limit_per_min,
      keys: app.keys.map((k) => ({
        id: k.id, key_prefix: k.key_prefix, usage_count: k.usage_count,
        last_used_at: k.last_used_at, revoked: !!k.revoked_at,
      })),
      recent_webhook_deliveries: deliveries,
    });
  } catch (err) { next(err); }
});

module.exports = router;
