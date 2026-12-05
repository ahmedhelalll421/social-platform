/**
 * Seed script — DEMO DATA ONLY.
 * Creates demo accounts (see API_CONTRACT.md) plus sample posts/follows.
 *
 * Guard: refuses to run when NODE_ENV=production unless ALLOW_SEED=1.
 * Idempotent: re-running skips users/posts that already exist.
 *
 * Usage: npm run seed   (from server/)
 */
require('../utils/env');
const bcrypt = require('bcryptjs');
const prisma = require('./prisma');
const { runMigrations } = require('./migrate');

const DEMO_USERS = [
  { username: 'admin', email: 'admin@demo.local', password: 'Admin123!', display_name: 'Admin', role: 'super_admin', email_verified: true, is_verified: true },
  { username: 'alice', email: 'alice@demo.local', password: 'Alice123!', display_name: 'Alice', role: 'user', email_verified: true },
  { username: 'bob', email: 'bob@demo.local', password: 'Bob123!', display_name: 'Bob', role: 'user', email_verified: true },
  { username: 'carol', email: 'carol@demo.local', password: 'Carol123!', display_name: 'Carol', role: 'user', email_verified: true },
];

const SAMPLE_POSTS = [
  { username: 'alice', caption: 'Hello world! First post on the platform. #welcome #firstpost', media_type: 'text' },
  { username: 'alice', caption: 'Morning coffee and a good book. #morning', media_type: 'text' },
  { username: 'bob', caption: 'Just shipped a new feature. #devlife', media_type: 'text' },
  { username: 'carol', caption: 'Sunset walks are the best. #photography', media_type: 'text' },
];

const SAMPLE_FOLLOWS = [
  ['alice', 'bob'],
  ['alice', 'carol'],
  ['bob', 'alice'],
  ['carol', 'alice'],
  ['bob', 'carol'],
];

async function seed() {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_SEED !== '1') {
    console.error('[seed] Refusing to seed in production (set ALLOW_SEED=1 to override).');
    process.exit(1);
  }

  runMigrations();

  const ids = {};
  for (const u of DEMO_USERS) {
    const existing = await prisma.user.findUnique({ where: { email: u.email } });
    if (existing) {
      console.log(`[seed] user ${u.email} already exists, skipping`);
      ids[u.username] = existing.id;
      continue;
    }
    const password_hash = await bcrypt.hash(u.password, 12);
    const created = await prisma.user.create({
      data: {
        username: u.username,
        email: u.email,
        password_hash,
        display_name: u.display_name,
        role: u.role,
        email_verified: u.email_verified,
        is_verified: u.is_verified || false,
      },
    });
    ids[u.username] = created.id;
    await prisma.userSetting.upsert({
      where: { user_id: created.id },
      update: {},
      create: { user_id: created.id },
    });
    console.log(`[seed] created user ${u.email} (${u.role})`);
  }

  const postIds = [];
  for (const p of SAMPLE_POSTS) {
    const uid = ids[p.username];
    const existing = await prisma.post.findFirst({
      where: { user_id: uid, caption: p.caption },
    });
    if (existing) continue;
    const created = await prisma.post.create({
      data: { user_id: uid, caption: p.caption, media_type: p.media_type, visibility: 'public' },
    });
    postIds.push(created.id);
    const tags = [...new Set([...(p.caption.match(/#(\w+)/g) || [])].map((t) => t.slice(1).toLowerCase()))];
    for (const tag of tags) {
      await prisma.postHashtag.create({ data: { post_id: created.id, hashtag: tag } });
    }
  }

  for (const [a, b] of SAMPLE_FOLLOWS) {
    await prisma.follow.upsert({
      where: { follower_id_following_id: { follower_id: ids[a], following_id: ids[b] } },
      update: {},
      create: { follower_id: ids[a], following_id: ids[b] },
    });
  }

  // A few likes so the demo feed is not empty.
  const likePairs = [
    [ids.bob, postIds[0]],
    [ids.carol, postIds[0]],
    [ids.alice, postIds[2]],
  ];
  for (const [userId, postId] of likePairs) {
    if (!userId || !postId) continue;
    await prisma.like.upsert({
      where: { user_id_post_id: { user_id: userId, post_id: postId } },
      update: {},
      create: { user_id: userId, post_id: postId },
    });
  }

  console.log('[seed] done');
}

if (require.main === module) {
  seed()
    .catch((err) => {
      console.error('[seed] failed:', err.message);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}

module.exports = { seed };
