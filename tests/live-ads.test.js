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

import http from 'node:http';
import { createRequire } from 'node:module';

// TikTok-style LIVE + Ads backend: live create/join/chat/moderation/
// guest/end, gift during live, ad campaign approval/impression charge/
// creator share/frequency cap, boost_live coin spend. Same isolated
// PostgreSQL test database + registration pattern as monetization.test.js.
const requireCjs = createRequire(import.meta.url);
const { io: ioClient } = requireCjs('../server/node_modules/socket.io-client');

let server;
let port;
const state = {};

beforeAll(async () => {
  const { resetDatabaseForTests } = await import('../server/src/db/migrate.js');
  await resetDatabaseForTests();
  const { createApp } = await import('../server/src/app.js');
  app = createApp();
  db = (await import('../server/src/db/prisma.js')).default;
  const { initSocket } = await import('../server/src/socket.js');
  server = http.createServer(app);
  initSocket(server);
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
}, 60000);

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r));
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

async function topupAndApprove(user, txn) {
  const body = await monetization(user.token);
  const created = await request(app)
    .post('/api/monetization/topups')
    .set(auth(user.token))
    .send({ package_id: body.packages[0].id, txn_ref: txn, idempotency_key: `key-${txn}` });
  expect(created.status).toBe(201);
  const approved = await request(app)
    .post(`/api/monetization/admin/topups/${created.body.id}/approve`)
    .set(auth(users.admin.token));
  expect(approved.status).toBe(200);
  return body;
}

const waitFor = (socket, event, timeoutMs = 8000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
  socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
});
const emitAck = (socket, event, data) => new Promise((resolve) => {
  socket.emit(event, data, (res) => resolve(res));
});

describe('live + ads', () => {
  it('registers admin, host, viewers, advertiser, context creator', async () => {
    users.admin = await register('liveadmin', 'liveadmin@test.local', 'Admin123!');
    users.host = await register('livehost', 'livehost@test.local', 'Host1234!');
    users.viewer = await register('liveviewer', 'liveviewer@test.local', 'Viewer12!');
    users.viewer2 = await register('liveviewer2', 'liveviewer2@test.local', 'Viewer12!');
    users.advertiser = await register('advertiser1', 'advertiser1@test.local', 'Advert12!');
    users.creator = await register('ctxcreator', 'ctxcreator@test.local', 'Creator1!');
    await db.user.update({ where: { id: users.admin.id }, data: { role: 'super_admin' } });
    // Viewer follows the host before the stream starts (live_started notify).
    const follow = await request(app)
      .post(`/api/users/${users.host.id}/follow`)
      .set(auth(users.viewer.token));
    expect([200, 201]).toContain(follow.status);
  }, 60000);

  it('host creates+starts a live; one active per host; followers notified; discovery lists it', async () => {
    const created = await request(app)
      .post('/api/live')
      .set(auth(users.host.token))
      .send({ title: 'Nursing basics live', category: 'education', tags: ['nursing', 'live'] });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('live');
    expect(created.body.host_id).toBe(users.host.id);
    expect(created.body.tags).toEqual(['nursing', 'live']);
    state.liveId = created.body.id;

    const again = await request(app)
      .post('/api/live')
      .set(auth(users.host.token))
      .send({ title: 'Second stream' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_LIVE');

    const notif = await db.notification.findFirst({
      where: { user_id: users.viewer.id, type: 'live_started', entity_id: state.liveId },
    });
    expect(notif).toBeTruthy();

    const discovery = await request(app).get('/api/live').set(auth(users.viewer.token));
    expect(discovery.status).toBe(200);
    expect(discovery.body.live.map((l) => l.id)).toContain(state.liveId);
    expect(discovery.body.live[0].host.username).toBe('livehost');
  });

  it('viewers join, counts and peak update; like increments', async () => {
    const join1 = await request(app)
      .post(`/api/live/${state.liveId}/join`).set(auth(users.viewer.token));
    expect(join1.status).toBe(200);
    expect(join1.body.viewer_count).toBe(1);
    const joinAgain = await request(app)
      .post(`/api/live/${state.liveId}/join`).set(auth(users.viewer.token));
    expect(joinAgain.body.already_joined).toBe(true);
    expect(joinAgain.body.viewer_count).toBe(1);
    const join2 = await request(app)
      .post(`/api/live/${state.liveId}/join`).set(auth(users.viewer2.token));
    expect(join2.body.viewer_count).toBe(2);

    const like = await request(app)
      .post(`/api/live/${state.liveId}/like`).set(auth(users.viewer.token));
    expect(like.body.likes_count).toBe(1);

    const detail = await request(app)
      .get(`/api/live/${state.liveId}`).set(auth(users.viewer.token));
    expect(detail.body.viewer_count).toBe(2);
    expect(detail.body.peak_viewers).toBe(2);
    expect(detail.body.total_joins).toBe(2);
    expect(detail.body.is_following_host).toBe(true);
  });

  it('chat works; slow mode blocks rapid messages; mute blocks chat; non-host cannot moderate', async () => {
    const chat = await request(app)
      .post(`/api/live/${state.liveId}/chat`)
      .set(auth(users.viewer.token)).send({ body: 'Hello host' });
    expect(chat.status).toBe(201);
    expect(chat.body.message.body).toBe('Hello host');

    const slow = await request(app)
      .post(`/api/live/${state.liveId}/moderate`)
      .set(auth(users.host.token)).send({ action: 'slowmode', slow_mode_sec: 60 });
    expect(slow.status).toBe(200);
    const rapid = await request(app)
      .post(`/api/live/${state.liveId}/chat`)
      .set(auth(users.viewer.token)).send({ body: 'too fast' });
    expect(rapid.status).toBe(429);
    expect(rapid.body.error.code).toBe('SLOW_MODE');
    // Host is exempt from slow mode.
    const hostChat = await request(app)
      .post(`/api/live/${state.liveId}/chat`)
      .set(auth(users.host.token)).send({ body: 'Welcome everyone' });
    expect(hostChat.status).toBe(201);
    await request(app)
      .post(`/api/live/${state.liveId}/moderate`)
      .set(auth(users.host.token)).send({ action: 'slowmode', slow_mode_sec: 0 });

    const forbidden = await request(app)
      .post(`/api/live/${state.liveId}/moderate`)
      .set(auth(users.viewer.token))
      .send({ action: 'mute', user_id: users.viewer2.id });
    expect(forbidden.status).toBe(403);

    const mute = await request(app)
      .post(`/api/live/${state.liveId}/moderate`)
      .set(auth(users.host.token))
      .send({ action: 'mute', user_id: users.viewer2.id, duration_minutes: 10 });
    expect(mute.status).toBe(201);
    const mutedChat = await request(app)
      .post(`/api/live/${state.liveId}/chat`)
      .set(auth(users.viewer2.token)).send({ body: 'can I talk?' });
    expect(mutedChat.status).toBe(403);
    expect(mutedChat.body.error.code).toBe('LIVE_MUTED');

    const unmute = await request(app)
      .post(`/api/live/${state.liveId}/moderate`)
      .set(auth(users.host.token))
      .send({ action: 'unmute', user_id: users.viewer2.id });
    expect(unmute.status).toBe(200);
    const chat2 = await request(app)
      .post(`/api/live/${state.liveId}/chat`)
      .set(auth(users.viewer2.token)).send({ body: 'thanks' });
    expect(chat2.status).toBe(201);

    const pin = await request(app)
      .post(`/api/live/${state.liveId}/moderate`)
      .set(auth(users.host.token))
      .send({ action: 'pin', message: 'Ask your questions' });
    expect(pin.body.pinned_message).toBe('Ask your questions');
    const list = await request(app)
      .get(`/api/live/${state.liveId}/chat`).set(auth(users.viewer.token));
    expect(list.body.pinned_message).toBe('Ask your questions');
    expect(list.body.items.length).toBeGreaterThanOrEqual(3);
  });

  it('guest request -> host accept -> guest on stage -> host ends guest', async () => {
    const reqGuest = await request(app)
      .post(`/api/live/${state.liveId}/guest-request`).set(auth(users.viewer.token));
    expect(reqGuest.status).toBe(201);
    expect(reqGuest.body.guest_request.status).toBe('pending');

    const hostView = await request(app)
      .get(`/api/live/${state.liveId}`).set(auth(users.host.token));
    expect(hostView.body.guest_requests.map((g) => g.user_id)).toContain(users.viewer.id);

    const accept = await request(app)
      .post(`/api/live/${state.liveId}/guest/${users.viewer.id}/accept`)
      .set(auth(users.host.token));
    expect(accept.status).toBe(200);
    expect(accept.body.guest_request.status).toBe('accepted');
    const detail = await request(app)
      .get(`/api/live/${state.liveId}`).set(auth(users.viewer2.token));
    expect(detail.body.guests.map((g) => g.user_id)).toContain(users.viewer.id);

    const end = await request(app)
      .post(`/api/live/${state.liveId}/guest/${users.viewer.id}/end`)
      .set(auth(users.host.token));
    expect(end.body.guest_request.status).toBe('ended');
    const after = await request(app)
      .get(`/api/live/${state.liveId}`).set(auth(users.viewer2.token));
    expect(after.body.guests).toHaveLength(0);
  });

  it('socket: join ack, host viewer-joined, signal relay, live:full at cap, disconnect cleanup', async () => {
    const url = `http://127.0.0.1:${port}`;
    const hostSocket = ioClient(url, { auth: { token: users.host.token }, transports: ['websocket'] });
    const viewerSocket = ioClient(url, { auth: { token: users.viewer.token }, transports: ['websocket'] });
    try {
      await Promise.all([waitFor(hostSocket, 'connect'), waitFor(viewerSocket, 'connect')]);
      const hostJoin = await emitAck(hostSocket, 'live:join', { liveId: state.liveId });
      expect(hostJoin.ok).toBe(true);
      expect(hostJoin.role).toBe('host');

      const joinedPromise = waitFor(hostSocket, 'live:viewer-joined');
      const viewerJoin = await emitAck(viewerSocket, 'live:join', { liveId: state.liveId });
      expect(viewerJoin.ok).toBe(true);
      expect(viewerJoin.viewerCount).toBe(2);
      const joined = await joinedPromise;
      expect(joined.userId).toBe(users.viewer.id);

      const signalPromise = waitFor(viewerSocket, 'live:signal');
      const relay = await emitAck(hostSocket, 'live:signal', {
        liveId: state.liveId, toUserId: users.viewer.id, data: { type: 'offer', sdp: 'x' },
      });
      expect(relay.relayed).toBe(true);
      const signal = await signalPromise;
      expect(signal.fromUserId).toBe(users.host.id);
      expect(signal.data.type).toBe('offer');

      // Cap viewers at the current count: a third viewer gets live:full.
      const setCap = await request(app)
        .put('/api/monetization/admin/settings')
        .set(auth(users.admin.token))
        .send({ liveMaxViewers: 2 });
      expect(setCap.status).toBe(200);
      expect(setCap.body.settings.live_max_viewers).toBe(2);
      const thirdSocket = ioClient(url, { auth: { token: users.advertiser.token }, transports: ['websocket'] });
      try {
        await waitFor(thirdSocket, 'connect');
        const fullPromise = waitFor(thirdSocket, 'live:full');
        const ack = await emitAck(thirdSocket, 'live:join', { liveId: state.liveId });
        expect(ack.error.code).toBe('LIVE_FULL');
        const full = await fullPromise;
        expect(full.maxViewers).toBe(2);
      } finally {
        thirdSocket.disconnect();
      }
      const restFull = await request(app)
        .post(`/api/live/${state.liveId}/join`).set(auth(users.advertiser.token));
      expect(restFull.status).toBe(409);
      expect(restFull.body.error.code).toBe('LIVE_FULL');
      await request(app)
        .put('/api/monetization/admin/settings')
        .set(auth(users.admin.token))
        .send({ live_max_viewers: 50 });

      // Disconnect marks the participant left; REST rejoin restores them.
      const viewer2Socket = ioClient(url, { auth: { token: users.viewer2.token }, transports: ['websocket'] });
      await waitFor(viewer2Socket, 'connect');
      await emitAck(viewer2Socket, 'live:join', { liveId: state.liveId });
      viewer2Socket.disconnect();
      await new Promise((r) => setTimeout(r, 400));
      const detail = await request(app)
        .get(`/api/live/${state.liveId}`).set(auth(users.host.token));
      expect(detail.body.viewer_count).toBe(1);
      const rejoin = await request(app)
        .post(`/api/live/${state.liveId}/join`).set(auth(users.viewer2.token));
      expect(rejoin.body.viewer_count).toBe(2);
    } finally {
      hostSocket.disconnect();
      viewerSocket.disconnect();
      await new Promise((r) => setTimeout(r, 300));
    }
    // Viewer socket disconnect also left; rejoin for later steps.
    await request(app).post(`/api/live/${state.liveId}/join`).set(auth(users.viewer.token));
  }, 30000);

  it('gift during live: ledger, live counters, analytics, leaderboard, levels, chart', async () => {
    const body = await topupAndApprove(users.viewer, 'TXN-LIVE-GIFT');
    const rose = body.gifts[0];
    expect((await monetization(users.viewer.token)).wallet.coins).toBe(100);

    const sent = await request(app)
      .post('/api/monetization/gifts/send')
      .set(auth(users.viewer.token))
      .send({ gift_id: rose.id, live_id: state.liveId, idempotency_key: 'live-gift-1' });
    expect(sent.status).toBe(201);
    expect(sent.body.gift.live_id).toBe(state.liveId);
    expect(sent.body.gift.creator_id).toBe(users.host.id);
    // 10 coins * 50 piasters = 500 gross; 30% cut; host earns 350.
    expect(sent.body.creator_earnings_piastres).toBe(350);
    expect(sent.body.wallet.coins).toBe(90);
    expect((await monetization(users.host.token)).wallet.earnings_piastres).toBe(350);

    const detail = await request(app)
      .get(`/api/live/${state.liveId}`).set(auth(users.host.token));
    expect(detail.body.gifts_coins).toBe(10);
    expect(detail.body.earnings_piastres).toBe(350);
    expect(detail.body.top_gifters[0].user_id).toBe(users.viewer.id);
    expect(detail.body.top_gifters[0].coins).toBe(10);

    const analytics = await request(app)
      .get(`/api/live/${state.liveId}/analytics`).set(auth(users.host.token));
    expect(analytics.status).toBe(200);
    expect(analytics.body.peak_viewers).toBe(2);
    expect(analytics.body.gifts_coins).toBe(10);
    expect(analytics.body.earnings_piastres).toBe(350);
    expect(analytics.body.top_gifters[0].coins).toBe(10);
    const forbidden = await request(app)
      .get(`/api/live/${state.liveId}/analytics`).set(auth(users.viewer.token));
    expect(forbidden.status).toBe(403);

    const board = await request(app)
      .get('/api/monetization/leaderboard').set(auth(users.viewer.token));
    expect(board.body.top_creators[0].user_id).toBe(users.host.id);
    expect(board.body.top_creators[0].earnings_piastres).toBe(350);
    expect(board.body.top_supporters[0].user_id).toBe(users.viewer.id);
    expect(board.body.top_supporters[0].coins_gifted).toBe(10);

    const levels = await request(app)
      .get('/api/monetization/levels').set(auth(users.viewer.token));
    expect(levels.body.gifter.coins_gifted).toBe(10);
    expect(levels.body.gifter.level).toBe(1);
    const hostLevels = await request(app)
      .get('/api/monetization/levels').set(auth(users.host.token));
    expect(hostLevels.body.creator.earnings_piastres).toBe(350);
    expect(hostLevels.body.creator.followers).toBe(1);

    const chart = await request(app)
      .get('/api/monetization/earnings/chart?days=14').set(auth(users.host.token));
    expect(chart.body.chart).toHaveLength(14);
    expect(chart.body.chart[13].gifts_piastres).toBe(350);
    expect(chart.body.chart[13].total_piastres).toBe(350);
  });

  it('boost_live: insufficient coins rejected; coin spend creates active campaign', async () => {
    const poor = await request(app)
      .post('/api/ads/campaigns')
      .set(auth(users.host.token))
      .send({ type: 'boost_live', live_id: state.liveId, coins: 20 });
    expect(poor.status).toBe(402);
    expect(poor.body.error.code).toBe('INSUFFICIENT_COINS');

    await topupAndApprove(users.host, 'TXN-HOST-COINS');
    expect((await monetization(users.host.token)).wallet.coins).toBe(100);
    const boost = await request(app)
      .post('/api/ads/campaigns')
      .set(auth(users.host.token))
      .send({ type: 'boost_live', live_id: state.liveId, coins: 20 });
    expect(boost.status).toBe(201);
    expect(boost.body.campaign.type).toBe('boost_live');
    expect(boost.body.campaign.status).toBe('active');
    // 20 coins * 50 piasters coin value = 1000 piasters budget.
    expect(boost.body.campaign.budget_piastres).toBe(1000);
    expect(boost.body.campaign.cta_url).toBe(`/live/${state.liveId}`);
    state.boostId = boost.body.campaign.id;
    expect((await monetization(users.host.token)).wallet.coins).toBe(80);
  });

  it('paid campaign pending -> admin approve; impression dedupe + charge + creator share; frequency cap', async () => {
    const created = await request(app)
      .post('/api/ads/campaigns')
      .set(auth(users.advertiser.token))
      .send({
        type: 'paid', title: 'Study app', body: 'Learn nursing',
        placement: 'reels', budget_egp: 50, payment_txn: 'AD-TXN-1',
        cta_label: 'Open', cta_url: 'https://example.com',
      });
    expect(created.status).toBe(201);
    expect(created.body.campaign.status).toBe('pending');
    expect(created.body.campaign.budget_piastres).toBe(5000);
    state.paidId = created.body.campaign.id;

    // Pending campaign does not serve; the live boost does.
    const next1 = await request(app)
      .get('/api/ads/next?placement=reels').set(auth(users.viewer.token));
    expect(next1.body.ad.id).toBe(state.boostId);

    // Impression on the boost: CPM 5000/1000 = 5 piasters charged,
    // context creator share 55% -> floor(2.75) = 2, platform keeps 3.
    const imp = await request(app)
      .post(`/api/ads/${state.boostId}/impression`)
      .set(auth(users.viewer.token))
      .send({ placement: 'reels', contextCreatorId: users.creator.id });
    expect(imp.status).toBe(201);
    expect(imp.body.charged_piastres).toBe(5);
    expect(imp.body.creator_earning_piastres).toBe(2);
    expect(imp.body.platform_piastres).toBe(3);
    expect(imp.body.campaign.spent_piastres).toBe(5);
    expect((await monetization(users.creator.token)).wallet.earnings_piastres).toBe(2);
    expect((await monetization(users.creator.token)).creator_stats.ad_earnings_piastres).toBe(2);

    const dupe = await request(app)
      .post(`/api/ads/${state.boostId}/impression`)
      .set(auth(users.viewer.token))
      .send({ placement: 'reels', contextCreatorId: users.creator.id });
    expect(dupe.body.duplicate).toBe(true);
    expect(dupe.body.charged).toBe(false);
    expect((await monetization(users.creator.token)).wallet.earnings_piastres).toBe(2);

    // Non-admin cannot approve; admin approves; pause/resume by owner.
    const forbidden = await request(app)
      .post(`/api/ads/admin/campaigns/${state.paidId}/approve`)
      .set(auth(users.advertiser.token));
    expect(forbidden.status).toBe(403);
    const approved = await request(app)
      .post(`/api/ads/admin/campaigns/${state.paidId}/approve`)
      .set(auth(users.admin.token));
    expect(approved.body.campaign.status).toBe('active');
    const paused = await request(app)
      .patch(`/api/ads/campaigns/${state.paidId}`)
      .set(auth(users.advertiser.token)).send({ status: 'paused' });
    expect(paused.body.campaign.status).toBe('paused');
    const resumed = await request(app)
      .post(`/api/ads/campaigns/${state.paidId}/resume`)
      .set(auth(users.advertiser.token));
    expect(resumed.body.campaign.status).toBe('active');

    // Frequency cap 1/day: boost already impressed today for viewer, so
    // /next serves the paid campaign; after impressing it, nothing left.
    await request(app)
      .put('/api/monetization/admin/settings')
      .set(auth(users.admin.token))
      .send({ adFrequencyPerDay: 1 });
    const next2 = await request(app)
      .get('/api/ads/next?placement=reels').set(auth(users.viewer.token));
    expect(next2.body.ad.id).toBe(state.paidId);
    const imp2 = await request(app)
      .post(`/api/ads/${state.paidId}/impression`)
      .set(auth(users.viewer.token))
      .send({ placement: 'reels', contextCreatorId: users.creator.id });
    expect(imp2.body.charged_piastres).toBe(5);
    expect(imp2.body.creator_earning_piastres).toBe(2);
    const next3 = await request(app)
      .get('/api/ads/next?placement=reels').set(auth(users.viewer.token));
    expect(next3.body.ad).toBeNull();
    await request(app)
      .put('/api/monetization/admin/settings')
      .set(auth(users.admin.token))
      .send({ ad_frequency_per_day: 3 });

    const click = await request(app)
      .post(`/api/ads/${state.paidId}/click`)
      .set(auth(users.viewer.token))
      .send({ placement: 'reels', contextCreatorId: users.creator.id });
    expect(click.status).toBe(201);
    const clickDupe = await request(app)
      .post(`/api/ads/${state.paidId}/click`)
      .set(auth(users.viewer.token))
      .send({ placement: 'reels' });
    expect(clickDupe.body.duplicate).toBe(true);

    const stats = await request(app)
      .get(`/api/ads/campaigns/${state.paidId}/stats`)
      .set(auth(users.advertiser.token));
    expect(stats.body.impressions).toBe(1);
    expect(stats.body.clicks).toBe(1);
    expect(stats.body.charged_piastres).toBe(5);
    expect(stats.body.creator_earnings_piastres).toBe(2);
    expect(stats.body.platform_piastres).toBe(3);
    expect((await monetization(users.creator.token)).wallet.earnings_piastres).toBe(4);
  });

  it('house ad: free, active immediately, impression charges 0', async () => {
    const house = await request(app)
      .post('/api/ads/admin/house')
      .set(auth(users.admin.token))
      .send({
        title: 'Watch live now', placement: 'both',
        live_id: state.liveId, cta_label: 'Watch',
      });
    expect(house.status).toBe(201);
    expect(house.body.campaign.type).toBe('house');
    expect(house.body.campaign.budget_piastres).toBe(0);
    expect(house.body.campaign.status).toBe('active');
    expect(house.body.campaign.cta_url).toBe(`/live/${state.liveId}`);
    state.houseId = house.body.campaign.id;

    const imp = await request(app)
      .post(`/api/ads/${state.houseId}/impression`)
      .set(auth(users.viewer2.token))
      .send({ placement: 'home', contextCreatorId: users.creator.id });
    expect(imp.status).toBe(201);
    expect(imp.body.charged_piastres).toBe(0);
    expect(imp.body.creator_earning_piastres).toBe(0);
  });

  it('report live; end live completes boost + refunds unspent coins; history', async () => {
    const report = await request(app)
      .post(`/api/live/${state.liveId}/report`)
      .set(auth(users.viewer2.token))
      .send({ category: 'spam', details: 'Testing report flow' });
    expect([200, 201]).toContain(report.status);
    expect(report.body.reported).toBe(true);

    const endForbidden = await request(app)
      .post(`/api/live/${state.liveId}/end`).set(auth(users.viewer.token));
    expect(endForbidden.status).toBe(403);

    const ended = await request(app)
      .post(`/api/live/${state.liveId}/end`).set(auth(users.host.token));
    expect(ended.status).toBe(200);
    expect(ended.body.status).toBe('ended');
    expect(ended.body.ended_at).toBeTruthy();

    // Boost spent 5 of 1000 piasters; unspent 995 -> 19 coins refunded.
    const mine = await request(app)
      .get('/api/ads/campaigns/mine').set(auth(users.host.token));
    const boost = mine.body.items.find((c) => c.id === state.boostId);
    expect(boost.status).toBe('completed');
    expect(boost.spent_piastres).toBe(5);
    expect((await monetization(users.host.token)).wallet.coins).toBe(99);

    const joinEnded = await request(app)
      .post(`/api/live/${state.liveId}/join`).set(auth(users.viewer.token));
    expect(joinEnded.status).toBe(409);
    const chatEnded = await request(app)
      .post(`/api/live/${state.liveId}/chat`)
      .set(auth(users.viewer.token)).send({ body: 'anyone there?' });
    expect(chatEnded.status).toBe(409);

    const history = await request(app)
      .get('/api/live/mine/history').set(auth(users.host.token));
    expect(history.body.items.map((l) => l.id)).toContain(state.liveId);
    const analytics = await request(app)
      .get(`/api/live/${state.liveId}/analytics`).set(auth(users.host.token));
    expect(analytics.body.duration_sec).toBeGreaterThanOrEqual(0);
    expect(analytics.body.unique_viewers).toBe(2);
  });

  it('scheduled live -> start -> admin force-end; live ban blocks going live', async () => {
    const scheduled = await request(app)
      .post('/api/live')
      .set(auth(users.host.token))
      .send({
        title: 'Tomorrow session',
        scheduled_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });
    expect(scheduled.status).toBe(201);
    expect(scheduled.body.status).toBe('scheduled');
    const discovery = await request(app).get('/api/live').set(auth(users.viewer.token));
    expect(discovery.body.scheduled.map((l) => l.id)).toContain(scheduled.body.id);

    const started = await request(app)
      .post(`/api/live/${scheduled.body.id}/start`).set(auth(users.host.token));
    expect(started.body.status).toBe('live');
    const forced = await request(app)
      .post(`/api/live/admin/${scheduled.body.id}/force-end`)
      .set(auth(users.admin.token));
    expect(forced.body.status).toBe('forced');

    const banForbidden = await request(app)
      .post(`/api/live/admin/users/${users.viewer2.id}/live-ban`)
      .set(auth(users.viewer.token)).send({ duration_hours: 1 });
    expect(banForbidden.status).toBe(403);
    const ban = await request(app)
      .post(`/api/live/admin/users/${users.viewer2.id}/live-ban`)
      .set(auth(users.admin.token))
      .send({ duration_hours: 1, reason: 'Spam' });
    expect(ban.body.banned).toBe(true);
    const bannedCreate = await request(app)
      .post('/api/live')
      .set(auth(users.viewer2.token)).send({ title: 'Banned stream' });
    expect(bannedCreate.status).toBe(403);
    expect(bannedCreate.body.error.code).toBe('LIVE_BANNED');
    const unban = await request(app)
      .post(`/api/live/admin/users/${users.viewer2.id}/live-ban`)
      .set(auth(users.admin.token)).send({ banned: false });
    expect(unban.body.banned).toBe(false);
    const okCreate = await request(app)
      .post('/api/live')
      .set(auth(users.viewer2.token)).send({ title: 'Back again' });
    expect(okCreate.status).toBe(201);
    await request(app)
      .post(`/api/live/${okCreate.body.id}/end`).set(auth(users.viewer2.token));
  });

  it('kick removes viewer and blocks rejoin/chat', async () => {
    const created = await request(app)
      .post('/api/live')
      .set(auth(users.host.token)).send({ title: 'Moderation check' });
    const liveId = created.body.id;
    await request(app).post(`/api/live/${liveId}/join`).set(auth(users.viewer.token));
    const kick = await request(app)
      .post(`/api/live/${liveId}/moderate`)
      .set(auth(users.host.token))
      .send({ action: 'kick', user_id: users.viewer.id });
    expect(kick.status).toBe(201);
    const detail = await request(app)
      .get(`/api/live/${liveId}`).set(auth(users.host.token));
    expect(detail.body.viewer_count).toBe(0);
    const rejoin = await request(app)
      .post(`/api/live/${liveId}/join`).set(auth(users.viewer.token));
    expect(rejoin.status).toBe(403);
    const chat = await request(app)
      .post(`/api/live/${liveId}/chat`)
      .set(auth(users.viewer.token)).send({ body: 'let me back' });
    expect(chat.status).toBe(403);
    await request(app).post(`/api/live/${liveId}/end`).set(auth(users.host.token));
  });
});
