'use strict';

/**
 * First-boot bootstrap for a fresh production database (Render deploy).
 *
 * Two opt-in, env-driven behaviours — both only ever act on an EMPTY
 * users table, so restarts/redeploys are no-ops:
 *
 * 1. BOOTSTRAP_ADMIN_EMAIL + BOOTSTRAP_ADMIN_PASSWORD (+ optional
 *    BOOTSTRAP_ADMIN_USERNAME, default "admin"): create the first
 *    super_admin account, email pre-verified. This is how the owner
 *    gets an admin login on a fresh deploy without demo accounts.
 *    Remove the env vars after first boot.
 *
 * 2. SEED_DEMO=1 (requires ALLOW_SEED=1 too, same guard as the seed
 *    script): load the demo users/posts. Demo passwords are public in
 *    this repo — only for a throwaway/demo deployment, never for a
 *    real one. Remove both env vars after first boot.
 *
 * Failures are logged, never fatal: a bootstrap problem must not stop
 * the API from booting.
 */
const bcrypt = require('bcryptjs');
const prisma = require('./prisma');

async function bootstrap() {
  let userCount;
  try {
    userCount = await prisma.user.count();
  } catch (err) {
    console.error('[bootstrap] user count failed:', err.message);
    return;
  }
  if (userCount > 0) return;

  const email = process.env.BOOTSTRAP_ADMIN_EMAIL;
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (email && password) {
    try {
      const username = (process.env.BOOTSTRAP_ADMIN_USERNAME || 'admin').toLowerCase();
      await prisma.user.create({
        data: {
          username,
          email: email.toLowerCase(),
          password_hash: await bcrypt.hash(password, 12),
          display_name: 'Admin',
          role: 'super_admin',
          email_verified: true,
          is_verified: true,
        },
      });
      console.log(`[bootstrap] created super_admin @${username} (${email}) — remove BOOTSTRAP_ADMIN_* env vars now`);
      return;
    } catch (err) {
      console.error('[bootstrap] admin creation failed:', err.message);
      return;
    }
  }

  if (process.env.SEED_DEMO === '1' && process.env.ALLOW_SEED === '1') {
    try {
      const { seed } = require('./seed');
      await seed();
      console.log('[bootstrap] demo seed loaded — remove SEED_DEMO/ALLOW_SEED env vars now');
    } catch (err) {
      console.error('[bootstrap] demo seed failed:', err.message);
    }
  }
}

module.exports = { bootstrap };
