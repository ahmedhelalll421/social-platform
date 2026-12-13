# Gmail API email setup — verification & reset codes

Why: Brevo suspended sending, Mailjet refuses a Gmail sender (wants a
custom domain), Elastic Email needs a card, and Render's free tier blocks
SMTP ports 25/465/587. Sending through the owner's own Gmail over HTTPS
(Gmail API, `gmail.send` scope only) needs no card, no domain, and no SMTP
ports. Personal Gmail allows ~500 recipients/day — far above current need.

Sender account: **antikespris@gmail.com**
Google Cloud project: **social-platform-516904** (already exists)

The server picks this transport automatically when all four env vars are
set; otherwise it falls back to SMTP (`SMTP_*`), then to the dev stub /
honest `mail-not-configured` error in production. See
`server/src/services/mail.js`.

## One-time setup (owner, ~5 minutes)

1. Open <https://console.cloud.google.com> signed in as
   **antikespris@gmail.com**, select project **social-platform-516904**.
2. **APIs & Services → Library** → search **Gmail API** → **Enable**.
3. **APIs & Services → OAuth consent screen**:
   - User type: **External** → Create.
   - App name: `Social`, user support email + developer contact:
     antikespris@gmail.com. Save through the steps.
   - Scopes: add `https://www.googleapis.com/auth/gmail.send` only.
   - **Publish app** so status becomes **In production**. This matters:
     while the app is in "Testing", refresh tokens expire after 7 days
     and codes would silently stop. Unverified is fine for personal use
     (100-user cap is irrelevant — only the owner consents); Google shows
     an "unverified app" warning during consent, click
     **Advanced → Go to Social (unsafe)**. It is your own app.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**, name `Social mail`.
   - Authorized redirect URI: `http://localhost:53682/callback`
   - Create, and copy the **Client ID** and **Client secret**.
5. On a local machine with this repo, run the consent script:

   ```sh
   GMAIL_CLIENT_ID=<client id> GMAIL_CLIENT_SECRET=<client secret> \
     node scripts/gmail-oauth.mjs
   ```

   Open the printed URL, sign in as **antikespris@gmail.com**, approve.
   The script prints the **refresh token** once.
6. In **Render → social-platform → Environment**, add (snapshot the full
   existing env set first — Render env updates replace the whole set):

   | Key | Value |
   |---|---|
   | `GMAIL_CLIENT_ID` | from step 4 |
   | `GMAIL_CLIENT_SECRET` | from step 4 |
   | `GMAIL_REFRESH_TOKEN` | printed by the script |
   | `GMAIL_SENDER` | `antikespris@gmail.com` |
   | `GMAIL_FROM_NAME` | optional, default `Social` |

   Keep the existing `SMTP_*` vars as-is (fallback if Gmail env is ever
   removed). Secrets go only into Render env / secure entry — never chat,
   never git.
7. Redeploy, then verify with **one real account only** (register or
   forgot-password on an address you control; never test with fake
   domains — bounces are what got Brevo suspended). Confirm the code
   arrives, then announce codes are back. Until then the
   Admin → Users → Activate email workaround stands.

## Notes & limits

- Sent codes appear in the sender's Gmail **Sent** folder. Normal.
- Changing the Gmail password, or revoking access at
  <https://myaccount.google.com/permissions>, invalidates the refresh
  token — rerun step 5 and update `GMAIL_REFRESH_TOKEN`.
- Bounce/spam complaints can throttle or lock the Gmail account. The
  undeliverable-domain rejection in registration stays on for this reason.
- Access tokens are cached in memory and refreshed automatically; a 401
  triggers one refresh + one retry. Failures return honest
  `{sent:false, error}` — the API never claims a code was sent when it
  was not.
- If a custom domain is bought later, switching to Resend/Mailjet is just
  env vars again (SMTP fallback path already exists).

## Admin connect flow (preferred, no secrets in chat/env)
1. Google Cloud → Google Auth Platform → Clients → Social Mail: add Authorized redirect URI
   `https://social-platform-gez2.onrender.com/api/admin/gmail-oauth/callback`
2. Site → Admin → Site Settings → Email sending (Gmail) (super admin only):
   paste Client ID + Client Secret + sender email, Save (secret encrypted at rest, write-only).
3. Click Connect Gmail, approve consent as the sender account.
4. Click "Send test email to me" and confirm delivery before relying on codes.
