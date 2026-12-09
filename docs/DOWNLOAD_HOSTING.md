# Download page & APK hosting

The public `/download` page promotes the Android APK and iPhone
Add-to-Home-Screen install. The download button URL lives in
`client/src/lib/downloadApp.ts`:

- Default: `https://github.com/ahmedhelalll421/social-platform/releases/latest/download/Social.apk`
- Override at build time with `VITE_APK_URL` if hosting moves.

## Why GitHub Releases (chosen route)

- Free, no card, stable direct-download URL, works for a public repo.
- The APK binary cannot travel through the UTF-8 snapshot push, and
  Render's filesystem is ephemeral, so the file must live outside the repo.
- `releases/latest/download/Social.apk` always resolves to the newest
  release's asset named exactly `Social.apk` — publishing a new version
  needs **no code change and no site deploy**.
- Alternatives considered: Cloudinary raw upload (works, but URL changes
  per upload and burns media credits); serving from Render via build-time
  fetch (extra moving part, same GitHub source anyway).

## Status

⚠️ **The first release still needs to be created.** The GitHub connector
available to Muse has no release/asset-upload operation, so this step is
done in the browser by the account owner (or a future browser task with
the APK file granted):

1. Open https://github.com/ahmedhelalll421/social-platform/releases/new
   (sign in as **ahmedhelalll421**).
2. Tag: `v1.0.3` · Title: `Social for Android 1.0.3`.
3. Attach the file `releases/Social-webview.apk` and **rename the asset
   to `Social.apk`** (GitHub lets you edit the asset name after upload;
   if not, rename the file before attaching).
4. Publish the release (not draft, not pre-release — `latest` skips those).
5. Verify: open the default URL above in a private window — it should
   download `Social.apk` (~0.4 MB) without sign-in.

Until step 4 is done, the download button on `/download` will 404.
Do not publish the download page before the release exists.

## Each new app version

1. Build + sign the APK (same keystore — see `android-webview/README.md`).
2. Bump `APP_VERSION` / `APK_SIZE` in `client/src/lib/downloadApp.ts`
   and publish the site.
3. Create a new GitHub release (tag `vX.Y.Z`) with asset `Social.apk`.
   The `latest` URL picks it up automatically.

## Notes

- Keep the keystore backed up privately; losing it means users cannot
  upgrade in place (see `.android-signing/` warning in PWA_ANDROID_IOS.md).
- If Google Play / Huawei AppGallery listings go live later, point the
  button (or add store badges) via `VITE_APK_URL` / a small page edit.
