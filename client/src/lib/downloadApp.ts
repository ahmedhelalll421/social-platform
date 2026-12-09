// Android app download configuration.
//
// The APK binary cannot travel through the UTF-8 snapshot push, so it is
// hosted as a GitHub Release asset (see docs/DOWNLOAD_HOSTING.md).
// Default URL = the "latest release" asset named Social.apk, so publishing
// a new version only means uploading a new release — no code change.
// Override at build time with VITE_APK_URL if hosting ever moves.
export const APK_URL: string =
  (import.meta.env.VITE_APK_URL as string | undefined) ||
  'https://github.com/ahmedhelalll421/social-platform/releases/latest/download/Social.apk'

export const APP_VERSION = '1.0.3'
export const APK_SIZE = '0.4 MB'
export const ANDROID_MIN = 'Android 7.0 or newer'

export const DOWNLOAD_PAGE_URL = 'https://social-platform-gez2.onrender.com/download'
