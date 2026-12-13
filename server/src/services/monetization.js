// Creator monetization service — coins/gifts, view rewards, paid
// subscriptions, manual payouts (13 Dec 2026).
//
// Money units: coins are Int; EGP amounts are piasters Int (100 = 1 EGP).
// There is NO payment gateway: coin topups and subscriptions are manual
// payments (Vodafone Cash / InstaPay to the owner, using the same admin
// payment instructions as verification) that an admin approves/rejects.
// Nothing here ever credits coins or earnings without an admin approval,
// a gift debit, or a qualified view — and every balance change goes
// through applyLedger() inside a transaction with an anti-negative
// conditional update, so balances can never go below zero or double-spend.
'use strict';

const prisma = require('../db/prisma');
const { createNotification } = require('./notifications');

class MonetizationError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------- settings
// All admin-configurable via AppSetting keys monetization_*.
const SETTING_DEFS = {
  enabled: { key: 'monetization_enabled', type: 'bool', def: true },
  platform_cut_percent: { key: 'monetization_platform_cut_percent', type: 'int', def: 30, min: 0, max: 90 },
  coin_value_piastres: { key: 'monetization_coin_value_piastres', type: 'int', def: 50, min: 1, max: 100000 },
  view_rate_piastres_per_1000: { key: 'monetization_view_rate_piastres_per_1000', type: 'int', def: 2000, min: 0, max: 10000000 },
  monthly_view_pool_cap_piastres: { key: 'monetization_monthly_view_pool_cap_piastres', type: 'int', def: 500000, min: 0, max: 1000000000 },
  eligibility_followers: { key: 'monetization_eligibility_followers', type: 'int', def: 100, min: 0, max: 100000000 },
  eligibility_total_views: { key: 'monetization_eligibility_total_views', type: 'int', def: 1000, min: 0, max: 1000000000 },
  min_payout_piastres: { key: 'monetization_min_payout_piastres', type: 'int', def: 10000, min: 100, max: 100000000 },
  min_watch_seconds: { key: 'monetization_min_watch_seconds', type: 'int', def: 5, min: 0, max: 3600 },
  daily_qualified_cap: { key: 'monetization_daily_qualified_cap', type: 'int', def: 10000, min: 0, max: 100000000 },
  // Ads + LIVE (13 Dec 2026). CPM default 5000 piasters = 50 EGP / 1000
  // impressions; the context creator keeps ad_creator_share_pct of each
  // charged impression, the platform keeps the rest.
  ad_cpm_piastres: { key: 'monetization_ad_cpm_piastres', type: 'int', def: 5000, min: 0, max: 100000000 },
  ad_creator_share_pct: { key: 'monetization_ad_creator_share_pct', type: 'int', def: 55, min: 0, max: 100 },
  ad_frequency_per_day: { key: 'monetization_ad_frequency_per_day', type: 'int', def: 3, min: 0, max: 1000 },
  live_max_viewers: { key: 'monetization_live_max_viewers', type: 'int', def: 50, min: 1, max: 100000 },
};

// camelCase aliases accepted on admin settings writes and mirrored on
// reads, so the LIVE/Ads frontend can use either naming.
const SETTING_ALIASES = {
  adCpmPiasters: 'ad_cpm_piastres',
  adCpmPiastres: 'ad_cpm_piastres',
  adCreatorSharePct: 'ad_creator_share_pct',
  adFrequencyPerDay: 'ad_frequency_per_day',
  liveMaxViewers: 'live_max_viewers',
};

function parseSetting(def, raw) {
  if (raw === undefined || raw === null) return def.def;
  if (def.type === 'bool') return raw !== '0' && raw !== 'false';
  const n = parseInt(raw, 10);
  if (!Number.isInteger(n)) return def.def;
  return Math.min(def.max, Math.max(def.min, n));
}

async function getSettings(db = prisma) {
  const keys = Object.values(SETTING_DEFS).map((d) => d.key);
  const rows = await db.appSetting.findMany({ where: { key: { in: keys } } });
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const out = {};
  for (const [field, def] of Object.entries(SETTING_DEFS)) out[field] = parseSetting(def, map[def.key]);
  for (const [alias, field] of Object.entries(SETTING_ALIASES)) out[alias] = out[field];
  return out;
}

/** Public subset shown to regular users (pool cap / daily cap stay admin-only). */
function publicSettings(settings) {
  const { monthly_view_pool_cap_piastres, daily_qualified_cap, ...rest } = settings;
  return {
    ...rest,
    coin_value_egp: settings.coin_value_piastres / 100,
    view_rate_egp_per_1000: settings.view_rate_piastres_per_1000 / 100,
    min_payout_egp: settings.min_payout_piastres / 100,
  };
}

async function updateSettings(db, patch, adminId) {
  // Normalize camelCase aliases (adCpmPiasters, liveMaxViewers, ...) to
  // the canonical snake_case fields before validating.
  const normalized = { ...(patch || {}) };
  for (const [alias, field] of Object.entries(SETTING_ALIASES)) {
    if (alias in normalized && !(field in normalized)) normalized[field] = normalized[alias];
    delete normalized[alias];
  }
  patch = normalized;
  const entries = [];
  for (const [field, def] of Object.entries(SETTING_DEFS)) {
    if (!(field in (patch || {}))) continue;
    const v = patch[field];
    if (def.type === 'bool') {
      if (typeof v !== 'boolean') throw new MonetizationError(400, 'VALIDATION_ERROR', `${field} must be true or false`);
      entries.push([def.key, v ? '1' : '0']);
    } else {
      const n = Number(v);
      if (!Number.isInteger(n) || n < def.min || n > def.max) {
        throw new MonetizationError(400, 'VALIDATION_ERROR', `${field} must be an integer between ${def.min} and ${def.max}`);
      }
      entries.push([def.key, String(n)]);
    }
  }
  if (!entries.length) throw new MonetizationError(400, 'VALIDATION_ERROR', 'No monetization settings provided');
  for (const [key, value] of entries) {
    await db.appSetting.upsert({
      where: { key },
      create: { key, value, updated_by: adminId || null },
      update: { value, updated_by: adminId || null },
    });
  }
  return getSettings(db);
}

const DEFAULT_PAYMENT_INSTRUCTIONS =
  'To complete payment, contact the site admin, then submit your request here with the transaction number.';

/** Reuse the verification payment instructions (never hardcode a number). */
async function getPaymentInstructions(db = prisma) {
  const row = await db.appSetting.findUnique({ where: { key: 'verification_instructions' } });
  return (row && row.value) || DEFAULT_PAYMENT_INSTRUCTIONS;
}

// ---------------------------------------------------------------- defaults
const DEFAULT_PACKAGES = [
  { name: 'Starter', coins: 100, price_piastres: 5000, sort: 1 },
  { name: 'Popular', coins: 550, price_piastres: 25000, sort: 2 },
  { name: 'Pro', coins: 1200, price_piastres: 50000, sort: 3 },
  { name: 'Whale', coins: 3000, price_piastres: 100000, sort: 4 },
];
const DEFAULT_GIFTS = [
  { name: 'Rose', emoji: '🌹', coins: 10, sort: 1 },
  { name: 'Heart', emoji: '❤️', coins: 50, sort: 2 },
  { name: 'Star', emoji: '⭐', coins: 100, sort: 3 },
  { name: 'Crown', emoji: '👑', coins: 500, sort: 4 },
  { name: 'Galaxy', emoji: '🌌', coins: 1000, sort: 5 },
];

/** Lazily seed the default packages/gifts when the tables are empty. */
async function ensureDefaults(db = prisma) {
  const [pkgCount, giftCount] = await Promise.all([db.coinPackage.count(), db.giftCatalog.count()]);
  if (pkgCount === 0) await db.coinPackage.createMany({ data: DEFAULT_PACKAGES });
  if (giftCount === 0) await db.giftCatalog.createMany({ data: DEFAULT_GIFTS });
}

// ---------------------------------------------------------------- wallet / ledger
async function ensureWallet(db, userId) {
  return db.wallet.upsert({
    where: { user_id: userId },
    create: { user_id: userId },
    update: {},
  });
}

/**
 * Apply one balance change + ledger entry. MUST be called with a
 * transaction client. The conditional updateMany (balance >= amount for
 * every debit) is the anti-negative / anti-double-spend guard: two
 * concurrent debits cannot both pass against the same coins.
 * Throws MonetizationError(402, 'INSUFFICIENT_BALANCE') when a debit
 * exceeds the balance. Idempotent when idempotencyKey already exists.
 */
async function applyLedger(tx, {
  userId, kind, coinsDelta = 0, earningsDelta = 0, heldDelta = 0,
  refType = null, refId = null, idempotencyKey = null, meta = null,
}) {
  if (idempotencyKey) {
    const existing = await tx.ledgerEntry.findUnique({ where: { idempotency_key: idempotencyKey } });
    if (existing) {
      const wallet = await ensureWallet(tx, userId);
      return { entry: existing, wallet, duplicate: true };
    }
  }
  await ensureWallet(tx, userId);
  const where = { user_id: userId };
  if (coinsDelta < 0) where.coins = { gte: -coinsDelta };
  if (earningsDelta < 0) where.earnings_piastres = { gte: -earningsDelta };
  if (heldDelta < 0) where.held_piastres = { gte: -heldDelta };
  const updated = await tx.wallet.updateMany({
    where,
    data: {
      coins: { increment: coinsDelta },
      earnings_piastres: { increment: earningsDelta },
      held_piastres: { increment: heldDelta },
    },
  });
  if (updated.count === 0) {
    throw new MonetizationError(402, 'INSUFFICIENT_BALANCE', 'Insufficient balance for this operation');
  }
  const wallet = await tx.wallet.findUnique({ where: { user_id: userId } });
  const entry = await tx.ledgerEntry.create({
    data: {
      user_id: userId,
      kind,
      coins_delta: coinsDelta,
      earnings_delta_piastres: earningsDelta,
      held_delta_piastres: heldDelta,
      coins_after: wallet.coins,
      earnings_after: wallet.earnings_piastres,
      held_after: wallet.held_piastres,
      ref_type: refType,
      ref_id: refId,
      idempotency_key: idempotencyKey,
      meta: meta ? JSON.stringify(meta) : null,
    },
  });
  return { entry, wallet, duplicate: false };
}

/** Split a gross piastres amount into creator earnings + platform cut. */
function splitEarnings(grossPiastres, cutPercent) {
  const platform_cut_piastres = Math.floor((grossPiastres * cutPercent) / 100);
  return {
    gross_piastres: grossPiastres,
    platform_cut_piastres,
    creator_earnings_piastres: grossPiastres - platform_cut_piastres,
  };
}

// ---------------------------------------------------------------- audit / notify
async function audit(db, userId, action, details, ip) {
  try {
    await db.auditLog.create({
      data: { user_id: userId || null, action, details: JSON.stringify(details || {}), ip: ip || null },
    });
  } catch (e) {
    console.error('[monetization] audit log failed:', e.message);
  }
}

async function notifyUser({ recipientId, actorId = null, type, body, entityType = 'user', entityId = null, allowSelf = false }) {
  try {
    await createNotification({ recipientId, actorId, type, entityType, entityId, body, allowSelf });
  } catch (e) {
    console.error('[monetization] notify failed:', e.message);
  }
}

async function notifyAdmins(db, { actorId, type, body }) {
  const admins = await db.user.findMany({
    where: { role: { in: ['admin', 'super_admin'] }, deleted_at: null },
    select: { id: true },
  });
  for (const a of admins) {
    // allowSelf: the sole owner testing his own topup must still hear about it.
    await notifyUser({ recipientId: a.id, actorId, type, body, entityId: actorId, allowSelf: true });
  }
  return admins.length;
}

// ---------------------------------------------------------------- eligibility / subscriptions
async function eligibility(db, userId, settings) {
  const s = settings || (await getSettings(db));
  const [followers, viewsAgg] = await Promise.all([
    db.follow.count({ where: { following_id: userId } }),
    db.post.aggregate({ where: { user_id: userId, is_draft: false }, _sum: { view_count: true } }),
  ]);
  const total_views = viewsAgg._sum.view_count || 0;
  return {
    eligible: followers >= s.eligibility_followers && total_views >= s.eligibility_total_views,
    followers,
    total_views,
    required_followers: s.eligibility_followers,
    required_total_views: s.eligibility_total_views,
  };
}

/** Flip lapsed subscriptions to expired (active or cancelled past expiry). */
async function sweepExpiredSubscriptions(db = prisma) {
  const now = new Date();
  const r = await db.creatorSubscription.updateMany({
    where: { status: { in: ['active', 'cancelled'] }, expires_at: { lte: now } },
    data: { status: 'expired' },
  });
  return r.count;
}

/**
 * Does `subscriberId` currently have subscriber access to `creatorId`?
 * A cancelled subscription keeps access until expires_at.
 */
async function isSubscribed(db, subscriberId, creatorId) {
  if (!subscriberId || !creatorId || subscriberId === creatorId) return false;
  const row = await db.creatorSubscription.findFirst({
    where: {
      subscriber_id: subscriberId,
      creator_id: creatorId,
      status: { in: ['active', 'cancelled'] },
      expires_at: { gt: new Date() },
    },
    select: { id: true },
  });
  return !!row;
}

async function activeSubscription(db, subscriberId, creatorId) {
  if (!subscriberId || !creatorId) return null;
  return db.creatorSubscription.findFirst({
    where: {
      subscriber_id: subscriberId,
      creator_id: creatorId,
      status: { in: ['active', 'cancelled'] },
      expires_at: { gt: new Date() },
    },
    orderBy: [{ expires_at: 'desc' }],
  });
}

async function topSupporters(db, creatorId, limit = 10) {
  const rows = await db.giftSend.groupBy({
    by: ['sender_id'],
    where: { creator_id: creatorId },
    _sum: { coins: true, creator_earnings_piastres: true },
    _count: { _all: true },
    orderBy: { _sum: { coins: 'desc' } },
    take: limit,
  });
  if (!rows.length) return [];
  const users = await db.user.findMany({
    where: { id: { in: rows.map((r) => r.sender_id) } },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return rows.map((r) => ({
    user: byId.get(r.sender_id) || { id: r.sender_id },
    coins: r._sum.coins || 0,
    gifts: r._count._all,
    creator_earnings_piastres: r._sum.creator_earnings_piastres || 0,
  }));
}

// ---------------------------------------------------------------- qualified views
function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}
function monthStartUtc(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/** Micro-piasters accrued by this month's qualified views (pool usage). */
async function monthlyPoolUsedMicro(db, now = new Date()) {
  const agg = await db.qualifiedView.aggregate({
    where: { created_at: { gte: monthStartUtc(now) } },
    _sum: { reward_micro_piastres: true },
  });
  return agg._sum.reward_micro_piastres || 0;
}

/**
 * Record a potentially-qualified view and accrue the creator's reward.
 * Returns { qualified, reason?, ... } — never throws for ordinary
 * non-qualifying views (self view, short watch, duplicate, caps).
 * Reward math: view_rate piasters per 1000 views accrues as
 * micro-piasters (rate * 1000 micro per view) into
 * CreatorProgram.pending_micro_piastres; whole piasters transfer to the
 * wallet via the ledger. The monthly pool cap bounds total accrual.
 */
async function recordQualifiedView(db, { viewerId, postId, watchSeconds }) {
  const settings = await getSettings(db);
  if (!settings.enabled) return { qualified: false, reason: 'program_disabled' };
  const post = await db.post.findUnique({
    where: { id: postId },
    select: { id: true, user_id: true, is_draft: true, moderation_hidden: true, visibility: true, group_id: true },
  });
  if (!post || post.is_draft || post.moderation_hidden) return { qualified: false, reason: 'post_not_found' };
  const creatorId = post.user_id;
  if (viewerId === creatorId) return { qualified: false, reason: 'self_view' };
  const watch = Number(watchSeconds) || 0;
  if (watch < settings.min_watch_seconds) {
    return { qualified: false, reason: 'insufficient_watch', min_watch_seconds: settings.min_watch_seconds };
  }
  // The viewer must actually be allowed to see the post (subscriber-only,
  // followers-only, private account, group privacy, blocks).
  const { canViewPost } = require('./_shims');
  if (!(await canViewPost(db, post, viewerId))) return { qualified: false, reason: 'not_visible' };

  const program = await db.creatorProgram.findUnique({ where: { user_id: creatorId } });
  if (!program || program.status !== 'active') return { qualified: false, reason: 'creator_not_enrolled' };

  const day = utcDay();
  const existing = await db.qualifiedView.findUnique({
    where: { viewer_id_post_id_day: { viewer_id: viewerId, post_id: postId, day } },
    select: { id: true },
  });
  if (existing) return { qualified: false, reason: 'already_counted_today' };

  const todayCount = await db.qualifiedView.count({ where: { creator_id: creatorId, day } });
  // A daily cap of 0 pauses view rewards entirely.
  if (todayCount >= settings.daily_qualified_cap) {
    return { qualified: false, reason: 'daily_cap_reached' };
  }

  // Pool cap: bound this month's total accrual (micro-piasters).
  const accrualMicro = settings.view_rate_piastres_per_1000 * 1000;
  const poolCapMicro = settings.monthly_view_pool_cap_piastres * 1000000;
  let rewardMicro = accrualMicro;
  let poolExhausted = false;
  {
    // A pool cap of 0 means no view-reward budget this month.
    const usedMicro = await monthlyPoolUsedMicro(db);
    const remaining = poolCapMicro - usedMicro;
    if (remaining <= 0) { rewardMicro = 0; poolExhausted = true; }
    else if (remaining < rewardMicro) rewardMicro = remaining;
  }

  let transferred = 0;
  try {
    await db.$transaction(async (tx) => {
      await tx.qualifiedView.create({
        data: {
          viewer_id: viewerId,
          creator_id: creatorId,
          post_id: postId,
          day,
          watch_seconds: watch,
          reward_micro_piastres: rewardMicro,
        },
      });
      await tx.creatorProgram.update({
        where: { id: program.id },
        data: {
          qualified_views: { increment: 1 },
          pending_micro_piastres: { increment: rewardMicro },
        },
      });
      const fresh = await tx.creatorProgram.findUnique({ where: { id: program.id } });
      const whole = Math.floor(fresh.pending_micro_piastres / 1000000);
      if (whole > 0) {
        // Conditional decrement guards against a concurrent transfer
        // spending the same micro-piasters twice.
        const claimed = await tx.creatorProgram.updateMany({
          where: { id: program.id, pending_micro_piastres: { gte: whole * 1000000 } },
          data: {
            pending_micro_piastres: { decrement: whole * 1000000 },
            total_earned_piastres: { increment: whole },
          },
        });
        if (claimed.count === 1) {
          transferred = whole;
          await applyLedger(tx, {
            userId: creatorId,
            kind: 'view_reward',
            earningsDelta: whole,
            refType: 'post',
            refId: postId,
            meta: { qualified_views_total: fresh.qualified_views },
          });
        }
      }
    });
  } catch (e) {
    if (e && e.code === 'P2002') return { qualified: false, reason: 'already_counted_today' };
    throw e;
  }
  return {
    qualified: true,
    creator_id: creatorId,
    reward_micro_piastres: rewardMicro,
    transferred_piastres: transferred,
    pool_exhausted: poolExhausted,
  };
}

module.exports = {
  MonetizationError,
  SETTING_DEFS,
  SETTING_ALIASES,
  DEFAULT_PACKAGES,
  DEFAULT_GIFTS,
  getSettings,
  publicSettings,
  updateSettings,
  getPaymentInstructions,
  ensureDefaults,
  ensureWallet,
  applyLedger,
  splitEarnings,
  audit,
  notifyUser,
  notifyAdmins,
  eligibility,
  sweepExpiredSubscriptions,
  isSubscribed,
  activeSubscription,
  topSupporters,
  recordQualifiedView,
  monthlyPoolUsedMicro,
  utcDay,
  monthStartUtc,
};
