# Social as an app — PWA, Android (TWA), iOS

The site is an installable PWA. That is the free path for both platforms:
no store account, no fees, updates ship with every normal deploy.

## What is implemented

- `client/public/manifest.webmanifest` — name/short_name "Social",
  `display: standalone`, theme `#6366f1`, background `#f4f5f8`,
  icons 192/512 + maskable 512, shortcuts (Reels, Messages, Create).
- Icons in `client/public/icons/` (192, 512, maskable 512,
  apple-touch-icon 180) and iOS splash screens in `client/public/splash/`,
  generated from the favicon brand mark by `scripts/generate-pwa-icons.py`.
- `client/public/sw.js` — service worker, registered on load in
  production (`client/src/main.tsx`):
  - navigations: network-first, offline → cached app shell → `/offline.html`
  - hashed `/assets/*`: cache-first
  - icons/manifest/splash: stale-while-revalidate
  - `/api/*`, `/socket.io/*`, `/uploads/*`, non-GET, cross-origin:
    **never cached** (private data + realtime stay live)
  - Web Push + notification click (incoming-call ringing) unchanged.
- Install UX: dismissible banner + Settings → "Install app".
  Android/desktop Chrome use the native `beforeinstallprompt` dialog;
  iOS Safari gets Share → Add to Home Screen instructions.
- iOS meta: `apple-mobile-web-app-capable`, status bar
  `black-translucent`, `apple-touch-icon`, startup images for common
  iPhone/iPad sizes.

Installability requirements: HTTPS (Render provides it), manifest,
192+512 icons, service worker with fetch handler — all present once
this is deployed. Verify in Chrome DevTools → Application → Manifest,
and Lighthouse → PWA/installable checks.

## Android app package (TWA via Bubblewrap)

A Trusted Web Activity wraps the live PWA in a real Android app
(APK/AAB) with no browser UI. It loads the production site, so the
PWA above must be **deployed first**.

Prerequisites on the build machine: Node.js, JDK 17, Android SDK
(command-line tools + platform-tools + build-tools). This VM has none
of JDK/Android SDK, so no APK was built here.

```bash
npm install -g @bubblewrap/cli
bubblewrap doctor          # verifies JDK + Android SDK
mkdir social-twa && cd social-twa
bubblewrap init --manifest https://social-platform-gez2.onrender.com/manifest.webmanifest
```

During `init` choose (examples — owner decides):
- Application name: `Social`
- Package name: e.g. `com.ahmedhelal.social` (permanent once published)
- Display mode: `standalone`, orientation: `portrait`
- Signing key: **create a new keystore and keep it + its passwords
  backed up privately, forever.** Losing it means you can never update
  the app under the same package name. Never commit it to git.

```bash
bubblewrap build           # produces app-release-signed.apk + .aab
bubblewrap fingerprint     # prints the signing cert SHA-256 fingerprint
```

Then Digital Asset Links: edit
`client/public/.well-known/assetlinks.json`, replace
`REPLACE_WITH_PACKAGE_NAME` with the package name and
`REPLACE_WITH_SIGNING_CERT_SHA256_FINGERPRINT` with the fingerprint
from `bubblewrap fingerprint` (for Play Store, use the Play App Signing
fingerprint from Play Console instead/additionally), deploy, and verify:

```
https://social-platform-gez2.onrender.com/.well-known/assetlinks.json
```

Without a matching assetlinks file the TWA shows a browser address bar.

### Where an Android package can be published

- **Direct APK download** from any page/file host — free, users allow
  "install unknown apps". No store review.
- **Google Play** — one-time $25 developer registration (not free),
  AAB upload, review required.
- **Amazon Appstore / Samsung Galaxy Store / Huawei AppGallery** —
  free developer accounts at time of writing; each has its own review.
  Verify current terms before relying on them.
- F-Droid is not a fit for a TWA (apps must build from open source).

## iOS reality

There is **no free route into the Apple App Store**: the Apple
Developer Program is $99/year, and even TestFlight needs it. No code
change avoids that fee. The free iPhone path is the PWA:
Safari → Share → Add to Home Screen. It runs full-screen with the
icon/splash above, and Web Push works on iOS 16.4+ for installed PWAs
(user must enable notifications in Settings after installing).
A Capacitor wrapper would still need the paid Apple account + a Mac
(or paid CI) to sign and submit, so it only makes sense if/when the
$99/year is acceptable.

## Remaining owner steps

1. Deploy this PWA change (normal publish flow), then test install on
   an Android phone (Chrome banner / Settings → Install app) and an
   iPhone (Safari → Share → Add to Home Screen).
2. Decide package name; generate + privately back up the keystore.
3. Build with Bubblewrap on a machine with JDK 17 + Android SDK,
   fill in `assetlinks.json`, redeploy, verify no address bar in app.
4. Choose distribution: direct APK (free), free third-party stores,
   or Play ($25 once). iOS stays PWA unless Apple fee is paid.
