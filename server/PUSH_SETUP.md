# Web Push setup (VAPID)

Browser push notifications use the [Web Push protocol](https://www.rfc-editor.org/rfc/rfc8030)
with VAPID authentication ([RFC 8292](https://www.rfc-editor.org/rfc/rfc8292)).
The server sends pushes from `server/src/services/push.js` (via the `web-push`
npm package); the browser side is `client/public/sw.js` + `client/src/lib/push.ts`.

## 1. Generate VAPID keys

```bash
cd server
npm run push:keys
```

Output looks like:

```
VAPID_PUBLIC_KEY=BMx… (87 chars, URL-safe base64)
VAPID_PRIVATE_KEY=AbC… (43 chars)
VAPID_SUBJECT=mailto:you@example.com
```

## 2. Configure the server

Copy the keys into `server/.env` (never commit a real `.env`):

```env
VAPID_PUBLIC_KEY=<public key from step 1>
VAPID_PRIVATE_KEY=<private key from step 1>
VAPID_SUBJECT=mailto:you@example.com
```

`VAPID_SUBJECT` must be a `mailto:` URL (or an `https:` URL) identifying the
sender — push services use it to contact you about abuse/misuse. Use a real
address you control.

Without these vars the server still runs fine: push sending is a no-op and
`GET /api/push/vapid-public-key` returns `503 PUSH_NOT_CONFIGURED`.

## 3. Browser permission flow

1. The user opens **Settings → Push notifications** and taps
   **Enable notifications**.
2. The client fetches the public key from `GET /api/push/vapid-public-key`,
   registers the service worker (`/sw.js`), and calls
   `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`.
3. The browser shows its native permission prompt. If the user allows it,
   the client `POST`s the subscription to `/api/push/subscribe`.
4. When a notification is created for that user (and their `user_settings`
   allow that type), the server sends a Web Push to every subscription.
   The service worker's `push` event shows it via `showNotification`, even
   when the app tab is closed.
5. Tapping the notification focuses the open app tab (or opens it) at the
   notification's URL (`notificationclick` handler in `sw.js`).

Turning notifications off in Settings calls `DELETE /api/push/unsubscribe`
and unsubscribes in the browser.

## 4. Requirements & limits

- **HTTPS (or localhost) is required.** PushManager and service workers are
  only available on secure contexts. Local dev on `http://localhost:5173`
  works; production must be served over HTTPS.
- The VAPID **private key must never leave the server** and must never be
  shipped in client code. Only the public key is exposed (via the API).
- If you rotate keys, existing subscriptions break (they were created with
  the old public key) — users must re-subscribe. Treat key rotation as a
  breaking change and announce it.
- Endpoints that return **404/410** (user unsubscribed / browser removed the
  subscription) are pruned automatically from `push_subscriptions`.
- One endpoint belongs to one user: re-subscribing as a different user moves
  the subscription row (prevents pushes leaking across accounts on a shared
  device).

## 5. Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/push/vapid-public-key` | — | Public VAPID key for subscribing |
| POST | `/api/push/subscribe` | Bearer | Store a `PushSubscription` |
| DELETE | `/api/push/unsubscribe` | Bearer | Remove one (`{endpoint}`) or all subscriptions |
| GET | `/api/push/subscriptions` | Bearer | List your own subscriptions |

## 6. Testing without a real browser push

Real end-to-end delivery needs a real browser (permission prompt + push
service). What you *can* verify headlessly:

```bash
# 1. Keys generate
npm run push:keys
# 2. Subscribe endpoint stores a subscription (valid shape required)
curl -X POST http://localhost:4000/api/push/subscribe -H "Authorization: Bearer <token>" \
  -d '{"subscription":{"endpoint":"https://example.invalid/push/abc","keys":{"p256dh":"x","auth":"y"}}}'
# 3. Trigger a notification for that user (e.g. like their post) — the send
#    attempt fails against the unreachable endpoint and the subscription is
#    pruned (404/410) or the error is logged; the notification itself is
#    still stored and the request still succeeds.
```
