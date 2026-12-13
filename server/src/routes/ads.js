// Ads — mounted at /api/ads (auto-loaded by app.js).
//
//   POST  /ads/campaigns                 paid (manual payment, pending
//                                        admin approval) or boost_live
//                                        (spends coins, active at once)
//   GET   /ads/campaigns/mine
//   PATCH /ads/campaigns/:id             {status: 'paused'|'active'}
//   POST  /ads/campaigns/:id/pause|resume
//   GET   /ads/next?placement=reels|home&contextCreatorId=
//   POST  /ads/:id/impression            {placement, contextCreatorId}
//   POST  /ads/:id/click                 {placement, contextCreatorId}
//   GET   /ads/campaigns/:id/stats       owner/admin
//   GET   /ads/config                    CPM/share/frequency + pay info
//   Admin: GET /ads/admin/campaigns, POST /ads/admin/campaigns/:id/approve|reject,
//          POST /ads/admin/house         free house ad (budget 0)
//
// Money: piasters Int. A charged impression costs CPM/1000 piasters
// (default CPM 5000 = 50 EGP/1000, so 5 piasters), capped at the
// remaining budget; the context creator earns ad_creator_share_pct
// (default 55%) via the wallet ledger (kind 'ad_revenue'), the platform
// keeps the rest (recorded on the AdEvent as charged - creator share,
// consistent with gift platform cuts). One charged impression and one
// click per user/campaign/day (unique constraint); /next additionally
// enforces the per-day frequency cap. House ads never charge. Boost
// campaigns complete when the live ends and unspent coins are refunded
// (services/live.js endLive). Settings live in the monetization config
// (ad_cpm_piastres / ad_creator_share_pct / ad_frequency_per_day,
// admin-editable via PUT /monetization/admin/settings).
'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const {
  getDb, fail, asyncHandler, parseId, requireAuth, requireRole,
} = require('../services/_shims');
const M = require('../services/monetization');
const L = require('../services/live');

const router = express.Router();
router.use(requireAuth);
const adminOnly = requireRole('admin', 'super_admin');

function limiter(name, max, windowMs = 60 * 1000) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    keyGenerator: (req) => `ads:${name}:${req.user ? req.user.id : req.ip}`,
    handler: (req, res) => fail(res, 429, 'rate_limited', 'Too many requests. Please try again later.'),
  });
}
const campaignLimiter = limiter('campaign', 30, 60 * 60 * 1000);
const eventLimiter = limiter('event', 600);

function pick(body, ...names) {
  for (const n of names) if (body && body[n] !== undefined) return body[n];
  return undefined;
}
function cleanString(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function cleanUrl(v) {
  const s = cleanString(v, 1000);
  if (!s) return null;
  return /^(https?:\/\/|\/)/.test(s) ? s : null;
}
function parseInterests(v) {
  let arr = [];
  if (Array.isArray(v)) arr = v;
  else if (typeof v === 'string') arr = v.split(',');
  return arr.map((t) => String(t).trim().toLowerCase().slice(0, 60)).filter(Boolean).slice(0, 20);
}
function parseDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
function isAdmin(req) {
  return ['admin', 'super_admin'].includes(req.user.role);
}

function campaignJson(c, { advertiser = null, host = null, extra = {} } = {}) {
  const remaining = Math.max(0, c.budget_piastres - c.spent_piastres);
  return {
    id: c.id,
    advertiser_id: c.advertiser_id,
    advertiserId: c.advertiser_id,
    advertiser,
    type: c.type,
    is_ad: true,
    is_house: c.type === 'house',
    title: c.title,
    body: c.body,
    media_url: c.media_url,
    mediaUrl: c.media_url,
    media_type: c.media_type,
    mediaType: c.media_type,
    cta_label: c.cta_label,
    ctaLabel: c.cta_label,
    cta_url: c.cta_url,
    ctaUrl: c.cta_url,
    placement: c.placement,
    target_interests: Array.isArray(c.target_interests) ? c.target_interests : [],
    targetInterests: Array.isArray(c.target_interests) ? c.target_interests : [],
    budget_piastres: c.budget_piastres,
    budgetPiasters: c.budget_piastres,
    budget_egp: c.budget_piastres / 100,
    spent_piastres: c.spent_piastres,
    spentPiasters: c.spent_piastres,
    spent_egp: c.spent_piastres / 100,
    remaining_piastres: remaining,
    remaining_egp: remaining / 100,
    cpm_piastres: c.cpm_piastres,
    cpmPiasters: c.cpm_piastres,
    cpm_egp: c.cpm_piastres / 100,
    status: c.status,
    starts_at: c.starts_at,
    startsAt: c.starts_at,
    ends_at: c.ends_at,
    endsAt: c.ends_at,
    live_id: c.live_id,
    liveId: c.live_id,
    host_id: c.host_id,
    hostId: c.host_id,
    host,
    payment_txn: c.payment_txn,
    created_at: c.created_at,
    createdAt: c.created_at,
    ...extra,
  };
}

async function serializeMany(db, rows) {
  if (!rows.length) return [];
  const [users, eventCounts] = await Promise.all([
    L.userSummaries(db, rows.flatMap((r) => [r.advertiser_id, r.host_id])),
    db.adEvent.groupBy({
      by: ['campaign_id', 'type'],
      where: { campaign_id: { in: rows.map((r) => r.id) } },
      _count: { _all: true },
    }),
  ]);
  const counts = new Map();
  for (const e of eventCounts) {
    if (!counts.has(e.campaign_id)) counts.set(e.campaign_id, { impressions: 0, clicks: 0 });
    counts.get(e.campaign_id)[e.type === 'click' ? 'clicks' : 'impressions'] = e._count._all;
  }
  return rows.map((r) => campaignJson(r, {
    advertiser: users.get(r.advertiser_id) || null,
    host: r.host_id ? users.get(r.host_id) || null : null,
    extra: counts.get(r.id) || { impressions: 0, clicks: 0 },
  }));
}

function parseCommon(req, { titleRequired = true } = {}) {
  const title = cleanString(pick(req.body, 'title'), 120);
  if (titleRequired && !title) return { error: 'title is required' };
  const placement = cleanString(pick(req.body, 'placement'), 20) || 'both';
  if (!['reels', 'home', 'both'].includes(placement)) return { error: 'placement must be reels, home or both' };
  const mediaType = cleanString(pick(req.body, 'media_type', 'mediaType'), 20) || null;
  if (mediaType && !['image', 'video'].includes(mediaType)) return { error: 'media_type must be image or video' };
  const mediaUrl = cleanUrl(pick(req.body, 'media_url', 'mediaUrl'));
  if (pick(req.body, 'media_url', 'mediaUrl') && !mediaUrl) return { error: 'media_url is invalid' };
  const ctaUrl = cleanUrl(pick(req.body, 'cta_url', 'ctaUrl', 'url'));
  if (pick(req.body, 'cta_url', 'ctaUrl', 'url') && !ctaUrl) return { error: 'cta_url is invalid' };
  const startsAt = parseDate(pick(req.body, 'starts_at', 'startsAt'));
  const endsAt = parseDate(pick(req.body, 'ends_at', 'endsAt'));
  if (startsAt === undefined) return { error: 'starts_at is invalid' };
  if (endsAt === undefined) return { error: 'ends_at is invalid' };
  if (startsAt && endsAt && endsAt <= startsAt) return { error: 'ends_at must be after starts_at' };
  return {
    data: {
      title,
      body: cleanString(pick(req.body, 'body', 'description'), 1000) || null,
      media_url: mediaUrl,
      media_type: mediaType,
      cta_label: cleanString(pick(req.body, 'cta_label', 'ctaLabel'), 40) || null,
      cta_url: ctaUrl,
      placement,
      target_interests: parseInterests(pick(req.body, 'target_interests', 'targetInterests', 'interests')),
      starts_at: startsAt,
      ends_at: endsAt,
    },
  };
}

// ---------------------------------------------------------------- config
router.get('/config', asyncHandler(async (req, res) => {
  const db = getDb();
  const settings = await M.getSettings(db);
  return res.json({
    ad_cpm_piastres: settings.ad_cpm_piastres,
    adCpmPiasters: settings.ad_cpm_piastres,
    ad_cpm_egp: settings.ad_cpm_piastres / 100,
    ad_creator_share_pct: settings.ad_creator_share_pct,
    adCreatorSharePct: settings.ad_creator_share_pct,
    ad_frequency_per_day: settings.ad_frequency_per_day,
    adFrequencyPerDay: settings.ad_frequency_per_day,
    live_max_viewers: settings.live_max_viewers,
    liveMaxViewers: settings.live_max_viewers,
    coin_value_piastres: settings.coin_value_piastres,
    payment_instructions: await M.getPaymentInstructions(db),
  });
}));

// ---------------------------------------------------------------- create campaign
router.post('/campaigns', campaignLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const type = cleanString(pick(req.body, 'type'), 20) || 'paid';
  if (!['paid', 'boost_live', 'house'].includes(type)) {
    return fail(res, 400, 'validation_error', 'type must be paid or boost_live');
  }
  if (type === 'house') {
    return fail(res, 403, 'forbidden', 'House ads are created by admins via /ads/admin/house');
  }
  const settings = await M.getSettings(db);
  if (!settings.enabled) return fail(res, 403, 'monetization_disabled', 'Creator monetization is currently disabled');

  if (type === 'boost_live') {
    const liveId = parseId(pick(req.body, 'live_id', 'liveId'));
    const coins = Number(pick(req.body, 'coins', 'coin_amount', 'coinAmount'));
    if (!liveId) return fail(res, 400, 'validation_error', 'live_id is required to boost a live stream');
    if (!Number.isInteger(coins) || coins <= 0 || coins > 1000000) {
      return fail(res, 400, 'validation_error', 'coins must be a positive integer');
    }
    const live = await L.getLive(db, liveId);
    if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
    if (live.host_id !== req.user.id) return fail(res, 403, 'forbidden', 'You can only boost your own live stream');
    if (live.status !== 'live') return fail(res, 409, 'not_live', 'You can only boost a live stream while it is live');
    const parsed = parseCommon(req, { titleRequired: false });
    if (parsed.error) return fail(res, 400, 'validation_error', parsed.error);
    const budget = coins * settings.coin_value_piastres;
    const idempotencyKey = cleanString(pick(req.body, 'idempotency_key', 'idempotencyKey'), 200) || null;
    let result;
    try {
      result = await db.$transaction(async (tx) => {
        const campaign = await tx.adCampaign.create({
          data: {
            ...parsed.data,
            title: parsed.data.title || live.title,
            body: parsed.data.body || 'Watch this live stream now',
            media_url: parsed.data.media_url || live.cover_url,
            cta_label: parsed.data.cta_label || 'Watch live',
            cta_url: parsed.data.cta_url || `/live/${live.id}`,
            advertiser_id: req.user.id,
            type: 'boost_live',
            budget_piastres: budget,
            cpm_piastres: settings.ad_cpm_piastres,
            status: 'active',
            starts_at: parsed.data.starts_at || new Date(),
            live_id: live.id,
            host_id: live.host_id,
          },
        });
        const debit = await M.applyLedger(tx, {
          userId: req.user.id, kind: 'ad_boost', coinsDelta: -coins,
          refType: 'ad_campaign', refId: campaign.id,
          idempotencyKey: idempotencyKey ? `ad-boost:${idempotencyKey}` : `ad-boost:campaign:${campaign.id}`,
          meta: { live_id: live.id, budget_piastres: budget },
        });
        if (debit.duplicate) throw new M.MonetizationError(409, 'DUPLICATE', 'This boost was already submitted');
        return { campaign, wallet: debit.wallet };
      });
    } catch (e) {
      if (e instanceof M.MonetizationError && e.code === 'INSUFFICIENT_BALANCE') {
        return fail(res, 402, 'insufficient_coins', 'You do not have enough coins to boost this live stream');
      }
      if (e instanceof M.MonetizationError) return fail(res, e.status, e.code.toLowerCase(), e.message);
      throw e;
    }
    const [json] = await serializeMany(db, [result.campaign]);
    return res.status(201).json({
      campaign: json, ...json,
      coins_spent: coins,
      wallet: { coins: result.wallet.coins, earnings_piastres: result.wallet.earnings_piastres },
    });
  }

  // paid campaign: manual payment, pending until an admin approves.
  const parsed = parseCommon(req);
  if (parsed.error) return fail(res, 400, 'validation_error', parsed.error);
  const paymentTxn = cleanString(pick(req.body, 'payment_txn', 'paymentTxn', 'txn_ref', 'txnRef'), 100);
  if (paymentTxn.length < 3) return fail(res, 400, 'validation_error', 'Enter the payment transaction number');
  let budget = null;
  const budgetPiastres = Number(pick(req.body, 'budget_piastres', 'budgetPiasters'));
  const budgetEgp = Number(pick(req.body, 'budget_egp', 'budgetEgp', 'budget'));
  if (Number.isInteger(budgetPiastres) && budgetPiastres > 0) budget = budgetPiastres;
  else if (Number.isFinite(budgetEgp) && budgetEgp > 0) budget = Math.round(budgetEgp * 100);
  if (!budget || budget < 100 || budget > 100000000) {
    return fail(res, 400, 'validation_error', 'budget_egp must be at least 1 EGP');
  }
  const liveId = parseId(pick(req.body, 'live_id', 'liveId'));
  let hostId = parseId(pick(req.body, 'host_id', 'hostId'));
  if (liveId) {
    const live = await L.getLive(db, liveId);
    if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
    hostId = live.host_id;
  }
  const dupe = await db.adCampaign.findFirst({
    where: {
      advertiser_id: req.user.id, payment_txn: paymentTxn,
      status: { in: ['pending', 'active', 'paused'] },
    },
    select: { id: true },
  });
  if (dupe) return fail(res, 409, 'duplicate_transaction', 'This transaction number was already submitted');
  const campaign = await db.adCampaign.create({
    data: {
      ...parsed.data,
      advertiser_id: req.user.id,
      type: 'paid',
      budget_piastres: budget,
      cpm_piastres: settings.ad_cpm_piastres,
      status: 'pending',
      live_id: liveId,
      host_id: hostId,
      payment_txn: paymentTxn,
    },
  });
  await M.notifyAdmins(db, {
    actorId: req.user.id, type: 'ad_campaign',
    body: `submitted an ad campaign (${budget / 100} EGP budget) — review the payment`,
  });
  const [json] = await serializeMany(db, [campaign]);
  return res.status(201).json({ campaign: json, ...json });
}));

router.get('/campaigns/mine', asyncHandler(async (req, res) => {
  const db = getDb();
  const rows = await db.adCampaign.findMany({
    where: { advertiser_id: req.user.id },
    orderBy: [{ created_at: 'desc' }],
    take: 100,
  });
  const items = await serializeMany(db, rows);
  return res.json({ items, campaigns: items, total: items.length });
}));

async function setCampaignStatus(req, res, status) {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid campaign id');
  const campaign = await db.adCampaign.findUnique({ where: { id } });
  if (!campaign) return fail(res, 404, 'not_found', 'Campaign not found');
  if (campaign.advertiser_id !== req.user.id && !isAdmin(req)) {
    return fail(res, 403, 'forbidden', 'You can only manage your own campaigns');
  }
  if (status === 'paused') {
    if (campaign.status === 'paused') {
      const [json] = await serializeMany(db, [campaign]);
      return res.json({ campaign: json, ...json });
    }
    if (campaign.status !== 'active') {
      return fail(res, 409, 'not_active', `A ${campaign.status} campaign cannot be paused`);
    }
  } else if (status === 'active') {
    if (campaign.status === 'active') {
      const [json] = await serializeMany(db, [campaign]);
      return res.json({ campaign: json, ...json });
    }
    if (campaign.status !== 'paused') {
      return fail(res, 409, 'not_paused', `A ${campaign.status} campaign cannot be resumed`);
    }
    if (campaign.type !== 'house' && campaign.spent_piastres >= campaign.budget_piastres) {
      return fail(res, 409, 'budget_exhausted', 'This campaign budget is exhausted');
    }
    if (campaign.ends_at && new Date(campaign.ends_at) <= new Date()) {
      return fail(res, 409, 'campaign_ended', 'This campaign has ended');
    }
  } else {
    return fail(res, 400, 'validation_error', 'status must be paused or active');
  }
  const updated = await db.adCampaign.update({ where: { id }, data: { status } });
  const [json] = await serializeMany(db, [updated]);
  return res.json({ campaign: json, ...json });
}
router.patch('/campaigns/:id', asyncHandler(async (req, res) => {
  const status = cleanString(pick(req.body, 'status', 'action'), 20).toLowerCase();
  const normalized = status === 'pause' ? 'paused' : status === 'resume' ? 'active' : status;
  return setCampaignStatus(req, res, normalized);
}));
router.post('/campaigns/:id/pause', asyncHandler((req, res) => setCampaignStatus(req, res, 'paused')));
router.post('/campaigns/:id/resume', asyncHandler((req, res) => setCampaignStatus(req, res, 'active')));

// ---------------------------------------------------------------- serving
router.get('/next', asyncHandler(async (req, res) => {
  const db = getDb();
  const placement = cleanString(req.query.placement, 20) || 'reels';
  if (!['reels', 'home'].includes(placement)) {
    return fail(res, 400, 'validation_error', 'placement must be reels or home');
  }
  const settings = await M.getSettings(db);
  if (settings.ad_frequency_per_day <= 0) return res.json({ ad: null, campaign: null });
  const now = new Date();
  const candidates = await db.adCampaign.findMany({
    where: {
      status: 'active',
      placement: { in: [placement, 'both'] },
      AND: [
        { OR: [{ starts_at: null }, { starts_at: { lte: now } }] },
        { OR: [{ ends_at: null }, { ends_at: { gt: now } }] },
      ],
    },
    orderBy: [{ created_at: 'desc' }],
    take: 100,
  });
  const eligible = candidates.filter((c) => (
    (c.type === 'house' || c.spent_piastres < c.budget_piastres)
    && (c.type === 'house' || c.advertiser_id !== req.user.id)
  ));
  if (!eligible.length) return res.json({ ad: null, campaign: null });

  // Boost campaigns only serve while their live stream is running.
  const boostLiveIds = eligible.filter((c) => c.type === 'boost_live' && c.live_id).map((c) => c.live_id);
  const liveNow = boostLiveIds.length
    ? new Set((await db.liveStream.findMany({
      where: { id: { in: boostLiveIds }, status: 'live' }, select: { id: true },
    })).map((r) => r.id))
    : new Set();

  // Frequency cap + rotation: campaigns already impressed today sink
  // below fresh ones, and drop out entirely at the daily cap.
  const day = M.utcDay(now);
  const todayEvents = await db.adEvent.findMany({
    where: {
      user_id: req.user.id, type: 'impression', day,
      campaign_id: { in: eligible.map((c) => c.id) },
    },
    select: { campaign_id: true },
  });
  const impressionsToday = new Map();
  for (const e of todayEvents) impressionsToday.set(e.campaign_id, (impressionsToday.get(e.campaign_id) || 0) + 1);

  // Interest targeting: untargeted ads always serve; targeted ads need
  // an overlap with the viewer's inferred interests (and personalized
  // ads must be on — getViewerAffinity returns optedOut otherwise).
  let userInterests = null;
  const needsTargeting = eligible.some((c) => Array.isArray(c.target_interests) && c.target_interests.length);
  if (needsTargeting) {
    try {
      const { getViewerAffinity } = require('../services/interests');
      const affinity = await getViewerAffinity(req.user.id);
      userInterests = affinity && !affinity.optedOut && affinity.categories
        ? new Set(affinity.categories.keys())
        : new Set();
    } catch (_) {
      userInterests = new Set();
    }
  }

  const typeRank = { boost_live: 0, paid: 1, house: 2 };
  const ranked = eligible
    .filter((c) => c.type !== 'boost_live' || (c.live_id && liveNow.has(c.live_id)))
    .filter((c) => (impressionsToday.get(c.id) || 0) < settings.ad_frequency_per_day)
    .filter((c) => {
      const targets = Array.isArray(c.target_interests) ? c.target_interests : [];
      if (!targets.length) return true;
      if (!userInterests) return false;
      return targets.some((t) => userInterests.has(String(t).toLowerCase()));
    })
    .sort((a, b) => (
      (impressionsToday.get(a.id) || 0) - (impressionsToday.get(b.id) || 0)
      || typeRank[a.type] - typeRank[b.type]
      || new Date(b.created_at) - new Date(a.created_at)
    ));
  if (!ranked.length) return res.json({ ad: null, campaign: null });
  const [json] = await serializeMany(db, [ranked[0]]);
  return res.json({ ad: json, campaign: json });
}));

// ---------------------------------------------------------------- impression / click
async function recordEvent(req, res, type) {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid campaign id');
  const placement = cleanString(pick(req.body, 'placement') || req.query.placement, 20) || null;
  if (placement && !['reels', 'home'].includes(placement)) {
    return fail(res, 400, 'validation_error', 'placement must be reels or home');
  }
  const contextCreatorId = parseId(pick(req.body, 'context_creator_id', 'contextCreatorId', 'creator_id', 'creatorId'));
  const campaign = await db.adCampaign.findUnique({ where: { id } });
  if (!campaign) return fail(res, 404, 'not_found', 'Campaign not found');
  if (contextCreatorId) {
    const creator = await db.user.findUnique({
      where: { id: contextCreatorId }, select: { id: true, deleted_at: true },
    });
    if (!creator || creator.deleted_at) return fail(res, 400, 'validation_error', 'contextCreatorId is invalid');
  }
  const day = M.utcDay();
  const existing = await db.adEvent.findUnique({
    where: {
      campaign_id_user_id_type_day: {
        campaign_id: id, user_id: req.user.id, type, day,
      },
    },
  });
  if (existing) {
    return res.json({
      ok: true, duplicate: true, charged: false,
      event: existing,
      charged_piastres: existing.charged_piastres,
      creator_earning_piastres: existing.creator_earning_piastres,
      platform_piastres: existing.charged_piastres - existing.creator_earning_piastres,
      cta_url: campaign.cta_url,
    });
  }

  if (type === 'click') {
    if (['pending', 'rejected'].includes(campaign.status)) {
      return fail(res, 409, 'campaign_not_active', 'This campaign is not active');
    }
    try {
      const event = await db.adEvent.create({
        data: {
          campaign_id: id, user_id: req.user.id, type,
          placement, context_creator_id: contextCreatorId, day,
        },
      });
      return res.status(201).json({
        ok: true, duplicate: false, event,
        charged_piastres: 0, creator_earning_piastres: 0, platform_piastres: 0,
        cta_url: campaign.cta_url, ctaUrl: campaign.cta_url,
      });
    } catch (e) {
      if (e && e.code === 'P2002') return res.json({ ok: true, duplicate: true, cta_url: campaign.cta_url });
      throw e;
    }
  }

  // impression
  const now = new Date();
  if (campaign.status !== 'active'
    || (campaign.starts_at && new Date(campaign.starts_at) > now)
    || (campaign.ends_at && new Date(campaign.ends_at) <= now)) {
    return fail(res, 409, 'campaign_not_active', 'This campaign is not active');
  }
  if (placement && campaign.placement !== 'both' && campaign.placement !== placement) {
    return fail(res, 400, 'validation_error', 'This campaign does not run in that placement');
  }
  if (campaign.type === 'boost_live' && campaign.live_id) {
    const live = await L.getLive(db, campaign.live_id);
    if (!live || live.status !== 'live') {
      return fail(res, 409, 'campaign_not_active', 'The boosted live stream has ended');
    }
  }
  if (campaign.type !== 'house' && campaign.advertiser_id === req.user.id) {
    // Own ads never charge their advertiser (and are excluded in /next).
    return res.json({ ok: true, duplicate: false, charged: false, reason: 'own_ad', charged_piastres: 0 });
  }
  const settings = await M.getSettings(db);
  const remaining = campaign.budget_piastres - campaign.spent_piastres;
  let charge = 0;
  if (campaign.type !== 'house') {
    if (remaining <= 0) {
      await db.adCampaign.updateMany({
        where: { id, status: 'active' }, data: { status: 'completed' },
      });
      return fail(res, 409, 'budget_exhausted', 'This campaign budget is exhausted');
    }
    charge = Math.min(remaining, Math.max(campaign.cpm_piastres > 0 ? 1 : 0, Math.round(campaign.cpm_piastres / 1000)));
  }
  // Creator revenue share: only a real third-party context creator
  // earns (not the advertiser, not the viewer watching their own post).
  const earnsShare = charge > 0 && contextCreatorId
    && contextCreatorId !== campaign.advertiser_id
    && contextCreatorId !== req.user.id;
  const creatorEarning = earnsShare
    ? Math.floor((charge * settings.ad_creator_share_pct) / 100)
    : 0;

  let result;
  try {
    result = await db.$transaction(async (tx) => {
      const event = await tx.adEvent.create({
        data: {
          campaign_id: id, user_id: req.user.id, type,
          placement, context_creator_id: contextCreatorId,
          charged_piastres: charge, creator_earning_piastres: creatorEarning, day,
        },
      });
      let updatedCampaign = campaign;
      if (charge > 0) {
        const claimed = await tx.adCampaign.updateMany({
          where: {
            id, status: 'active',
            spent_piastres: { lte: campaign.budget_piastres - charge },
          },
          data: { spent_piastres: { increment: charge } },
        });
        if (claimed.count === 0) {
          throw new M.MonetizationError(409, 'BUDGET_EXHAUSTED', 'This campaign budget is exhausted');
        }
        updatedCampaign = await tx.adCampaign.findUnique({ where: { id } });
        if (updatedCampaign.spent_piastres >= updatedCampaign.budget_piastres) {
          updatedCampaign = await tx.adCampaign.update({
            where: { id }, data: { status: 'completed' },
          });
        }
      }
      if (creatorEarning > 0) {
        await M.applyLedger(tx, {
          userId: contextCreatorId, kind: 'ad_revenue',
          earningsDelta: creatorEarning,
          refType: 'ad_campaign', refId: id,
          idempotencyKey: `ad-event:${event.id}:creator`,
          meta: {
            campaign_id: id, placement, charged_piastres: charge,
            platform_piastres: charge - creatorEarning,
          },
        });
      }
      return { event, campaign: updatedCampaign };
    });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const dup = await db.adEvent.findUnique({
        where: {
          campaign_id_user_id_type_day: {
            campaign_id: id, user_id: req.user.id, type, day,
          },
        },
      });
      return res.json({
        ok: true, duplicate: true, charged: false, event: dup,
        charged_piastres: dup ? dup.charged_piastres : 0,
        creator_earning_piastres: dup ? dup.creator_earning_piastres : 0,
      });
    }
    if (e instanceof M.MonetizationError) return fail(res, e.status, e.code.toLowerCase(), e.message);
    throw e;
  }
  const [campaignJsonOut] = await serializeMany(db, [result.campaign]);
  return res.status(201).json({
    ok: true, duplicate: false, charged: charge > 0,
    event: result.event,
    charged_piastres: charge,
    creator_earning_piastres: creatorEarning,
    platform_piastres: charge - creatorEarning,
    campaign: campaignJsonOut,
  });
}
router.post('/:id/impression', eventLimiter, asyncHandler((req, res) => recordEvent(req, res, 'impression')));
router.post('/:id/click', eventLimiter, asyncHandler((req, res) => recordEvent(req, res, 'click')));
router.post('/campaigns/:id/impression', eventLimiter, asyncHandler((req, res) => recordEvent(req, res, 'impression')));
router.post('/campaigns/:id/click', eventLimiter, asyncHandler((req, res) => recordEvent(req, res, 'click')));

// ---------------------------------------------------------------- stats
router.get('/campaigns/:id/stats', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid campaign id');
  const campaign = await db.adCampaign.findUnique({ where: { id } });
  if (!campaign) return fail(res, 404, 'not_found', 'Campaign not found');
  if (campaign.advertiser_id !== req.user.id && !isAdmin(req)) {
    return fail(res, 403, 'forbidden', 'You can only see stats for your own campaigns');
  }
  const since14 = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const [impressions, clicks, sums, byPlacement, recent] = await Promise.all([
    db.adEvent.count({ where: { campaign_id: id, type: 'impression' } }),
    db.adEvent.count({ where: { campaign_id: id, type: 'click' } }),
    db.adEvent.aggregate({
      where: { campaign_id: id, type: 'impression' },
      _sum: { charged_piastres: true, creator_earning_piastres: true },
    }),
    db.adEvent.groupBy({
      by: ['placement', 'type'],
      where: { campaign_id: id },
      _count: { _all: true },
    }),
    db.adEvent.findMany({
      where: { campaign_id: id, created_at: { gte: since14 } },
      select: { type: true, day: true, charged_piastres: true },
    }),
  ]);
  const charged = sums._sum.charged_piastres || 0;
  const creatorEarnings = sums._sum.creator_earning_piastres || 0;
  const chart = [];
  const byDay = new Map();
  for (let i = 13; i >= 0; i -= 1) {
    const day = M.utcDay(new Date(Date.now() - i * 24 * 60 * 60 * 1000));
    const row = { day, impressions: 0, clicks: 0, charged_piastres: 0 };
    chart.push(row);
    byDay.set(day, row);
  }
  for (const e of recent) {
    const row = byDay.get(e.day);
    if (!row) continue;
    if (e.type === 'impression') { row.impressions += 1; row.charged_piastres += e.charged_piastres || 0; }
    else row.clicks += 1;
  }
  const [json] = await serializeMany(db, [campaign]);
  const stats = {
    campaign_id: id,
    impressions,
    clicks,
    ctr: impressions ? Number((clicks / impressions).toFixed(4)) : 0,
    ctr_percent: impressions ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
    spent_egp: campaign.spent_piastres / 100,
    budget_egp: campaign.budget_piastres / 100,
    remaining_egp: Math.max(0, campaign.budget_piastres - campaign.spent_piastres) / 100,
    status: campaign.status,
    charged_piastres: charged,
    creator_earnings_piastres: creatorEarnings,
    platform_piastres: charged - creatorEarnings,
    budget_piastres: campaign.budget_piastres,
    spent_piastres: campaign.spent_piastres,
    remaining_piastres: Math.max(0, campaign.budget_piastres - campaign.spent_piastres),
    by_placement: byPlacement.map((r) => ({
      placement: r.placement, type: r.type, count: r._count._all,
    })),
    chart_14d: chart,
  };
  return res.json({ stats, ...stats, campaign: json });
}));

// ---------------------------------------------------------------- admin
router.get('/admin/campaigns', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const status = cleanString(req.query.status, 20);
  const type = cleanString(req.query.type, 20);
  const where = {
    ...(['pending', 'active', 'paused', 'rejected', 'completed'].includes(status) ? { status } : {}),
    ...(['house', 'paid', 'boost_live'].includes(type) ? { type } : {}),
  };
  const rows = await db.adCampaign.findMany({
    where, orderBy: [{ created_at: 'desc' }], take: 100,
  });
  const items = await serializeMany(db, rows);
  const pending = await db.adCampaign.count({ where: { status: 'pending' } });
  return res.json({ items, campaigns: items, total: items.length, pending_count: pending });
}));

async function reviewCampaign(req, res, decision) {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid campaign id');
  const campaign = await db.adCampaign.findUnique({ where: { id } });
  if (!campaign) return fail(res, 404, 'not_found', 'Campaign not found');
  const target = decision === 'approve' ? 'active' : 'rejected';
  if (campaign.status === target) {
    const [json] = await serializeMany(db, [campaign]);
    return res.json({ campaign: json, ...json });
  }
  if (campaign.status !== 'pending') {
    return fail(res, 409, 'already_reviewed', `This campaign is ${campaign.status} and cannot be ${decision}d`);
  }
  const updated = await db.adCampaign.update({
    where: { id },
    data: {
      status: target,
      reviewed_by: req.user.id,
      reviewed_at: new Date(),
      ...(decision === 'approve' && !campaign.starts_at ? { starts_at: new Date() } : {}),
    },
  });
  await M.notifyUser({
    recipientId: campaign.advertiser_id, actorId: req.user.id,
    type: decision === 'approve' ? 'ad_campaign_approved' : 'ad_campaign_rejected',
    entityType: 'user', entityId: campaign.advertiser_id,
    body: decision === 'approve'
      ? `approved your ad campaign "${campaign.title}" — it is now running`
      : `reviewed your ad campaign "${campaign.title}" — it was not approved`,
  });
  const [json] = await serializeMany(db, [updated]);
  return res.json({ campaign: json, ...json });
}
router.post('/admin/campaigns/:id/approve', adminOnly, asyncHandler((req, res) => reviewCampaign(req, res, 'approve')));
router.post('/admin/campaigns/:id/reject', adminOnly, asyncHandler((req, res) => reviewCampaign(req, res, 'reject')));

router.post('/admin/house', adminOnly, campaignLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const parsed = parseCommon(req);
  if (parsed.error) return fail(res, 400, 'validation_error', parsed.error);
  const liveId = parseId(pick(req.body, 'live_id', 'liveId'));
  let hostId = parseId(pick(req.body, 'host_id', 'hostId'));
  let ctaUrl = parsed.data.cta_url;
  let mediaUrl = parsed.data.media_url;
  if (liveId) {
    const live = await L.getLive(db, liveId);
    if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
    hostId = live.host_id;
    ctaUrl = ctaUrl || `/live/${live.id}`;
    mediaUrl = mediaUrl || live.cover_url;
  }
  const campaign = await db.adCampaign.create({
    data: {
      ...parsed.data,
      cta_url: ctaUrl,
      media_url: mediaUrl,
      advertiser_id: req.user.id,
      type: 'house',
      budget_piastres: 0,
      spent_piastres: 0,
      cpm_piastres: 0,
      status: 'active',
      starts_at: parsed.data.starts_at || new Date(),
      live_id: liveId,
      host_id: hostId,
      payment_txn: null,
      reviewed_by: req.user.id,
      reviewed_at: new Date(),
    },
  });
  const [json] = await serializeMany(db, [campaign]);
  return res.status(201).json({ campaign: json, ...json });
}));

module.exports = router;
