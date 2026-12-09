#!/usr/bin/env node
/**
 * Load test for the social platform API (no external deps; Node 18+ fetch).
 *
 * Usage:
 *   node scripts/loadtest.mjs --base http://127.0.0.1:4000 \
 *     --email load@example.com --password '...' \
 *     --concurrency 20 --duration 15
 *
 * Scenarios (round-robin): GET /api/posts/feed, GET /api/explore,
 * GET /api/notifications, GET /api/conversations, POST /api/auth/login
 * (login is bcrypt-bound by design; it is reported separately so it does
 * not hide read-path numbers). Prints req/s, p50/p95/p99, error rate.
 *
 * IMPORTANT: run the server with NODE_ENV=test for load tests, or the
 * production rate limiter (per-IP) will 429 most requests and you will
 * measure the limiter, not the app. Never load-test production.
 *
 * Seed first (local/staging ONLY, never production):
 *   node scripts/loadtest.mjs --seed --base ... --email ... --password ...
 * creates the account (if needed) + 50 posts so feed/explore have data.
 * For heavier runs use k6/autocannon against the same endpoints; this
 * script exists so a baseline is always one command away.
 */
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
    return acc;
  }, [])
);
const BASE = (args.base || 'http://127.0.0.1:4000').replace(/\/$/, '');
const EMAIL = args.email || 'loadtest@example.com';
const PASSWORD = args.password || 'LoadTest123!';
const CONCURRENCY = parseInt(args.concurrency || '20', 10);
const DURATION_S = parseInt(args.duration || '15', 10);

async function call(method, path, { token, body } = {}) {
  const t0 = performance.now();
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    await res.arrayBuffer();
    return { ms: performance.now() - t0, status: res.status };
  } catch (e) {
    return { ms: performance.now() - t0, status: 0, error: e.message };
  }
}

async function login() {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const data = await res.json().catch(() => ({}));
  return data.accessToken || data.access_token || data.token || null;
}

async function seed() {
  let token = await login();
  if (!token) {
    const username = 'loadtest_' + Math.random().toString(36).slice(2, 8);
    await fetch(BASE + '/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ username, email: EMAIL, password: PASSWORD, display_name: 'Load Test' }),
    });
    token = await login();
  }
  if (!token) throw new Error('seed: could not log in (email verification may be required — activate the account in Admin first)');
  for (let i = 0; i < 50; i += 1) {
    await call('POST', '/api/posts', { token, body: { caption: `loadtest seed post ${i} #loadtest`, visibility: 'public' } });
  }
  console.log('seeded 50 posts');
  return token;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] || 0;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

async function main() {
  const token = args.seed ? await seed() : await login();
  if (!token) throw new Error('login failed — pass --email/--password of a verified account, or --seed');
  const scenarios = [
    ['feed', () => call('GET', '/api/posts/feed?limit=20', { token })],
    ['explore', () => call('GET', '/api/explore?limit=20', { token })],
    ['notifications', () => call('GET', '/api/notifications?limit=20', { token })],
    ['conversations', () => call('GET', '/api/conversations?limit=20', { token })],
    ...(args['no-login'] ? [] : [['login', () => call('POST', '/api/auth/login', { body: { email: EMAIL, password: PASSWORD } })]]),
  ];
  const results = new Map(scenarios.map(([name]) => [name, { samples: [], errors: 0 }]));
  const deadline = Date.now() + DURATION_S * 1000;
  let counter = 0;
  async function worker() {
    while (Date.now() < deadline) {
      const [name, fn] = scenarios[counter % scenarios.length];
      counter += 1;
      const r = await fn();
      const bucket = results.get(name);
      bucket.samples.push(r.ms);
      if (r.status === 0 || r.status === 429 || r.status >= 500) bucket.errors += 1;
    }
  }
  const t0 = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const elapsed = (Date.now() - t0) / 1000;
  let total = 0;
  console.log(`\nLoad test: ${BASE} concurrency=${CONCURRENCY} duration=${elapsed.toFixed(1)}s`);
  console.log('scenario        req/s    p50ms   p95ms   p99ms   errors');
  for (const [name, bucket] of results) {
    const st = stats(bucket.samples);
    total += st.n;
    console.log(
      `${name.padEnd(15)} ${(st.n / elapsed).toFixed(1).padStart(6)} ${st.p50.toFixed(0).padStart(7)} ${st.p95.toFixed(0).padStart(7)} ${st.p99.toFixed(0).padStart(7)} ${String(bucket.errors).padStart(7)}`
    );
  }
  console.log(`TOTAL ${(total / elapsed).toFixed(1)} req/s (${total} requests)`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
