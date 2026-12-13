import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';

// Creator monetization: coins/gifts, view rewards, paid subscriptions,
// payouts. Same isolated PostgreSQL test database + registration pattern
// as tests/api.test.js (local dev credentials only).
process.env.DATABASE_URL = 'postgresql://social:f09661f1ea9565388a0dbd3d4b97ef43@localhost:5432/social_platform_test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.NODE_ENV = 'test';

let app;
let db;
const users = {};

beforeAll(async () => {
  const { resetDatabaseForTests } = await import('../server/src/db/migrate.js');
  await resetDatabaseForTests();
  const { createApp } = await import('../server/src/app.js');
  app = createApp();
  db = (await import('../server/src/db/prisma.js')).default;
});

afterAll(async () => {
  if (db) await db.$disconnect();
});

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function register(username, email, password) {
  const seen = [];
  const orig = console.log;
  console.log = (...args) => { seen.push(args.map(String).join(' ')); };
  let res;
  try {
    res = await request(app).post('/api/auth/register').send({ username, email, password });
  } finally {
    console.log = orig;
  }
  expect(res.status).toBe(201);
  const m = seen.join('\n').match(/verification code is:\s*(\d{6})/i);
  expect(m).toBeTruthy();
  const verified = await request(app)
    .post('/api/auth/verify-email-code')
    .send({ email, code: m[1] });
  expect(verified.status).toBe(200);
  return { token: verified.body.accessToken, id: res.body.user.id };
}

async function monetization(token) {
  const res = await request(app).get('/api/monetization').set(auth(token));
  expect(res.status).toBe(200);
  return res.body;
}

describe('creator monetization', () => {
  it('registers admin, creator, fan and viewer; promotes admins via db', async () => {
    users.admin = await register('monadmin', 'monadmin@test.local', 'Admin123!');
    users.mod = await register('monmod', 'monmod@test.local', 'Mod12345!');
    users.creator = await register('creator1', 'creator1@test.local', 'Creator1!');
    users.fan = await register('fan1', 'fan1@test.local', 'Fan12345!');
    users.viewer = await register('viewer1', 'viewer1@test.local', 'Viewer12!');
    await db.user.update({ where: { id: users.admin.id }, data: { role: 'super_admin' } });
    await db.user.update({ where: { id: users.mod.id }, data: { role: 'admin' } });
  });

  it('GET /monetization seeds default packages/gifts and shows defaults', async () => {
    const body = await monetization(users.fan.token);
    expect(body.wallet.coins).toBe(0);
    expect(body.packages.map((p) => [p.coins, p.price_egp])).toEqual([
      [100, 50], [550, 250], [1200, 500], [3000, 1000],
    ]);
    expect(body.gifts.map((g) => [g.name, g.coins])).toEqual([
      ['Rose', 10], ['Heart', 50], ['Star', 100], ['Crown', 500], ['Galaxy', 1000],
    ]);
    expect(body.settings.platform_cut_percent).toBe(30);
    expect(body.settings.coin_value_piastres).toBe(50);
    expect(body.settings.view_rate_piastres_per_1000).toBe(2000);
    expect(body.settings.min_payout_piastres).toBe(10000);
    expect(body.settings.eligibility_followers).toBe(100);
    expect(body.settings.eligibility_total_views).toBe(1000);
    expect(body.payment_instructions).toBeTruthy();
    users.packageId = body.packages[0].id;
    users.roseId = body.gifts[0].id;
    users.galaxyId = body.gifts[4].id;
  });

  it('topup stays pending (no fake credit) until admin approves; approval is idempotent', async () => {
    const created = await request(app)
      .post('/api/monetization/topups')
      .set(auth(users.fan.token))
      .send({ package_id: users.packageId, txn_ref: 'TXN-TOPUP-1', idempotency_key: 'topup-key-1' });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('pending');
    users.topupId = created.body.id;
    expect((await monetization(users.fan.token)).wallet.coins).toBe(0);

    // Non-admin cannot approve or see the admin finance view.
    const forbidden = await request(app)
      .post(`/api/monetization/admin/topups/${users.topupId}/approve`)
      .set(auth(users.fan.token));
    expect(forbidden.status).toBe(403);
    expect((await request(app).get('/api/monetization/admin').set(auth(users.fan.token))).status).toBe(403);

    const approved = await request(app)
      .post(`/api/monetization/admin/topups/${users.topupId}/approve`)
      .set(auth(users.admin.token));
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('approved');
    expect((await monetization(users.fan.token)).wallet.coins).toBe(100);

    const again = await request(app)
      .post(`/api/monetization/admin/topups/${users.topupId}/approve`)
      .set(auth(users.admin.token));
    expect(again.status).toBe(200);
    expect((await monetization(users.fan.token)).wallet.coins).toBe(100);

    const rejectApproved = await request(app)
      .post(`/api/monetization/admin/topups/${users.topupId}/reject`)
      .set(auth(users.admin.token));
    expect(rejectApproved.status).toBe(409);
  });

  it('gift debits coins and credits creator earnings minus the 30% cut; idempotent; no self-gift; insufficient coins', async () => {
    const sent = await request(app)
      .post('/api/monetization/gifts/send')
      .set(auth(users.fan.token))
      .send({ gift_id: users.roseId, creator_id: users.creator.id, idempotency_key: 'gift-key-1' });
    expect(sent.status).toBe(201);
    // 10 coins * 50 piasters = 500 gross; 30% cut = 150; creator = 350.
    expect(sent.body.creator_earnings_piastres).toBe(350);
    expect(sent.body.platform_cut_piastres).toBe(150);
    expect(sent.body.wallet.coins).toBe(90);
    expect((await monetization(users.creator.token)).wallet.earnings_piastres).toBe(350);

    const dupe = await request(app)
      .post('/api/monetization/gifts/send')
      .set(auth(users.fan.token))
      .send({ gift_id: users.roseId, creator_id: users.creator.id, idempotency_key: 'gift-key-1' });
    expect(dupe.status).toBe(200);
    expect(dupe.body.duplicate).toBe(true);
    expect(dupe.body.wallet.coins).toBe(90);
    expect((await monetization(users.creator.token)).wallet.earnings_piastres).toBe(350);

    const self = await request(app)
      .post('/api/monetization/gifts/send')
      .set(auth(users.fan.token))
      .send({ gift_id: users.roseId, creator_id: users.fan.id, idempotency_key: 'gift-self' });
    expect(self.status).toBe(400);

    const tooBig = await request(app)
      .post('/api/monetization/gifts/send')
      .set(auth(users.fan.token))
      .send({ gift_id: users.galaxyId, creator_id: users.creator.id, idempotency_key: 'gift-galaxy' });
    expect(tooBig.status).toBe(402);
    expect(tooBig.body.error.code).toBe('INSUFFICIENT_COINS');
    expect((await monetization(users.fan.token)).wallet.coins).toBe(90);
  });

  it('program enrollment is eligibility-gated, then qualified views accrue rewards once per viewer/post/day', async () => {
    const denied = await request(app)
      .post('/api/monetization/program/enroll')
      .set(auth(users.creator.token));
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('NOT_ELIGIBLE');
    expect(denied.body.eligibility.required_followers).toBe(100);

    // Admin lowers the bar; fan follows; creator's post has views.
    const settings = await request(app)
      .put('/api/monetization/admin/settings')
      .set(auth(users.admin.token))
      .send({ eligibility_followers: 1, eligibility_total_views: 10 });
    expect(settings.status).toBe(200);
    const badSettings = await request(app)
      .put('/api/monetization/admin/settings')
      .set(auth(users.admin.token))
      .send({ platform_cut_percent: 200 });
    expect(badSettings.status).toBe(400);

    await request(app).post(`/api/users/${users.creator.id}/follow`).set(auth(users.fan.token));
    const post = await request(app)
      .post('/api/posts')
      .set(auth(users.creator.token))
      .field('caption', 'Creator public post')
      .field('visibility', 'public');
    expect(post.status).toBe(201);
    users.publicPostId = post.body.id;
    await db.post.update({ where: { id: users.publicPostId }, data: { view_count: 20 } });

    const enrolled = await request(app)
      .post('/api/monetization/program/enroll')
      .set(auth(users.creator.token));
    expect(enrolled.status).toBe(201);
    expect(enrolled.body.program.status).toBe('active');

    const selfView = await request(app)
      .post('/api/monetization/views')
      .set(auth(users.creator.token))
      .send({ post_id: users.publicPostId, watch_seconds: 30 });
    expect(selfView.body).toMatchObject({ qualified: false, reason: 'self_view' });

    const short = await request(app)
      .post('/api/monetization/views')
      .set(auth(users.fan.token))
      .send({ post_id: users.publicPostId, watch_seconds: 2 });
    expect(short.body).toMatchObject({ qualified: false, reason: 'insufficient_watch' });

    const qualified = await request(app)
      .post('/api/monetization/views')
      .set(auth(users.fan.token))
      .send({ post_id: users.publicPostId, watch_seconds: 10 });
    expect(qualified.body.qualified).toBe(true);
    // 2000 piasters / 1000 views = 2 piasters for this view.
    expect(qualified.body.transferred_piastres).toBe(2);

    const dupe = await request(app)
      .post('/api/monetization/views')
      .set(auth(users.fan.token))
      .send({ post_id: users.publicPostId, watch_seconds: 10 });
    expect(dupe.body).toMatchObject({ qualified: false, reason: 'already_counted_today' });

    const creatorBody = await monetization(users.creator.token);
    expect(creatorBody.wallet.earnings_piastres).toBe(352);
    expect(creatorBody.creator_stats.qualified_views).toBe(1);
    expect(creatorBody.creator_stats.view_earnings_piastres).toBe(2);
    expect(creatorBody.creator_stats.gift_earnings_piastres).toBe(350);
  });

  it('paid subscription unlocks subscriber-only posts only after admin approval', async () => {
    const tier = await request(app)
      .post('/api/monetization/tiers')
      .set(auth(users.creator.token))
      .send({ name: 'Supporter', price_egp: 50, perks: 'Subscriber-only posts' });
    expect(tier.status).toBe(201);
    users.tierId = tier.body.id;

    const secret = await request(app)
      .post('/api/posts')
      .set(auth(users.creator.token))
      .field('caption', 'For subscribers only')
      .field('visibility', 'subscribers');
    expect(secret.status).toBe(201);
    expect(secret.body.visibility).toBe('subscribers');
    users.secretPostId = secret.body.id;

    // Non-subscriber: direct fetch forbidden, absent from feed + profile.
    expect((await request(app).get(`/api/posts/${users.secretPostId}`).set(auth(users.viewer.token))).status).toBe(403);
    expect((await request(app).get(`/api/posts/${users.secretPostId}`).set(auth(users.fan.token))).status).toBe(403);
    const viewerFeed = await request(app).get('/api/posts/feed').set(auth(users.viewer.token));
    expect(viewerFeed.body.items.map((p) => p.id)).not.toContain(users.secretPostId);
    const viewerProfile = await request(app).get(`/api/users/${users.creator.id}/posts`).set(auth(users.viewer.token));
    expect(viewerProfile.body.items.map((p) => p.id)).not.toContain(users.secretPostId);
    // Author can always see it.
    expect((await request(app).get(`/api/posts/${users.secretPostId}`).set(auth(users.creator.token))).status).toBe(200);

    const sub = await request(app)
      .post('/api/monetization/subscribe')
      .set(auth(users.fan.token))
      .send({ tier_id: users.tierId, txn_ref: 'TXN-SUB-1' });
    expect(sub.status).toBe(201);
    expect(sub.body.status).toBe('pending');
    users.subscriptionId = sub.body.id;
    // Still locked while pending; no earnings credited yet.
    expect((await request(app).get(`/api/posts/${users.secretPostId}`).set(auth(users.fan.token))).status).toBe(403);
    expect((await monetization(users.creator.token)).wallet.earnings_piastres).toBe(352);

    const approved = await request(app)
      .post(`/api/monetization/admin/subscriptions/${users.subscriptionId}/approve`)
      .set(auth(users.admin.token));
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('active');
    expect(approved.body.expires_at).toBeTruthy();
    // 50 EGP = 5000 piasters; creator keeps 70% = 3500.
    expect((await monetization(users.creator.token)).wallet.earnings_piastres).toBe(352 + 3500);

    const again = await request(app)
      .post(`/api/monetization/admin/subscriptions/${users.subscriptionId}/approve`)
      .set(auth(users.admin.token));
    expect(again.status).toBe(200);
    expect((await monetization(users.creator.token)).wallet.earnings_piastres).toBe(3852);

    // Subscriber can view; non-subscriber still cannot.
    const fanView = await request(app).get(`/api/posts/${users.secretPostId}`).set(auth(users.fan.token));
    expect(fanView.status).toBe(200);
    expect(fanView.body.caption).toBe('For subscribers only');
    expect((await request(app).get(`/api/posts/${users.secretPostId}`).set(auth(users.viewer.token))).status).toBe(403);
    const fanFeed = await request(app).get('/api/posts/feed').set(auth(users.fan.token));
    expect(fanFeed.body.items.map((p) => p.id)).toContain(users.secretPostId);
    const fanProfile = await request(app).get(`/api/users/${users.creator.id}/posts`).set(auth(users.fan.token));
    expect(fanProfile.body.items.map((p) => p.id)).toContain(users.secretPostId);

    const creatorPage = await request(app)
      .get(`/api/monetization/creators/${users.creator.id}`)
      .set(auth(users.fan.token));
    expect(creatorPage.body.is_subscribed).toBe(true);
    expect(creatorPage.body.tiers).toHaveLength(1);
    expect(creatorPage.body.top_supporters[0].user.id).toBe(users.fan.id);

    const subscribers = await request(app).get('/api/monetization/subscribers').set(auth(users.creator.token));
    expect(subscribers.body.total).toBe(1);
    expect(subscribers.body.items[0].subscriber.id).toBe(users.fan.id);
  });

  it('payout holds funds, reject refunds, approve+paid settles; account masked, reveal is super_admin-only', async () => {
    // Default minimum is 100 EGP; creator has 38.52 EGP.
    const belowMin = await request(app)
      .post('/api/monetization/payouts')
      .set(auth(users.creator.token))
      .send({ amount_egp: 30, method: 'vodafone_cash', account_number: '01001234567', account_name: 'Creator One' });
    expect(belowMin.status).toBe(400);
    expect(belowMin.body.error.code).toBe('BELOW_MINIMUM_PAYOUT');

    await request(app)
      .put('/api/monetization/admin/settings')
      .set(auth(users.admin.token))
      .send({ min_payout_piastres: 1000 });

    const created = await request(app)
      .post('/api/monetization/payouts')
      .set(auth(users.creator.token))
      .send({ amount_egp: 30, method: 'vodafone_cash', account_number: '01001234567', account_name: 'Creator One' });
    expect(created.status).toBe(201);
    expect(created.body.wallet.earnings_piastres).toBe(852);
    expect(created.body.wallet.held_piastres).toBe(3000);
    users.payoutId = created.body.payout.id;

    // Cannot pay before approval.
    const earlyPaid = await request(app)
      .post(`/api/monetization/admin/payouts/${users.payoutId}/paid`)
      .set(auth(users.admin.token));
    expect(earlyPaid.status).toBe(409);

    // Masked in admin lists.
    const adminView = await request(app).get('/api/monetization/admin').set(auth(users.admin.token));
    expect(adminView.status).toBe(200);
    const queued = adminView.body.pending.payouts.find((p) => p.id === users.payoutId);
    expect(queued.account_number).toBe('••••4567');
    expect(JSON.stringify(adminView.body)).not.toContain('01001234567');

    // Reveal: plain admin forbidden, super_admin allowed + audited.
    expect((await request(app)
      .get(`/api/monetization/admin/payouts/${users.payoutId}/reveal`)
      .set(auth(users.mod.token))).status).toBe(403);
    const revealed = await request(app)
      .get(`/api/monetization/admin/payouts/${users.payoutId}/reveal`)
      .set(auth(users.admin.token));
    expect(revealed.status).toBe(200);
    expect(revealed.body.account_number).toBe('01001234567');
    const auditRow = await db.auditLog.findFirst({
      where: { action: 'admin.monetization.payout.reveal', user_id: users.admin.id },
    });
    expect(auditRow).toBeTruthy();

    // Reject refunds the hold.
    const rejected = await request(app)
      .post(`/api/monetization/admin/payouts/${users.payoutId}/reject`)
      .set(auth(users.admin.token))
      .send({ note: 'Wrong number' });
    expect(rejected.status).toBe(200);
    let wallet = (await monetization(users.creator.token)).wallet;
    expect(wallet.earnings_piastres).toBe(3852);
    expect(wallet.held_piastres).toBe(0);

    // New payout: approve then paid.
    const second = await request(app)
      .post('/api/monetization/payouts')
      .set(auth(users.creator.token))
      .send({ amount_egp: 30, method: 'instapay', account_number: '01001234567', account_name: 'Creator One' });
    expect(second.status).toBe(201);
    const payout2 = second.body.payout.id;
    expect((await request(app)
      .post(`/api/monetization/admin/payouts/${payout2}/approve`)
      .set(auth(users.admin.token))).status).toBe(200);
    expect((await request(app)
      .post(`/api/monetization/admin/payouts/${payout2}/paid`)
      .set(auth(users.admin.token))).status).toBe(200);
    // Idempotent repeat.
    expect((await request(app)
      .post(`/api/monetization/admin/payouts/${payout2}/paid`)
      .set(auth(users.admin.token))).status).toBe(200);
    wallet = (await monetization(users.creator.token)).wallet;
    expect(wallet.earnings_piastres).toBe(852);
    expect(wallet.held_piastres).toBe(0);
  });

  it('admin finance summary + 14d chart; cancelled subscription keeps access until expiry', async () => {
    const adminView = await request(app).get('/api/monetization/admin').set(auth(users.admin.token));
    expect(adminView.status).toBe(200);
    const s = adminView.body.summary;
    expect(s.topup_revenue_piastres).toBe(5000);
    expect(s.subscription_revenue_piastres).toBe(5000);
    expect(s.gift_platform_cut_piastres).toBe(150);
    expect(s.total_revenue_piastres).toBe(10150);
    expect(s.view_rewards_piastres).toBe(2);
    expect(s.payouts_paid_piastres).toBe(3000);
    expect(s.active_subscriptions).toBe(1);
    expect(adminView.body.chart_14d).toHaveLength(14);
    expect(adminView.body.settings.monthly_view_pool_cap_piastres).toBe(500000);

    const cancelled = await request(app)
      .post(`/api/monetization/subscriptions/${users.subscriptionId}/cancel`)
      .set(auth(users.fan.token));
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    expect(cancelled.body.expires_at).toBeTruthy();
    // Access continues until expiry.
    expect((await request(app).get(`/api/posts/${users.secretPostId}`).set(auth(users.fan.token))).status).toBe(200);
  });
});
