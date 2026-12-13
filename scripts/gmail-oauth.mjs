#!/usr/bin/env node
/**
 * One-time Gmail API consent: exchanges a Google sign-in for a refresh
 * token the server uses to send verification/reset codes.
 * See docs/GMAIL_API_SETUP.md for the full walkthrough.
 *
 * Usage (local machine only, never on the server):
 *   GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... node scripts/gmail-oauth.mjs
 *
 * It prints a Google consent URL. Open it, sign in as the SENDER account
 * (antikespris@gmail.com) and approve. The refresh token is printed once
 * in this terminal — paste it straight into Render env vars
 * (GMAIL_REFRESH_TOKEN). Never commit it, never send it in chat.
 */
import http from 'node:http';

const clientId = process.env.GMAIL_CLIENT_ID;
const clientSecret = process.env.GMAIL_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error('Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET first (see docs/GMAIL_API_SETUP.md).');
  process.exit(1);
}

const PORT = 53682;
const redirectUri = `http://localhost:${PORT}/callback`;
const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: clientId,
  redirect_uri: redirectUri,
  response_type: 'code',
  scope: 'https://www.googleapis.com/auth/gmail.send',
  access_type: 'offline',
  prompt: 'consent',
}).toString();

console.log('\n1. Open this URL in your browser:\n');
console.log(authUrl);
console.log('\n2. Sign in as the sender Gmail account and approve access.');
console.log('   (If Google warns the app is unverified: Advanced -> Go to app. It is your own app.)');
console.log('\nWaiting for Google to redirect back...\n');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  if (error || !code) {
    res.writeHead(400, { 'Content-Type': 'text/html' })
      .end(`<h2>Consent failed: ${error || 'no code returned'}</h2><p>Close this tab and run the script again.</p>`);
    console.error(`Consent failed: ${error || 'no code returned'}`);
    server.close();
    process.exit(1);
  }
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const data = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !data.refresh_token) {
      throw new Error(data.error_description || data.error
        || 'No refresh_token returned. Revoke prior access at myaccount.google.com/permissions and retry (prompt=consent should force one).');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
      .end('<h2>Done.</h2><p>Go back to the terminal. You can close this tab.</p>');
    console.log('SUCCESS. Set these in Render -> social-platform -> Environment:\n');
    console.log('  GMAIL_CLIENT_ID      = (the client ID you just used)');
    console.log('  GMAIL_CLIENT_SECRET  = (the client secret you just used)');
    console.log(`  GMAIL_REFRESH_TOKEN  = ${data.refresh_token}`);
    console.log('  GMAIL_SENDER         = antikespris@gmail.com');
    console.log('\nKeep the existing SMTP_* vars untouched. Redeploy, then test ONE real');
    console.log('account code (never a fake address). Do not save the token anywhere else.');
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/html' })
      .end(`<h2>Token exchange failed</h2><p>${err.message}</p>`);
    console.error('Token exchange failed:', err.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});

server.listen(PORT, () => {
  console.log(`Listening on ${redirectUri} (add this exact URI to the OAuth client's authorized redirect URIs if Google complains).`);
});
setTimeout(() => { console.error('Timed out after 10 minutes. Run the script again.'); process.exit(1); }, 10 * 60 * 1000).unref();
