// Creator monetization — coins/gifts, view rewards, paid subscriptions,
// manual payouts. Mounted at /api/monetization (auto-loaded by app.js).
//
//   GET  /monetization                        wallet, packages, gifts, program,
//                                             tiers/subs/topups/payouts, stats
//   POST /monetization/topups                 {package_id, txn_ref} (manual pay)
//   POST /monetization/gifts/send             {gift_id, creator_id, post_id?, idempotency_key}
//   GET  /monetization/creators/:id           tiers, is_subscribed, top supporters
//   POST /monetization/program/enroll
//   POST /monetization/views                  {post_id, watch_seconds}
//   POST /monetization/tiers                  {name, price_egp, perks}
//   PUT/DELETE /monetization/tiers/:id
//   POST /monetization/subscribe              {tier_id, txn_ref} (manual pay)
//   POST /monetization/subscriptions/:id/cancel
//   GET  /monetization/subscribers
//   POST /monetization/payouts                {amount_egp, method, account_number, account_name}
//   Admin: GET /monetization/admin, PUT /admin/settings,
//          CRUD /admin/packages + /admin/gifts,
//          POST /admin/topups/:id/approve|reject,
//          POST /admin/subscriptions/:id/approve|reject,
//          POST /admin/payouts/:id/approve|paid|reject,
//          GET  /admin/payouts/:id/reveal (super_admin only, audited)
//
// No payment gateway and no fake payments: topups/subscriptions stay
// pending until an admin verifies the manual payment and approves.
'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const {
  getDb, fail, asyncHandler, parseId, requireAuth, requireRole, isBlocked,
} = require('../services/_shims');
const M = require('../services/monetization');

const router = express.Router();
router.use(requireAuth);
const adminOnly = requireRole('admin', 'super_admin');
const superAdminOnly = requireRole('super_admin');

function limiter(name, max, windowMs = 60 * 60 * 1000) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    keyGenerator: (req) => `monetization:${name}:${req.user ? req.user.id : req.ip}`,
    handler: (req, res) => fail(res, 429, 'rate_limited', 'Too many requests. Please try again later.'),
  });
}
const moneyLimiter = limiter('money', 30);
const giftLimiter = limiter('gift', 120);
const viewLimiter = limiter('view', 600, 10 * 60 * 1000);

// ---------------------------------------------------------------- serializers
const egp = (piastres) => (piastres || 0) / 100;

function walletJson(w) {
  if (!w) return { coins: 0, earnings_piastres: 0, earnings_egp: 0, held_piastres: 0, held_egp: 0 };
  return {
    coins: w.coins,
    earnings_piastres: w.earnings_piastres,
    earnings_egp: egp(w.earnings_piastres),
    held_piastres: w.held_piastres,
    held_egp: egp(w.held_piastres),
  };
}
function packageJson(p) {
  return { id: p.id, name: p.name, coins: p.coins, price_piastres: p.price_piastres, price_egp: egp(p.price_piastres), active: p.active, sort: p.sort };
}
function giftJson(g) {
  return { id: g.id, name: g.name, emoji: g.emoji, coins: g.coins, active: g.active, sort: g.sort };
}
function topupJson(t, user) {
  return {
    id: t.id, user_id: t.user_id, package_id: t.package_id, coins: t.coins,
    price_piastres: t.price_piastres, price_egp: egp(t.price_piastres),
    txn_ref: t.txn_ref, status: t.status,
    reviewed_by: t.reviewed_by, reviewed_at: t.reviewed_at,
    created_at: t.created_at, updated_at: t.updated_at,
    ...(user ? { user } : {}),
  };
}
function giftSendJson(g, extra = {}) {
  return {
    id: g.id, sender_id: g.sender_id, creator_id: g.creator_id,
    gift_id: g.gift_id, gift_name: g.gift_name, gift_emoji: g.gift_emoji,
    post_id: g.post_id, live_id: g.live_id ?? null, liveId: g.live_id ?? null, coins: g.coins,
    creator_earnings_piastres: g.creator_earnings_piastres,
    creator_earnings_egp: egp(g.creator_earnings_piastres),
    platform_cut_piastres: g.platform_cut_piastres,
    created_at: g.created_at,
    ...extra,
  };
}
function programJson(p) {
  if (!p) return null;
  return {
    id: p.id, user_id: p.user_id, status: p.status,
    qualified_views: p.qualified_views,
    total_earned_piastres: p.total_earned_piastres,
    total_earned_egp: egp(p.total_earned_piastres),
    pending_micro_piastres: p.pending_micro_piastres,
    enrolled_at: p.enrolled_at,
  };
}
function tierJson(t) {
  return {
    id: t.id, creator_id: t.creator_id, name: t.name,
    price_piastres: t.price_piastres, price_egp: egp(t.price_piastres),
    perks: t.perks, active: t.active, created_at: t.created_at, updated_at: t.updated_at,
  };
}
function subscriptionJson(s, extra = {}) {
  return {
    id: s.id, subscriber_id: s.subscriber_id, creator_id: s.creator_id,
    tier_id: s.tier_id, tier_name: s.tier_name,
    price_piastres: s.price_piastres, price_egp: egp(s.price_piastres),
    creator_earnings_piastres: s.creator_earnings_piastres,
    platform_cut_piastres: s.platform_cut_piastres,
    txn_ref: s.txn_ref, status: s.status,
    starts_at: s.starts_at, expires_at: s.expires_at,
    reviewed_by: s.reviewed_by, reviewed_at: s.reviewed_at,
    created_at: s.created_at, updated_at: s.updated_at,
    ...extra,
  };
}
function maskAccount(accountNumber) {
  const s = String(accountNumber || '');
  return s.length <= 4 ? '••••' : `••••${s.slice(-4)}`;
}
function payoutJson(p, { masked = false, user = null } = {}) {
  return {
    id: p.id, user_id: p.user_id,
    amount_piastres: p.amount_piastres, amount_egp: egp(p.amount_piastres),
    method: p.method,
    account_number: masked ? maskAccount(p.account_number) : p.account_number,
    account_number_masked: maskAccount(p.account_number),
    account_name: p.account_name,
    status: p.status, note: p.note,
    reviewed_by: p.reviewed_by, reviewed_at: p.reviewed_at,
    created_at: p.created_at, updated_at: p.updated_at,
    ...(user ? { user } : {}),
  };
}
function ledgerJson(e) {
  let meta = null;
  try { meta = e.meta ? JSON.parse(e.meta) : null; } catch (_) { meta = null; }
  return {
    id: e.id, kind: e.kind,
    coins_delta: e.coins_delta,
    earnings_delta_piastres: e.earnings_delta_piastres,
    held_delta_piastres: e.held_delta_piastres,
    coins_after: e.coins_after, earnings_after: e.earnings_after, held_after: e.held_after,
    ref_type: e.ref_type, ref_id: e.ref_id, meta, created_at: e.created_at,
  };
}

async function userSummaries(db, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const users = await db.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
  });
  return new Map(users.map((u) => [u.id, u]));
}

function cleanString(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/** EGP amount from the client -> piasters, or null when invalid. */
function egpToPiastres(v, { min = 1, max = 100000000 } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const p = Math.round(n * 100);
  return p >= min && p <= max ? p : null;
}

function handleMoneyError(res, e) {
  if (e instanceof M.MonetizationError) return fail(res, e.status, e.code, e.message);
  throw e;
}

// ---------------------------------------------------------------- GET /monetization
router.get('/', asyncHandler(async (req, res) => {
  const db = getDb();
  const me = req.user.id;
  await M.ensureDefaults(db);
  await M.sweepExpiredSubscriptions(db).catch(() => {});
  const settings = await M.getSettings(db);
  const now = new Date();
  const [
    wallet, packages, gifts, program, elig, myTiers, mySubs, myTopups, myPayouts,
    transactions, giftAgg, subAgg, viewAgg, adAgg, activeSubs, recentGifts, supporters,
    paymentInstructions,
  ] = await Promise.all([
    M.ensureWallet(db, me),
    db.coinPackage.findMany({ where: { active: true }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
    db.giftCatalog.findMany({ where: { active: true }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
    db.creatorProgram.findUnique({ where: { user_id: me } }),
    M.eligibility(db, me, settings),
    db.creatorTier.findMany({ where: { creator_id: me }, orderBy: [{ created_at: 'asc' }] }),
    db.creatorSubscription.findMany({ where: { subscriber_id: me }, orderBy: [{ created_at: 'desc' }], take: 50 }),
    db.coinTopup.findMany({ where: { user_id: me }, orderBy: [{ created_at: 'desc' }], take: 50 }),
    db.payout.findMany({ where: { user_id: me }, orderBy: [{ created_at: 'desc' }], take: 50 }),
    db.ledgerEntry.findMany({ where: { user_id: me }, orderBy: [{ created_at: 'desc' }, { id: 'desc' }], take: 50 }),
    db.giftSend.aggregate({
      where: { creator_id: me },
      _sum: { coins: true, creator_earnings_piastres: true },
      _count: { _all: true },
    }),
    db.creatorSubscription.aggregate({
      where: { creator_id: me, status: { in: ['active', 'cancelled', 'expired'] } },
      _sum: { creator_earnings_piastres: true },
      _count: { _all: true },
    }),
    db.ledgerEntry.aggregate({
      where: { user_id: me, kind: 'view_reward' },
      _sum: { earnings_delta_piastres: true },
    }),
    db.ledgerEntry.aggregate({
      where: { user_id: me, kind: 'ad_revenue' },
      _sum: { earnings_delta_piastres: true },
    }),
    db.creatorSubscription.count({
      where: { creator_id: me, status: { in: ['active', 'cancelled'] }, expires_at: { gt: now } },
    }),
    db.giftSend.findMany({ where: { creator_id: me }, orderBy: [{ created_at: 'desc' }], take: 20 }),
    M.topSupporters(db, me),
    M.getPaymentInstructions(db),
  ]);
  const subCreators = await userSummaries(db, mySubs.map((s) => s.creator_id));
  const giftSenders = await userSummaries(db, recentGifts.map((g) => g.sender_id));
  const giftEarnings = giftAgg._sum.creator_earnings_piastres || 0;
  const subEarnings = subAgg._sum.creator_earnings_piastres || 0;
  const viewEarnings = viewAgg._sum.earnings_delta_piastres || 0;
  const adEarnings = adAgg._sum.earnings_delta_piastres || 0;
  return res.json({
    settings: M.publicSettings(settings),
    payment_instructions: paymentInstructions,
    wallet: walletJson(wallet),
    packages: packages.map(packageJson),
    gifts: gifts.map(giftJson),
    program: programJson(program),
    eligibility: elig,
    my_tiers: myTiers.map(tierJson),
    my_subscriptions: mySubs.map((s) => subscriptionJson(s, { creator: subCreators.get(s.creator_id) || null })),
    my_topups: myTopups.map((t) => topupJson(t)),
    my_payouts: myPayouts.map((p) => payoutJson(p)),
    creator_stats: {
      gift_earnings_piastres: giftEarnings,
      gift_earnings_egp: egp(giftEarnings),
      gifts_received: giftAgg._count._all,
      gift_coins_received: giftAgg._sum.coins || 0,
      view_earnings_piastres: viewEarnings,
      view_earnings_egp: egp(viewEarnings),
      qualified_views: program ? program.qualified_views : 0,
      subscription_earnings_piastres: subEarnings,
      subscription_earnings_egp: egp(subEarnings),
      subscriptions_total: subAgg._count._all,
      active_subscribers: activeSubs,
      ad_earnings_piastres: adEarnings,
      ad_earnings_egp: egp(adEarnings),
      total_earned_piastres: giftEarnings + subEarnings + viewEarnings + adEarnings,
      total_earned_egp: egp(giftEarnings + subEarnings + viewEarnings + adEarnings),
    },
    transactions: transactions.map(ledgerJson),
    recent_gifts: recentGifts.map((g) => giftSendJson(g, { sender: giftSenders.get(g.sender_id) || null })),
    top_supporters: supporters,
  });
}));

// ---------------------------------------------------------------- topups
router.post('/topups', moneyLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  await M.ensureDefaults(db);
  const packageId = parseId(req.body?.package_id);
  const txnRef = cleanString(req.body?.txn_ref, 100);
  const idempotencyKey = cleanString(req.body?.idempotency_key, 200) || null;
  if (!packageId) return fail(res, 400, 'validation_error', 'package_id is required');
  if (txnRef.length < 3) return fail(res, 400, 'validation_error', 'Enter the payment transaction number');
  if (idempotencyKey) {
    const existing = await db.coinTopup.findUnique({ where: { idempotency_key: idempotencyKey } });
    if (existing) {
      if (existing.user_id !== req.user.id) return fail(res, 409, 'idempotency_conflict', 'This request was already submitted');
      return res.json(topupJson(existing));
    }
  }
  const settings = await M.getSettings(db);
  if (!settings.enabled) return fail(res, 403, 'monetization_disabled', 'Creator monetization is currently disabled');
  const pkg = await db.coinPackage.findUnique({ where: { id: packageId } });
  if (!pkg || !pkg.active) return fail(res, 404, 'not_found', 'Coin package not found');
  const dupe = await db.coinTopup.findFirst({
    where: { user_id: req.user.id, txn_ref: txnRef, status: { in: ['pending', 'approved'] } },
  });
  if (dupe) return fail(res, 409, 'duplicate_transaction', 'This transaction number was already submitted');
  let row;
  try {
    row = await db.coinTopup.create({
      data: {
        user_id: req.user.id, package_id: pkg.id, coins: pkg.coins,
        price_piastres: pkg.price_piastres, txn_ref: txnRef, idempotency_key: idempotencyKey,
      },
    });
  } catch (e) {
    if (e && e.code === 'P2002' && idempotencyKey) {
      const existing = await db.coinTopup.findUnique({ where: { idempotency_key: idempotencyKey } });
      if (existing && existing.user_id === req.user.id) return res.json(topupJson(existing));
    }
    throw e;
  }
  await M.audit(db, req.user.id, 'monetization.topup.create', { topupId: row.id, coins: row.coins }, req.ip);
  await M.notifyAdmins(db, {
    actorId: req.user.id, type: 'monetization_topup',
    body: `requested a coin top-up (${row.coins} coins) — review the payment`,
  });
  return res.status(201).json(topupJson(row));
}));

// ---------------------------------------------------------------- gifts
router.post('/gifts/send', giftLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  await M.ensureDefaults(db);
  const giftId = parseId(req.body?.gift_id);
  const liveId = parseId(req.body?.live_id ?? req.body?.liveId);
  let creatorId = parseId(req.body?.creator_id);
  const postId = req.body?.post_id ? parseId(req.body.post_id) : null;
  const idempotencyKey = cleanString(req.body?.idempotency_key, 200);
  // Gifting during a live stream: creator_id may be omitted and is then
  // the stream host; when given it must match the host.
  let live = null;
  if (liveId) {
    live = await db.liveStream.findUnique({ where: { id: liveId } });
    if (!live) return fail(res, 404, 'not_found', 'Live stream not found');
    if (live.status !== 'live') return fail(res, 409, 'not_live', 'This live stream is not live');
    if (creatorId && creatorId !== live.host_id) {
      return fail(res, 400, 'validation_error', 'creator_id must be the live stream host');
    }
    creatorId = live.host_id;
  }
  if (!giftId || !creatorId) return fail(res, 400, 'validation_error', 'gift_id and creator_id are required');
  if (!idempotencyKey) return fail(res, 400, 'validation_error', 'idempotency_key is required');
  if (creatorId === req.user.id) return fail(res, 400, 'self_gift', 'You cannot send a gift to yourself');

  const existing = await db.giftSend.findUnique({ where: { idempotency_key: idempotencyKey } });
  if (existing) {
    if (existing.sender_id !== req.user.id) return fail(res, 409, 'idempotency_conflict', 'This gift was already sent');
    const wallet = await M.ensureWallet(db, req.user.id);
    return res.json({ gift: giftSendJson(existing), wallet: walletJson(wallet), duplicate: true });
  }

  const settings = await M.getSettings(db);
  if (!settings.enabled) return fail(res, 403, 'monetization_disabled', 'Creator monetization is currently disabled');
  const [gift, creator] = await Promise.all([
    db.giftCatalog.findUnique({ where: { id: giftId } }),
    db.user.findUnique({ where: { id: creatorId }, select: { id: true, deleted_at: true, is_active: true, is_banned: true } }),
  ]);
  if (!gift || !gift.active) return fail(res, 404, 'not_found', 'Gift not found');
  if (!creator || creator.deleted_at || !creator.is_active || creator.is_banned) {
    return fail(res, 404, 'not_found', 'Creator not found');
  }
  if (await isBlocked(db, req.user.id, creatorId)) return fail(res, 403, 'blocked', 'You cannot send a gift to this user');
  if (live) {
    const { activeModerations } = require('../services/live');
    const mods = await activeModerations(db, live.id, req.user.id, ['block', 'kick']);
    if (mods.length) return fail(res, 403, 'live_blocked', 'You were removed from this live stream');
  }
  if (postId) {
    const post = await db.post.findUnique({ where: { id: postId }, select: { id: true, user_id: true } });
    if (!post) return fail(res, 404, 'not_found', 'Post not found');
    if (post.user_id !== creatorId) return fail(res, 400, 'validation_error', 'That post does not belong to this creator');
  }

  const split = M.splitEarnings(gift.coins * settings.coin_value_piastres, settings.platform_cut_percent);
  let result;
  try {
    result = await db.$transaction(async (tx) => {
      const debit = await M.applyLedger(tx, {
        userId: req.user.id, kind: 'gift_send', coinsDelta: -gift.coins,
        refType: 'gift', refId: gift.id,
        idempotencyKey: `gift:${idempotencyKey}:sender`,
        meta: { creator_id: creatorId, gift_name: gift.name, post_id: postId, live_id: liveId },
      });
      if (debit.duplicate) throw new M.MonetizationError(409, 'DUPLICATE', 'This gift was already sent');
      await M.applyLedger(tx, {
        userId: creatorId, kind: 'gift_receive', earningsDelta: split.creator_earnings_piastres,
        refType: 'gift', refId: gift.id,
        idempotencyKey: `gift:${idempotencyKey}:creator`,
        meta: { sender_id: req.user.id, gift_name: gift.name, coins: gift.coins, post_id: postId, live_id: liveId },
      });
      const send = await tx.giftSend.create({
        data: {
          sender_id: req.user.id, creator_id: creatorId, gift_id: gift.id,
          gift_name: gift.name, gift_emoji: gift.emoji, post_id: postId,
          live_id: liveId,
          coins: gift.coins,
          creator_earnings_piastres: split.creator_earnings_piastres,
          platform_cut_piastres: split.platform_cut_piastres,
          idempotency_key: idempotencyKey,
        },
      });
      if (liveId) {
        await tx.liveStream.update({
          where: { id: liveId },
          data: {
            gifts_coins: { increment: gift.coins },
            earnings_piastres: { increment: split.creator_earnings_piastres },
          },
        });
      }
      return { send, wallet: debit.wallet };
    });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const dupe = await db.giftSend.findUnique({ where: { idempotency_key: idempotencyKey } });
      if (dupe && dupe.sender_id === req.user.id) {
        const wallet = await M.ensureWallet(db, req.user.id);
        return res.json({ gift: giftSendJson(dupe), wallet: walletJson(wallet), duplicate: true });
      }
      return fail(res, 409, 'idempotency_conflict', 'This gift was already sent');
    }
    if (e instanceof M.MonetizationError && e.code === 'INSUFFICIENT_BALANCE') {
      return fail(res, 402, 'insufficient_coins', 'You do not have enough coins for this gift');
    }
    return handleMoneyError(res, e);
  }
  await M.notifyUser({
    recipientId: creatorId, actorId: req.user.id, type: 'monetization_gift',
    entityType: liveId ? 'live' : postId ? 'post' : 'user',
    entityId: liveId || postId || req.user.id,
    body: `sent you a ${gift.emoji} ${gift.name} gift (${gift.coins} coins)${liveId ? ' during your live stream' : ''}`,
  });
  if (liveId) {
    // Live gift overlay for everyone in the room (host included).
    try {
      const { emitLiveGift } = require('../socketHandlers/live');
      const sender = await db.user.findUnique({
        where: { id: req.user.id },
        select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true },
      });
      emitLiveGift(liveId, {
        gift: giftSendJson(result.send),
        sender,
        sender_id: req.user.id,
        gift_id: gift.id,
        gift_name: gift.name,
        gift_emoji: gift.emoji,
        coins: gift.coins,
        creator_earnings_piastres: split.creator_earnings_piastres,
      });
    } catch (e) {
      console.error('[monetization] live gift emit failed:', e.message);
    }
  }
  return res.status(201).json({
    gift: giftSendJson(result.send),
    wallet: walletJson(result.wallet),
    gross_piastres: split.gross_piastres,
    creator_earnings_piastres: split.creator_earnings_piastres,
    platform_cut_piastres: split.platform_cut_piastres,
  });
}));

// ---------------------------------------------------------------- leaderboard / levels / chart
const EARNING_KINDS = ['gift_receive', 'subscription', 'view_reward', 'ad_revenue'];

router.get('/leaderboard', asyncHandler(async (req, res) => {
  const db = getDb();
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const [creatorRows, supporterRows] = await Promise.all([
    db.ledgerEntry.groupBy({
      by: ['user_id'],
      where: { kind: { in: EARNING_KINDS }, earnings_delta_piastres: { gt: 0 } },
      _sum: { earnings_delta_piastres: true },
      orderBy: { _sum: { earnings_delta_piastres: 'desc' } },
      take: limit,
    }),
    db.giftSend.groupBy({
      by: ['sender_id'],
      _sum: { coins: true },
      _count: { _all: true },
      orderBy: { _sum: { coins: 'desc' } },
      take: limit,
    }),
  ]);
  const users = await userSummaries(db, [
    ...creatorRows.map((r) => r.user_id),
    ...supporterRows.map((r) => r.sender_id),
  ]);
  const topCreators = creatorRows
    .filter((r) => (r._sum.earnings_delta_piastres || 0) > 0)
    .map((r, i) => ({
      rank: i + 1,
      user: users.get(r.user_id) || { id: r.user_id },
      user_id: r.user_id,
      earnings_piastres: r._sum.earnings_delta_piastres || 0,
      earningsPiastres: r._sum.earnings_delta_piastres || 0,
      earnings_egp: egp(r._sum.earnings_delta_piastres || 0),
    }));
  const topSupporters = supporterRows
    .filter((r) => (r._sum.coins || 0) > 0)
    .map((r, i) => ({
      rank: i + 1,
      user: users.get(r.sender_id) || { id: r.sender_id },
      user_id: r.sender_id,
      coins_gifted: r._sum.coins || 0,
      coins: r._sum.coins || 0,
      gifts_sent: r._count._all,
      gifts_count: r._count._all,
      giftsCount: r._count._all,
    }));
  return res.json({
    top_creators: topCreators,
    top_supporters: topSupporters,
    creators: topCreators,
    supporters: topSupporters,
  });
}));

// Creator level needs BOTH the follower and the lifetime-earnings
// threshold; gifter level is coins gifted. Real counts only.
const CREATOR_LEVELS = [
  { level: 1, name: 'Starter', followers: 0, earnings_piastres: 0 },
  { level: 2, name: 'Rising', followers: 100, earnings_piastres: 10000 },
  { level: 3, name: 'Creator', followers: 500, earnings_piastres: 50000 },
  { level: 4, name: 'Pro', followers: 1000, earnings_piastres: 100000 },
  { level: 5, name: 'Star', followers: 5000, earnings_piastres: 500000 },
  { level: 6, name: 'Icon', followers: 10000, earnings_piastres: 1000000 },
];
const GIFTER_LEVELS = [
  { level: 1, name: 'Supporter', coins: 0 },
  { level: 2, name: 'Bronze', coins: 100 },
  { level: 3, name: 'Silver', coins: 500 },
  { level: 4, name: 'Gold', coins: 1000 },
  { level: 5, name: 'Platinum', coins: 5000 },
  { level: 6, name: 'Diamond', coins: 10000 },
  { level: 7, name: 'Legend', coins: 50000 },
];

router.get('/levels', asyncHandler(async (req, res) => {
  const db = getDb();
  const me = req.user.id;
  const [followers, earningsAgg, giftAgg] = await Promise.all([
    db.follow.count({ where: { following_id: me } }),
    db.ledgerEntry.aggregate({
      where: { user_id: me, kind: { in: EARNING_KINDS }, earnings_delta_piastres: { gt: 0 } },
      _sum: { earnings_delta_piastres: true },
    }),
    db.giftSend.aggregate({ where: { sender_id: me }, _sum: { coins: true }, _count: { _all: true } }),
  ]);
  const earnings = earningsAgg._sum.earnings_delta_piastres || 0;
  const coinsGifted = giftAgg._sum.coins || 0;

  let creatorIdx = 0;
  CREATOR_LEVELS.forEach((l, i) => {
    if (followers >= l.followers && earnings >= l.earnings_piastres) creatorIdx = i;
  });
  const creatorLevel = CREATOR_LEVELS[creatorIdx];
  const creatorNext = CREATOR_LEVELS[creatorIdx + 1] || null;
  const creatorProgress = creatorNext
    ? Math.min(
      creatorNext.followers ? followers / creatorNext.followers : 1,
      creatorNext.earnings_piastres ? earnings / creatorNext.earnings_piastres : 1,
      1
    )
    : 1;

  let gifterIdx = 0;
  GIFTER_LEVELS.forEach((l, i) => { if (coinsGifted >= l.coins) gifterIdx = i; });
  const gifterLevel = GIFTER_LEVELS[gifterIdx];
  const gifterNext = GIFTER_LEVELS[gifterIdx + 1] || null;

  return res.json({
    creator: {
      level: creatorLevel.level,
      name: creatorLevel.name,
      followers,
      earnings_piastres: earnings,
      earnings_egp: egp(earnings),
      next_level: creatorNext,
      points: earnings,
      progress: Number(creatorProgress.toFixed(4)),
      progressPercent: Math.round(creatorProgress * 100),
      nextLevelName: creatorNext ? creatorNext.name : null,
      nextThreshold: creatorNext ? creatorNext.earnings_piastres : null,
      followers_progress: creatorNext && creatorNext.followers
        ? Number(Math.min(1, followers / creatorNext.followers).toFixed(4)) : 1,
      earnings_progress: creatorNext && creatorNext.earnings_piastres
        ? Number(Math.min(1, earnings / creatorNext.earnings_piastres).toFixed(4)) : 1,
      levels: CREATOR_LEVELS,
    },
    gifter: {
      level: gifterLevel.level,
      name: gifterLevel.name,
      coins_gifted: coinsGifted,
      gifts_sent: giftAgg._count._all,
      next_level: gifterNext,
      points: coinsGifted,
      coins: coinsGifted,
      progress: gifterNext
        ? Number(Math.min(1, coinsGifted / gifterNext.coins).toFixed(4)) : 1,
      progressPercent: gifterNext
        ? Math.round(Math.min(1, coinsGifted / gifterNext.coins) * 100) : 100,
      nextLevelName: gifterNext ? gifterNext.name : null,
      nextThreshold: gifterNext ? gifterNext.coins : null,
      pointsToNext: gifterNext ? Math.max(0, gifterNext.coins - coinsGifted) : 0,
      levels: GIFTER_LEVELS,
    },
    creator_tiers: CREATOR_LEVELS.map((l) => ({ ...l, threshold: l.earnings_piastres })),
    gifter_tiers: GIFTER_LEVELS.map((l) => ({ ...l, threshold: l.coins })),
  });
}));

router.get('/earnings/chart', asyncHandler(async (req, res) => {
  const db = getDb();
  const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 14));
  const now = new Date();
  const since = new Date(now.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
  since.setUTCHours(0, 0, 0, 0);
  const rows = await db.ledgerEntry.findMany({
    where: {
      user_id: req.user.id,
      kind: { in: EARNING_KINDS },
      earnings_delta_piastres: { gt: 0 },
      created_at: { gte: since },
    },
    select: { kind: true, earnings_delta_piastres: true, created_at: true },
  });
  const sourceOf = {
    gift_receive: 'gifts', subscription: 'subscriptions',
    view_reward: 'views', ad_revenue: 'ads',
  };
  const chart = [];
  const byDay = new Map();
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = M.utcDay(new Date(now.getTime() - i * 24 * 60 * 60 * 1000));
    const row = {
      day, gifts_piastres: 0, subscriptions_piastres: 0,
      views_piastres: 0, ads_piastres: 0, total_piastres: 0,
    };
    chart.push(row);
    byDay.set(day, row);
  }
  for (const r of rows) {
    const row = byDay.get(M.utcDay(new Date(r.created_at)));
    if (!row) continue;
    row[`${sourceOf[r.kind]}_piastres`] += r.earnings_delta_piastres;
    row.total_piastres += r.earnings_delta_piastres;
  }
  return res.json({ days, chart, items: chart });
}));

// ---------------------------------------------------------------- creator page
router.get('/creators/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const creatorId = parseId(req.params.id);
  if (!creatorId) return fail(res, 400, 'validation_error', 'Invalid creator id');
  await M.ensureDefaults(db);
  await M.sweepExpiredSubscriptions(db).catch(() => {});
  const creator = await db.user.findUnique({
    where: { id: creatorId },
    select: { id: true, username: true, display_name: true, avatar_url: true, is_verified: true, deleted_at: true },
  });
  if (!creator || creator.deleted_at) return fail(res, 404, 'not_found', 'Creator not found');
  const { deleted_at, ...creatorJson } = creator;
  const now = new Date();
  const [settings, tiers, gifts, program, mySub, supporters, subscriberCount, paymentInstructions] = await Promise.all([
    M.getSettings(db),
    db.creatorTier.findMany({ where: { creator_id: creatorId, active: true }, orderBy: [{ price_piastres: 'asc' }] }),
    db.giftCatalog.findMany({ where: { active: true }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
    db.creatorProgram.findUnique({ where: { user_id: creatorId }, select: { status: true } }),
    M.activeSubscription(db, req.user.id, creatorId),
    M.topSupporters(db, creatorId),
    db.creatorSubscription.count({
      where: { creator_id: creatorId, status: { in: ['active', 'cancelled'] }, expires_at: { gt: now } },
    }),
    M.getPaymentInstructions(db),
  ]);
  return res.json({
    creator: creatorJson,
    settings: M.publicSettings(settings),
    payment_instructions: paymentInstructions,
    tiers: tiers.map(tierJson),
    gifts: gifts.map(giftJson),
    in_program: !!program && program.status === 'active',
    is_subscribed: !!mySub || creatorId === req.user.id,
    my_subscription: mySub ? subscriptionJson(mySub) : null,
    subscriber_count: subscriberCount,
    top_supporters: supporters,
  });
}));

// ---------------------------------------------------------------- program + views
router.post('/program/enroll', moneyLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const settings = await M.getSettings(db);
  if (!settings.enabled) return fail(res, 403, 'monetization_disabled', 'Creator monetization is currently disabled');
  const existing = await db.creatorProgram.findUnique({ where: { user_id: req.user.id } });
  if (existing) return res.json({ program: programJson(existing), eligibility: await M.eligibility(db, req.user.id, settings) });
  const elig = await M.eligibility(db, req.user.id, settings);
  if (!elig.eligible) {
    return res.status(403).json({
      error: {
        code: 'NOT_ELIGIBLE',
        message: `You need ${elig.required_followers} followers and ${elig.required_total_views} total post views to join the creator program`,
      },
      eligibility: elig,
    });
  }
  const program = await db.creatorProgram.create({ data: { user_id: req.user.id } });
  await M.ensureWallet(db, req.user.id);
  await M.audit(db, req.user.id, 'monetization.program.enroll', {}, req.ip);
  await M.notifyAdmins(db, {
    actorId: req.user.id, type: 'monetization_program',
    body: 'joined the creator monetization program',
  });
  return res.status(201).json({ program: programJson(program), eligibility: elig });
}));

router.post('/views', viewLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const postId = parseId(req.body?.post_id);
  if (!postId) return fail(res, 400, 'validation_error', 'post_id is required');
  const watchSeconds = Number(req.body?.watch_seconds);
  if (!Number.isFinite(watchSeconds) || watchSeconds < 0 || watchSeconds > 86400) {
    return fail(res, 400, 'validation_error', 'watch_seconds is invalid');
  }
  const result = await M.recordQualifiedView(db, { viewerId: req.user.id, postId, watchSeconds });
  return res.json(result);
}));

// ---------------------------------------------------------------- tiers
function parsePerks(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean).join('\n').slice(0, 1000) || null;
  if (typeof v === 'string') return v.trim().slice(0, 1000) || null;
  return null;
}

router.post('/tiers', moneyLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const settings = await M.getSettings(db);
  if (!settings.enabled) return fail(res, 403, 'monetization_disabled', 'Creator monetization is currently disabled');
  const name = cleanString(req.body?.name, 60);
  const price = egpToPiastres(req.body?.price_egp, { min: 100 });
  if (name.length < 2) return fail(res, 400, 'validation_error', 'Tier name is required');
  if (!price) return fail(res, 400, 'validation_error', 'Tier price must be at least 1 EGP per month');
  const activeCount = await db.creatorTier.count({ where: { creator_id: req.user.id, active: true } });
  if (activeCount >= 3) return fail(res, 409, 'tier_limit', 'You can have at most 3 active subscription tiers');
  const tier = await db.creatorTier.create({
    data: { creator_id: req.user.id, name, price_piastres: price, perks: parsePerks(req.body?.perks) },
  });
  return res.status(201).json(tierJson(tier));
}));

router.put('/tiers/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid tier id');
  const tier = await db.creatorTier.findUnique({ where: { id } });
  if (!tier) return fail(res, 404, 'not_found', 'Tier not found');
  if (tier.creator_id !== req.user.id) return fail(res, 403, 'forbidden', 'You can only edit your own tiers');
  const data = {};
  if (req.body?.name !== undefined) {
    const name = cleanString(req.body.name, 60);
    if (name.length < 2) return fail(res, 400, 'validation_error', 'Tier name is required');
    data.name = name;
  }
  if (req.body?.price_egp !== undefined) {
    const price = egpToPiastres(req.body.price_egp, { min: 100 });
    if (!price) return fail(res, 400, 'validation_error', 'Tier price must be at least 1 EGP per month');
    data.price_piastres = price;
  }
  if (req.body?.perks !== undefined) data.perks = parsePerks(req.body.perks);
  if (typeof req.body?.active === 'boolean') {
    if (req.body.active && !tier.active) {
      const activeCount = await db.creatorTier.count({ where: { creator_id: req.user.id, active: true } });
      if (activeCount >= 3) return fail(res, 409, 'tier_limit', 'You can have at most 3 active subscription tiers');
    }
    data.active = req.body.active;
  }
  if (!Object.keys(data).length) return fail(res, 400, 'validation_error', 'Nothing to update');
  const updated = await db.creatorTier.update({ where: { id }, data });
  return res.json(tierJson(updated));
}));

router.delete('/tiers/:id', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid tier id');
  const tier = await db.creatorTier.findUnique({ where: { id } });
  if (!tier) return fail(res, 404, 'not_found', 'Tier not found');
  if (tier.creator_id !== req.user.id) return fail(res, 403, 'forbidden', 'You can only delete your own tiers');
  // Soft-delete: existing subscribers keep their access until expiry.
  const updated = await db.creatorTier.update({ where: { id }, data: { active: false } });
  return res.json({ deleted: true, tier: tierJson(updated) });
}));

// ---------------------------------------------------------------- subscriptions
router.post('/subscribe', moneyLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  await M.sweepExpiredSubscriptions(db).catch(() => {});
  const tierId = parseId(req.body?.tier_id);
  const txnRef = cleanString(req.body?.txn_ref, 100);
  if (!tierId) return fail(res, 400, 'validation_error', 'tier_id is required');
  if (txnRef.length < 3) return fail(res, 400, 'validation_error', 'Enter the payment transaction number');
  const settings = await M.getSettings(db);
  if (!settings.enabled) return fail(res, 403, 'monetization_disabled', 'Creator monetization is currently disabled');
  const tier = await db.creatorTier.findUnique({ where: { id: tierId } });
  if (!tier || !tier.active) return fail(res, 404, 'not_found', 'Subscription tier not found');
  if (tier.creator_id === req.user.id) return fail(res, 400, 'self_subscription', 'You cannot subscribe to yourself');
  if (await isBlocked(db, req.user.id, tier.creator_id)) return fail(res, 403, 'blocked', 'You cannot subscribe to this creator');
  const active = await M.activeSubscription(db, req.user.id, tier.creator_id);
  if (active) return fail(res, 409, 'already_subscribed', 'You already have an active subscription to this creator');
  const pending = await db.creatorSubscription.findFirst({
    where: { subscriber_id: req.user.id, creator_id: tier.creator_id, status: 'pending' },
  });
  if (pending) return fail(res, 409, 'subscription_pending', 'You already have a pending subscription request for this creator');
  const split = M.splitEarnings(tier.price_piastres, settings.platform_cut_percent);
  const row = await db.creatorSubscription.create({
    data: {
      subscriber_id: req.user.id, creator_id: tier.creator_id, tier_id: tier.id,
      tier_name: tier.name, price_piastres: tier.price_piastres,
      creator_earnings_piastres: split.creator_earnings_piastres,
      platform_cut_piastres: split.platform_cut_piastres,
      txn_ref: txnRef,
    },
  });
  await M.audit(db, req.user.id, 'monetization.subscription.create', { subscriptionId: row.id, creatorId: tier.creator_id }, req.ip);
  await M.notifyAdmins(db, {
    actorId: req.user.id, type: 'monetization_subscription',
    body: 'requested a paid subscription — review the payment',
  });
  return res.status(201).json(subscriptionJson(row));
}));

router.post('/subscriptions/:id/cancel', asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid subscription id');
  const sub = await db.creatorSubscription.findUnique({ where: { id } });
  if (!sub) return fail(res, 404, 'not_found', 'Subscription not found');
  if (sub.subscriber_id !== req.user.id) return fail(res, 403, 'forbidden', 'You can only cancel your own subscription');
  if (sub.status === 'cancelled') return res.json(subscriptionJson(sub));
  if (!['pending', 'active'].includes(sub.status)) {
    return fail(res, 409, 'not_cancellable', `This subscription is ${sub.status} and cannot be cancelled`);
  }
  // Active subscriptions keep subscriber access until expires_at.
  const updated = await db.creatorSubscription.update({ where: { id }, data: { status: 'cancelled' } });
  await M.notifyUser({
    recipientId: sub.creator_id, actorId: req.user.id, type: 'monetization_subscription_cancelled',
    entityId: req.user.id, body: 'cancelled their subscription to you',
  });
  return res.json(subscriptionJson(updated));
}));

router.get('/subscribers', asyncHandler(async (req, res) => {
  const db = getDb();
  await M.sweepExpiredSubscriptions(db).catch(() => {});
  const rows = await db.creatorSubscription.findMany({
    where: {
      creator_id: req.user.id,
      status: { in: ['active', 'cancelled'] },
      expires_at: { gt: new Date() },
    },
    orderBy: [{ expires_at: 'asc' }],
    take: 200,
  });
  const users = await userSummaries(db, rows.map((r) => r.subscriber_id));
  return res.json({
    items: rows.map((r) => subscriptionJson(r, { subscriber: users.get(r.subscriber_id) || null })),
    total: rows.length,
  });
}));

// ---------------------------------------------------------------- payouts
router.post('/payouts', moneyLimiter, asyncHandler(async (req, res) => {
  const db = getDb();
  const settings = await M.getSettings(db);
  const amount = egpToPiastres(req.body?.amount_egp);
  const method = cleanString(req.body?.method, 30);
  const accountNumber = cleanString(req.body?.account_number, 40);
  const accountName = cleanString(req.body?.account_name, 100);
  if (!amount) return fail(res, 400, 'validation_error', 'Enter a valid payout amount');
  if (amount < settings.min_payout_piastres) {
    return fail(res, 400, 'below_minimum_payout', `Minimum payout is ${egp(settings.min_payout_piastres)} EGP`);
  }
  if (!['vodafone_cash', 'instapay'].includes(method)) {
    return fail(res, 400, 'validation_error', 'method must be vodafone_cash or instapay');
  }
  if (!/^[+0-9][0-9\s-]{5,39}$/.test(accountNumber)) {
    return fail(res, 400, 'validation_error', 'Enter a valid account number');
  }
  if (accountName.length < 2) return fail(res, 400, 'validation_error', 'Enter the account holder name');
  let row;
  try {
    row = await db.$transaction(async (tx) => {
      const payout = await tx.payout.create({
        data: {
          user_id: req.user.id, amount_piastres: amount, method,
          account_number: accountNumber, account_name: accountName,
        },
      });
      // Hold the funds: earnings -> held, atomically and anti-negative.
      await M.applyLedger(tx, {
        userId: req.user.id, kind: 'payout_hold',
        earningsDelta: -amount, heldDelta: amount,
        refType: 'payout', refId: payout.id,
        idempotencyKey: `payout:${payout.id}:hold`,
      });
      return payout;
    });
  } catch (e) {
    if (e instanceof M.MonetizationError && e.code === 'INSUFFICIENT_BALANCE') {
      return fail(res, 402, 'insufficient_earnings', 'Your available earnings are less than this payout amount');
    }
    return handleMoneyError(res, e);
  }
  await M.audit(db, req.user.id, 'monetization.payout.create', { payoutId: row.id, amount_piastres: amount }, req.ip);
  await M.notifyAdmins(db, {
    actorId: req.user.id, type: 'monetization_payout',
    body: `requested a payout of ${egp(amount)} EGP — review it in the admin panel`,
  });
  const wallet = await M.ensureWallet(db, req.user.id);
  return res.status(201).json({ payout: payoutJson(row), wallet: walletJson(wallet) });
}));

// ---------------------------------------------------------------- admin
async function adminQueues(db) {
  const [topups, subscriptions, payouts] = await Promise.all([
    db.coinTopup.findMany({ where: { status: 'pending' }, orderBy: [{ created_at: 'asc' }], take: 100 }),
    db.creatorSubscription.findMany({ where: { status: 'pending' }, orderBy: [{ created_at: 'asc' }], take: 100 }),
    db.payout.findMany({ where: { status: { in: ['pending', 'approved'] } }, orderBy: [{ created_at: 'asc' }], take: 100 }),
  ]);
  const users = await userSummaries(db, [
    ...topups.map((t) => t.user_id),
    ...subscriptions.flatMap((s) => [s.subscriber_id, s.creator_id]),
    ...payouts.map((p) => p.user_id),
  ]);
  return {
    topups: topups.map((t) => topupJson(t, users.get(t.user_id) || null)),
    subscriptions: subscriptions.map((s) => subscriptionJson(s, {
      subscriber: users.get(s.subscriber_id) || null,
      creator: users.get(s.creator_id) || null,
    })),
    // Account numbers are masked in lists; super_admin can reveal one.
    payouts: payouts.map((p) => payoutJson(p, { masked: true, user: users.get(p.user_id) || null })),
  };
}

router.get('/admin/pending-count', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const [topups, subscriptions, payouts, adCampaigns] = await Promise.all([
    db.coinTopup.count({ where: { status: 'pending' } }),
    db.creatorSubscription.count({ where: { status: 'pending' } }),
    db.payout.count({ where: { status: 'pending' } }),
    db.adCampaign.count({ where: { status: 'pending' } }),
  ]);
  return res.json({
    topups, subscriptions, payouts, ad_campaigns: adCampaigns,
    total: topups + subscriptions + payouts + adCampaigns,
  });
}));

router.get('/admin', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  await M.ensureDefaults(db);
  await M.sweepExpiredSubscriptions(db).catch(() => {});
  const now = new Date();
  const since14 = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
  const approvedSub = { status: { in: ['active', 'cancelled', 'expired'] } };
  const [
    settings, packages, gifts, queues,
    topupAgg, subAgg, giftAgg, viewAgg, payoutPaidAgg, payoutPendingAgg, walletAgg,
    activeSubs, enrolledCreators, qualifiedTotal,
    chartTopups, chartSubs, chartGifts, chartViews, chartPayouts, recentLedger,
    poolUsedMicro, adAgg, chartAds, pendingAdCampaigns,
  ] = await Promise.all([
    M.getSettings(db),
    db.coinPackage.findMany({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
    db.giftCatalog.findMany({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
    adminQueues(db),
    db.coinTopup.aggregate({ where: { status: 'approved' }, _sum: { price_piastres: true, coins: true }, _count: { _all: true } }),
    db.creatorSubscription.aggregate({ where: approvedSub, _sum: { price_piastres: true, platform_cut_piastres: true, creator_earnings_piastres: true }, _count: { _all: true } }),
    db.giftSend.aggregate({ _sum: { coins: true, platform_cut_piastres: true, creator_earnings_piastres: true }, _count: { _all: true } }),
    db.ledgerEntry.aggregate({ where: { kind: 'view_reward' }, _sum: { earnings_delta_piastres: true } }),
    db.payout.aggregate({ where: { status: 'paid' }, _sum: { amount_piastres: true }, _count: { _all: true } }),
    db.payout.aggregate({ where: { status: { in: ['pending', 'approved'] } }, _sum: { amount_piastres: true }, _count: { _all: true } }),
    db.wallet.aggregate({ _sum: { coins: true, earnings_piastres: true, held_piastres: true } }),
    db.creatorSubscription.count({ where: { status: { in: ['active', 'cancelled'] }, expires_at: { gt: now } } }),
    db.creatorProgram.count({ where: { status: 'active' } }),
    db.qualifiedView.count(),
    db.coinTopup.findMany({ where: { status: 'approved', reviewed_at: { gte: since14 } }, select: { price_piastres: true, reviewed_at: true } }),
    db.creatorSubscription.findMany({ where: { ...approvedSub, reviewed_at: { gte: since14 } }, select: { price_piastres: true, reviewed_at: true } }),
    db.giftSend.findMany({ where: { created_at: { gte: since14 } }, select: { platform_cut_piastres: true, created_at: true } }),
    db.ledgerEntry.findMany({ where: { kind: 'view_reward', created_at: { gte: since14 } }, select: { earnings_delta_piastres: true, created_at: true } }),
    db.payout.findMany({ where: { status: 'paid', reviewed_at: { gte: since14 } }, select: { amount_piastres: true, reviewed_at: true } }),
    db.ledgerEntry.findMany({ orderBy: [{ created_at: 'desc' }, { id: 'desc' }], take: 50 }),
    M.monthlyPoolUsedMicro(db, now),
    db.adEvent.aggregate({
      where: { type: 'impression' },
      _sum: { charged_piastres: true, creator_earning_piastres: true },
      _count: { _all: true },
    }),
    db.adEvent.findMany({
      where: { type: 'impression', created_at: { gte: since14 } },
      select: { charged_piastres: true, creator_earning_piastres: true, created_at: true },
    }),
    db.adCampaign.count({ where: { status: 'pending' } }),
  ]);

  const topupRevenue = topupAgg._sum.price_piastres || 0;
  const subRevenue = subAgg._sum.price_piastres || 0;
  const giftCut = giftAgg._sum.platform_cut_piastres || 0;
  const adCharged = adAgg._sum.charged_piastres || 0;
  const adCreatorEarnings = adAgg._sum.creator_earning_piastres || 0;
  const adPlatformCut = adCharged - adCreatorEarnings;

  // Last-14-days chart buckets (UTC days, oldest first).
  const chart = [];
  const byDay = new Map();
  for (let i = 13; i >= 0; i -= 1) {
    const day = M.utcDay(new Date(now.getTime() - i * 24 * 60 * 60 * 1000));
    const row = {
      day, topups_piastres: 0, subscriptions_piastres: 0,
      gift_cut_piastres: 0, view_rewards_piastres: 0, payouts_paid_piastres: 0,
      ads_platform_piastres: 0,
    };
    chart.push(row);
    byDay.set(day, row);
  }
  const bucket = (rows, dateField, amountField, target) => {
    for (const r of rows) {
      const row = byDay.get(M.utcDay(new Date(r[dateField])));
      if (row) row[target] += r[amountField] || 0;
    }
  };
  bucket(chartTopups, 'reviewed_at', 'price_piastres', 'topups_piastres');
  bucket(chartSubs, 'reviewed_at', 'price_piastres', 'subscriptions_piastres');
  bucket(chartGifts, 'created_at', 'platform_cut_piastres', 'gift_cut_piastres');
  bucket(chartViews, 'created_at', 'earnings_delta_piastres', 'view_rewards_piastres');
  bucket(chartPayouts, 'reviewed_at', 'amount_piastres', 'payouts_paid_piastres');
  for (const r of chartAds) {
    const row = byDay.get(M.utcDay(new Date(r.created_at)));
    if (row) row.ads_platform_piastres += (r.charged_piastres || 0) - (r.creator_earning_piastres || 0);
  }

  const ledgerUsers = await userSummaries(db, recentLedger.map((e) => e.user_id));
  return res.json({
    settings: { ...settings, min_payout_egp: egp(settings.min_payout_piastres) },
    summary: {
      topup_revenue_piastres: topupRevenue,
      topup_revenue_egp: egp(topupRevenue),
      topups_approved: topupAgg._count._all,
      coins_sold: topupAgg._sum.coins || 0,
      subscription_revenue_piastres: subRevenue,
      subscription_revenue_egp: egp(subRevenue),
      subscriptions_approved: subAgg._count._all,
      subscription_platform_cut_piastres: subAgg._sum.platform_cut_piastres || 0,
      gift_platform_cut_piastres: giftCut,
      gift_platform_cut_egp: egp(giftCut),
      gifts_sent: giftAgg._count._all,
      gift_coins_sent: giftAgg._sum.coins || 0,
      ad_charged_piastres: adCharged,
      ad_creator_earnings_piastres: adCreatorEarnings,
      ad_platform_cut_piastres: adPlatformCut,
      ad_platform_cut_egp: egp(adPlatformCut),
      ad_impressions: adAgg._count._all,
      pending_ad_campaigns: pendingAdCampaigns,
      // Revenue = topups + subscriptions + gift platform cut + ad
      // platform share (charged impressions minus creator share).
      total_revenue_piastres: topupRevenue + subRevenue + giftCut + adPlatformCut,
      total_revenue_egp: egp(topupRevenue + subRevenue + giftCut + adPlatformCut),
      creator_earnings_piastres:
        (giftAgg._sum.creator_earnings_piastres || 0)
        + (subAgg._sum.creator_earnings_piastres || 0)
        + (viewAgg._sum.earnings_delta_piastres || 0)
        + adCreatorEarnings,
      view_rewards_piastres: viewAgg._sum.earnings_delta_piastres || 0,
      qualified_views_total: qualifiedTotal,
      view_pool_used_piastres: Math.floor(poolUsedMicro / 1000000),
      view_pool_cap_piastres: settings.monthly_view_pool_cap_piastres,
      payouts_paid_piastres: payoutPaidAgg._sum.amount_piastres || 0,
      payouts_paid_count: payoutPaidAgg._count._all,
      payouts_pending_piastres: payoutPendingAgg._sum.amount_piastres || 0,
      payouts_pending_count: payoutPendingAgg._count._all,
      wallet_coins_total: walletAgg._sum.coins || 0,
      wallet_earnings_piastres: walletAgg._sum.earnings_piastres || 0,
      wallet_held_piastres: walletAgg._sum.held_piastres || 0,
      active_subscriptions: activeSubs,
      enrolled_creators: enrolledCreators,
      pending_topups: queues.topups.length,
      pending_subscriptions: queues.subscriptions.length,
      pending_payouts: queues.payouts.filter((p) => p.status === 'pending').length,
    },
    pending: queues,
    packages: packages.map(packageJson),
    gifts: gifts.map(giftJson),
    chart_14d: chart,
    recent_transactions: recentLedger.map((e) => ({ ...ledgerJson(e), user: ledgerUsers.get(e.user_id) || null })),
  });
}));

router.put('/admin/settings', adminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  try {
    const settings = await M.updateSettings(db, req.body || {}, req.user.id);
    await M.audit(db, req.user.id, 'admin.monetization.settings', { keys: Object.keys(req.body || {}) }, req.ip);
    return res.json({ settings: { ...settings, min_payout_egp: egp(settings.min_payout_piastres) } });
  } catch (e) {
    return handleMoneyError(res, e);
  }
}));

// Admin catalog CRUD (packages + gifts share the same shape of logic).
function catalogCrud({ delegate, json, fields, label }) {
  const parse = (body, partial) => {
    const data = {};
    for (const f of fields) {
      if (body?.[f.name] === undefined) {
        if (!partial && f.required) return { error: `${f.name} is required` };
        continue;
      }
      const v = f.parse(body[f.name]);
      if (v === null || v === '') return { error: `${f.name} is invalid` };
      data[f.column || f.name] = v;
    }
    return { data };
  };
  return {
    create: asyncHandler(async (req, res) => {
      const db = getDb();
      const { data, error } = parse(req.body, false);
      if (error) return fail(res, 400, 'validation_error', error);
      const row = await db[delegate].create({ data });
      await M.audit(db, req.user.id, `admin.monetization.${label}.create`, { id: row.id }, req.ip);
      return res.status(201).json(json(row));
    }),
    update: asyncHandler(async (req, res) => {
      const db = getDb();
      const id = parseId(req.params.id);
      if (!id) return fail(res, 400, 'validation_error', 'Invalid id');
      const existing = await db[delegate].findUnique({ where: { id } });
      if (!existing) return fail(res, 404, 'not_found', 'Not found');
      const { data, error } = parse(req.body, true);
      if (error) return fail(res, 400, 'validation_error', error);
      if (!Object.keys(data).length) return fail(res, 400, 'validation_error', 'Nothing to update');
      const row = await db[delegate].update({ where: { id }, data });
      await M.audit(db, req.user.id, `admin.monetization.${label}.update`, { id }, req.ip);
      return res.json(json(row));
    }),
    remove: asyncHandler(async (req, res) => {
      const db = getDb();
      const id = parseId(req.params.id);
      if (!id) return fail(res, 400, 'validation_error', 'Invalid id');
      const existing = await db[delegate].findUnique({ where: { id } });
      if (!existing) return fail(res, 404, 'not_found', 'Not found');
      await db[delegate].delete({ where: { id } });
      await M.audit(db, req.user.id, `admin.monetization.${label}.delete`, { id }, req.ip);
      return res.json({ deleted: true, id });
    }),
  };
}

const positiveInt = (max) => (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= max ? n : null;
};
const packagesCrud = catalogCrud({
  delegate: 'coinPackage', json: packageJson, label: 'package',
  fields: [
    { name: 'name', required: true, parse: (v) => cleanString(v, 60) || null },
    { name: 'coins', required: true, parse: positiveInt(1000000) },
    { name: 'price_egp', required: true, column: 'price_piastres', parse: (v) => egpToPiastres(v, { min: 100 }) },
    { name: 'active', parse: (v) => (typeof v === 'boolean' ? v : null) },
    { name: 'sort', parse: (v) => (Number.isInteger(Number(v)) ? Number(v) : null) },
  ],
});
const giftsCrud = catalogCrud({
  delegate: 'giftCatalog', json: giftJson, label: 'gift',
  fields: [
    { name: 'name', required: true, parse: (v) => cleanString(v, 60) || null },
    { name: 'emoji', required: true, parse: (v) => cleanString(v, 16) || null },
    { name: 'coins', required: true, parse: positiveInt(1000000) },
    { name: 'active', parse: (v) => (typeof v === 'boolean' ? v : null) },
    { name: 'sort', parse: (v) => (Number.isInteger(Number(v)) ? Number(v) : null) },
  ],
});
router.post('/admin/packages', adminOnly, packagesCrud.create);
router.put('/admin/packages/:id', adminOnly, packagesCrud.update);
router.delete('/admin/packages/:id', adminOnly, packagesCrud.remove);
router.post('/admin/gifts', adminOnly, giftsCrud.create);
router.put('/admin/gifts/:id', adminOnly, giftsCrud.update);
router.delete('/admin/gifts/:id', adminOnly, giftsCrud.remove);

// Admin list endpoints (masked payout accounts) for history tabs.
function adminList(delegate, json, statuses) {
  return asyncHandler(async (req, res) => {
    const db = getDb();
    const status = cleanString(req.query.status, 30);
    const where = statuses.includes(status) ? { status } : {};
    const rows = await db[delegate].findMany({ where, orderBy: [{ created_at: 'desc' }], take: 100 });
    const users = await userSummaries(db, rows.flatMap((r) => [r.user_id, r.subscriber_id, r.creator_id]));
    return res.json({
      items: rows.map((r) => json(r, users)),
      total: rows.length,
    });
  });
}
router.get('/admin/topups', adminOnly, adminList('coinTopup',
  (t, users) => topupJson(t, users.get(t.user_id) || null),
  ['pending', 'approved', 'rejected']));
router.get('/admin/subscriptions', adminOnly, adminList('creatorSubscription',
  (s, users) => subscriptionJson(s, {
    subscriber: users.get(s.subscriber_id) || null,
    creator: users.get(s.creator_id) || null,
  }),
  ['pending', 'active', 'expired', 'cancelled', 'rejected']));
router.get('/admin/payouts', adminOnly, adminList('payout',
  (p, users) => payoutJson(p, { masked: true, user: users.get(p.user_id) || null }),
  ['pending', 'approved', 'paid', 'rejected']));

// ---------------------------------------------------------------- admin reviews
// All approvals are idempotent: the status transition is a conditional
// updateMany inside the same transaction as the ledger credit, so a
// double-tap / retry can never credit twice. Repeating a completed
// decision returns the current row; the opposite decision is a 409.
async function reviewTopup(req, res, decision) {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid top-up id');
  const row = await db.coinTopup.findUnique({ where: { id } });
  if (!row) return fail(res, 404, 'not_found', 'Top-up not found');
  if (row.status === decision) return res.json(topupJson(row));
  if (row.status !== 'pending') return fail(res, 409, 'already_reviewed', `This top-up was already ${row.status}`);
  let updated;
  try {
    updated = await db.$transaction(async (tx) => {
      const claimed = await tx.coinTopup.updateMany({
        where: { id, status: 'pending' },
        data: { status: decision, reviewed_by: req.user.id, reviewed_at: new Date() },
      });
      if (claimed.count === 0) throw new M.MonetizationError(409, 'ALREADY_REVIEWED', 'This top-up was already reviewed');
      if (decision === 'approved') {
        await M.applyLedger(tx, {
          userId: row.user_id, kind: 'topup', coinsDelta: row.coins,
          refType: 'coin_topup', refId: id, idempotencyKey: `topup:${id}:credit`,
        });
      }
      return tx.coinTopup.findUnique({ where: { id } });
    });
  } catch (e) { return handleMoneyError(res, e); }
  await M.audit(db, req.user.id, `admin.monetization.topup.${decision}`, { topupId: id, targetUserId: row.user_id }, req.ip);
  await M.notifyUser({
    recipientId: row.user_id, actorId: req.user.id,
    type: decision === 'approved' ? 'monetization_topup_approved' : 'monetization_topup_rejected',
    entityId: row.user_id,
    body: decision === 'approved'
      ? `approved your coin top-up — ${row.coins} coins were added to your wallet`
      : 'reviewed your coin top-up — it was not approved. Check the transaction number and try again',
  });
  return res.json(topupJson(updated));
}
router.post('/admin/topups/:id/approve', adminOnly, asyncHandler((req, res) => reviewTopup(req, res, 'approved')));
router.post('/admin/topups/:id/reject', adminOnly, asyncHandler((req, res) => reviewTopup(req, res, 'rejected')));

async function reviewSubscription(req, res, decision) {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid subscription id');
  const row = await db.creatorSubscription.findUnique({ where: { id } });
  if (!row) return fail(res, 404, 'not_found', 'Subscription not found');
  const targetStatus = decision === 'approved' ? 'active' : 'rejected';
  if (row.status === targetStatus || (decision === 'approved' && ['cancelled', 'expired'].includes(row.status))) {
    return res.json(subscriptionJson(row));
  }
  if (row.status !== 'pending') return fail(res, 409, 'already_reviewed', `This subscription was already ${row.status}`);
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  let updated;
  try {
    updated = await db.$transaction(async (tx) => {
      const claimed = await tx.creatorSubscription.updateMany({
        where: { id, status: 'pending' },
        data: decision === 'approved'
          ? { status: 'active', starts_at: now, expires_at: expires, reviewed_by: req.user.id, reviewed_at: now }
          : { status: 'rejected', reviewed_by: req.user.id, reviewed_at: now },
      });
      if (claimed.count === 0) throw new M.MonetizationError(409, 'ALREADY_REVIEWED', 'This subscription was already reviewed');
      if (decision === 'approved') {
        await M.applyLedger(tx, {
          userId: row.creator_id, kind: 'subscription', earningsDelta: row.creator_earnings_piastres,
          refType: 'creator_subscription', refId: id, idempotencyKey: `subscription:${id}:credit`,
          meta: { subscriber_id: row.subscriber_id, tier_name: row.tier_name },
        });
      }
      return tx.creatorSubscription.findUnique({ where: { id } });
    });
  } catch (e) { return handleMoneyError(res, e); }
  await M.audit(db, req.user.id, `admin.monetization.subscription.${decision}`, { subscriptionId: id, subscriberId: row.subscriber_id, creatorId: row.creator_id }, req.ip);
  await M.notifyUser({
    recipientId: row.subscriber_id, actorId: req.user.id,
    type: decision === 'approved' ? 'monetization_subscription_approved' : 'monetization_subscription_rejected',
    entityId: row.creator_id,
    body: decision === 'approved'
      ? 'approved your subscription — subscriber-only posts are now unlocked for 30 days'
      : 'reviewed your subscription payment — it was not approved. Check the transaction number and try again',
  });
  if (decision === 'approved') {
    await M.notifyUser({
      recipientId: row.creator_id, actorId: row.subscriber_id,
      type: 'monetization_new_subscriber', entityId: row.subscriber_id,
      body: `subscribed to your ${row.tier_name || 'creator'} tier`,
    });
  }
  return res.json(subscriptionJson(updated));
}
router.post('/admin/subscriptions/:id/approve', adminOnly, asyncHandler((req, res) => reviewSubscription(req, res, 'approved')));
router.post('/admin/subscriptions/:id/reject', adminOnly, asyncHandler((req, res) => reviewSubscription(req, res, 'rejected')));

async function reviewPayout(req, res, action) {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid payout id');
  const row = await db.payout.findUnique({ where: { id } });
  if (!row) return fail(res, 404, 'not_found', 'Payout not found');
  const note = cleanString(req.body?.note, 500) || row.note;
  // Idempotent repeats of a completed decision.
  if ((action === 'approve' && row.status === 'approved')
    || (action === 'paid' && row.status === 'paid')
    || (action === 'reject' && row.status === 'rejected')) {
    return res.json(payoutJson(row, { masked: true }));
  }
  const allowedFrom = {
    approve: ['pending'],
    paid: ['approved'],
    reject: ['pending', 'approved'],
  }[action];
  if (!allowedFrom.includes(row.status)) {
    return fail(res, 409, 'invalid_transition',
      action === 'paid' && row.status === 'pending'
        ? 'Approve this payout before marking it paid'
        : `This payout is ${row.status} and cannot be ${action === 'paid' ? 'marked paid' : `${action}d`}`);
  }
  const targetStatus = { approve: 'approved', paid: 'paid', reject: 'rejected' }[action];
  let updated;
  try {
    updated = await db.$transaction(async (tx) => {
      const claimed = await tx.payout.updateMany({
        where: { id, status: { in: allowedFrom } },
        data: { status: targetStatus, reviewed_by: req.user.id, reviewed_at: new Date(), note },
      });
      if (claimed.count === 0) throw new M.MonetizationError(409, 'ALREADY_REVIEWED', 'This payout was already reviewed');
      if (action === 'paid') {
        await M.applyLedger(tx, {
          userId: row.user_id, kind: 'payout_paid', heldDelta: -row.amount_piastres,
          refType: 'payout', refId: id, idempotencyKey: `payout:${id}:paid`,
        });
      } else if (action === 'reject') {
        // Refund the hold back to available earnings.
        await M.applyLedger(tx, {
          userId: row.user_id, kind: 'payout_refund',
          earningsDelta: row.amount_piastres, heldDelta: -row.amount_piastres,
          refType: 'payout', refId: id, idempotencyKey: `payout:${id}:refund`,
        });
      }
      return tx.payout.findUnique({ where: { id } });
    });
  } catch (e) { return handleMoneyError(res, e); }
  await M.audit(db, req.user.id, `admin.monetization.payout.${action}`, { payoutId: id, targetUserId: row.user_id }, req.ip);
  const bodies = {
    approve: `approved your payout of ${egp(row.amount_piastres)} EGP — it will be sent soon`,
    paid: `sent your payout of ${egp(row.amount_piastres)} EGP`,
    reject: `reviewed your payout of ${egp(row.amount_piastres)} EGP — it was not approved and the amount returned to your earnings`,
  };
  await M.notifyUser({
    recipientId: row.user_id, actorId: req.user.id,
    type: `monetization_payout_${targetStatus}`, entityId: row.user_id, body: bodies[action],
  });
  return res.json(payoutJson(updated, { masked: true }));
}
router.post('/admin/payouts/:id/approve', adminOnly, asyncHandler((req, res) => reviewPayout(req, res, 'approve')));
router.post('/admin/payouts/:id/paid', adminOnly, asyncHandler((req, res) => reviewPayout(req, res, 'paid')));
router.post('/admin/payouts/:id/reject', adminOnly, asyncHandler((req, res) => reviewPayout(req, res, 'reject')));

// Full account number: super_admin only, every reveal is audited.
router.get('/admin/payouts/:id/reveal', superAdminOnly, asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id);
  if (!id) return fail(res, 400, 'validation_error', 'Invalid payout id');
  const row = await db.payout.findUnique({ where: { id } });
  if (!row) return fail(res, 404, 'not_found', 'Payout not found');
  await db.auditLog.create({
    data: {
      user_id: req.user.id,
      action: 'admin.monetization.payout.reveal',
      details: JSON.stringify({ payoutId: id, targetUserId: row.user_id }),
      ip: req.ip || null,
    },
  });
  const users = await userSummaries(db, [row.user_id]);
  return res.json(payoutJson(row, { user: users.get(row.user_id) || null }));
}));

module.exports = router;
module.exports.router = router;
