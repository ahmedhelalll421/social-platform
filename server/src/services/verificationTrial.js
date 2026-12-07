'use strict';

// Free 7-day verification trial ("أسبوع مجاني").
// users.is_verified is the displayed badge everywhere; it is maintained
// as: verified_permanent (paid/admin) OR trial active. This module
// expires trials (badge removed unless permanent), sends the 1-day
// reminder and the expiry notice. Expiry is enforced three ways so an
// expired badge never shows: a 60s interval in index.js, a throttled
// lazy sweep before API handling (app.js), and an explicit sweep in
// GET /verification.

const { getDb } = require('./_shims');
const { createNotification } = require('./notifications');

const TRIAL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function trialState(user, now = new Date()) {
  const started = user?.verification_trial_started_at || null;
  const ends = user?.verification_trial_ends_at || null;
  const active = !!(ends && new Date(ends).getTime() > now.getTime());
  return {
    used: !!started,
    active,
    started_at: started,
    ends_at: ends,
    days_left: active ? Math.max(1, Math.ceil((new Date(ends).getTime() - now.getTime()) / DAY_MS)) : 0,
  };
}

function effectiveVerified(user, now = new Date()) {
  if (!user) return false;
  if (user.verified_permanent) return true;
  return trialState(user, now).active;
}

let sweeping = false;
async function sweepVerificationTrials(now = new Date()) {
  if (sweeping) return { expired: 0, reminded: 0 };
  sweeping = true;
  let expired = 0;
  let reminded = 0;
  try {
    const db = getDb();
    // Expired trials: drop the badge unless permanent, notify once.
    const due = await db.user.findMany({
      where: {
        verification_trial_ends_at: { lte: now },
        verification_trial_expired_notified_at: null,
        deleted_at: null,
      },
      select: { id: true, verified_permanent: true },
      take: 200,
    });
    for (const u of due) {
      await db.user.update({
        where: { id: u.id },
        data: {
          is_verified: !!u.verified_permanent,
          verification_trial_expired_notified_at: now,
        },
      });
      expired += 1;
      if (!u.verified_permanent) {
        await createNotification({
          recipientId: u.id,
          actorId: null,
          type: 'verification_trial_expired',
          entityType: 'user',
          entityId: u.id,
          body: 'your free verification week ended · انتهى أسبوع التوثيق المجاني — وثّق حسابك عشان العلامة ترجع',
        }).catch(() => {});
      }
    }
    // Reminder ~1 day before expiry, once.
    const soon = await db.user.findMany({
      where: {
        verification_trial_ends_at: { gt: now, lte: new Date(now.getTime() + DAY_MS) },
        verification_trial_reminder_sent_at: null,
        verified_permanent: false,
        deleted_at: null,
      },
      select: { id: true },
      take: 200,
    });
    for (const u of soon) {
      await db.user.update({
        where: { id: u.id },
        data: { verification_trial_reminder_sent_at: now },
      });
      reminded += 1;
      await createNotification({
        recipientId: u.id,
        actorId: null,
        type: 'verification_trial_reminder',
        entityType: 'user',
        entityId: u.id,
        body: 'your free verification week ends tomorrow · أسبوع التوثيق المجاني بيخلص بكرة',
      }).catch(() => {});
    }
  } catch (e) {
    console.error('[verification-trial] sweep failed:', e.message);
  } finally {
    sweeping = false;
  }
  return { expired, reminded };
}

// Throttled lazy sweep for the API middleware: at most one run per 15s,
// awaited so the response being built never carries an expired badge.
let lastSweepAt = 0;
async function sweepVerificationTrialsThrottled() {
  const now = Date.now();
  if (now - lastSweepAt < 15000) return;
  lastSweepAt = now;
  await sweepVerificationTrials(new Date(now));
}

let timer = null;
function startVerificationTrialSweeper(intervalMs = 60000) {
  if (timer) return timer;
  sweepVerificationTrials().catch(() => {});
  timer = setInterval(() => { sweepVerificationTrials().catch(() => {}); }, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = {
  TRIAL_DAYS,
  DAY_MS,
  trialState,
  effectiveVerified,
  sweepVerificationTrials,
  sweepVerificationTrialsThrottled,
  startVerificationTrialSweeper,
};
