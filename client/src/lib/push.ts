// Web Push subscription helper (browser side).
// Flow: fetch VAPID public key -> register /sw.js -> pushManager.subscribe
// -> POST subscription to the server. All steps degrade gracefully when
// PushManager / service workers are unavailable (HTTP-only page, old
// browser, private mode, ...): callers get a clear `supported: false` /
// human-readable error instead of a crash.
import { api } from './api'

export interface PushStatus {
  supported: boolean
  permission: NotificationPermission | 'unsupported'
  subscribed: boolean
  reason?: string
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = window.atob(b64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

async function getRegistration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register('/sw.js')
}

export async function getPushStatus(): Promise<PushStatus> {
  if (!isPushSupported()) {
    return { supported: false, permission: 'unsupported', subscribed: false, reason: 'Push notifications are not supported in this browser (service workers / PushManager unavailable — use HTTPS or a modern browser).' }
  }
  try {
    const reg = await getRegistration()
    const sub = await reg.pushManager.getSubscription()
    return { supported: true, permission: Notification.permission, subscribed: !!sub }
  } catch (e) {
    return { supported: false, permission: Notification.permission, subscribed: false, reason: e instanceof Error ? e.message : 'Could not check push status' }
  }
}

export async function enablePush(): Promise<{ ok: boolean; error?: string }> {
  if (!isPushSupported()) {
    return { ok: false, error: 'Push notifications are not supported in this browser.' }
  }
  try {
    const { publicKey } = await api.vapidPublicKey()
    if (!publicKey) return { ok: false, error: 'Push is not configured on the server yet (no VAPID key).' }
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      return { ok: false, error: permission === 'denied' ? 'Notification permission was denied. Re-enable it in your browser site settings.' : 'Notification permission was not granted.' }
    }
    const reg = await getRegistration()
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
    })
    await api.subscribePush(sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Could not enable push notifications' }
  }
}

export async function disablePush(): Promise<{ ok: boolean; error?: string }> {
  if (!isPushSupported()) return { ok: true }
  try {
    const reg = await getRegistration()
    const sub = await reg.pushManager.getSubscription()
    if (sub) {
      const endpoint = sub.endpoint
      await sub.unsubscribe()
      await api.unsubscribePush(endpoint).catch(() => {})
    } else {
      await api.unsubscribePush().catch(() => {})
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Could not disable push notifications' }
  }
}
