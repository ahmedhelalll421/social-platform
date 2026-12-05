// Generate a VAPID key pair for Web Push and print it for .env.
// Usage: npm run push:keys   (or: node src/services/pushKeys.js)
// The keys are printed once — copy them into server/.env as
// VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY. Never commit a real .env.
'use strict';

const { generateVapidKeys } = require('./push');

if (require.main === module) {
  const keys = generateVapidKeys();
  console.log('Copy these into server/.env (do NOT commit them):\n');
  console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
  console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
  console.log('VAPID_SUBJECT=mailto:you@example.com');
  console.log('\nThe public key also needs to reach the client: it is served by');
  console.log('GET /api/push/vapid-public-key, so no client env var is required.');
}

module.exports = { generateVapidKeys };
