// Service worker — PWA app shell + Web Push receiver.
// Registered on every load from client/src/main.tsx (production only);
// push subscription flow lives in client/src/lib/push.ts.
//
// Caching strategy (safe by design):
//   navigations      network-first; offline -> cached app shell, else /offline.html
//   /assets/*        cache-first (content-hashed, immutable)
//   icons/manifest   stale-while-revalidate
//   /api/*, /socket.io/*, /uploads/*, non-GET, cross-origin
//                    NEVER intercepted/cached — private data and realtime
//                    traffic always go straight to the network.
// Bump VERSION when the precache list or strategy changes; old caches
// are deleted on activate.
'use strict';

/* eslint-disable no-restricted-globals */

const VERSION = 'v1';
const SHELL_CACHE = `social-shell-${VERSION}`;
const ASSET_CACHE = `social-assets-${VERSION}`;
const PRECACHE = [
  '/offline.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== SHELL_CACHE && k !== ASSET_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/socket.io/') ||
    url.pathname.startsWith('/uploads/')
  ) return;

  // Page navigations: fresh HTML when online (never a stale shell after
  // a deploy), cached shell / offline page when not.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/', copy));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (await cache.match('/')) || (await cache.match('/offline.html'));
        })
    );
    return;
  }

  // Hashed build assets: cache-first, they never change under a name.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
      })
    );
    return;
  }

  // Icons, manifest, favicon, splash: stale-while-revalidate.
  if (
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/splash/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/favicon.svg'
  ) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        const network = fetch(request)
          .then((response) => {
            if (response.ok) cache.put(request, response.clone());
            return response;
          })
          .catch(() => hit);
        return hit || network;
      })
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'Social';
  const body = data.body || '';
  const url = data.url || '/';
  const isCall = data.type === 'incoming_call';
  const options = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || 'social-notification',
    data: { url },
    // Incoming calls must actually ring: vibrate, stay until tapped,
    // and re-alert even if a previous notification with the tag exists.
    ...(isCall ? { vibrate: [300, 150, 300, 150, 300], requireInteraction: true, renotify: true } : {}),
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  const target = new URL(url, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          // Focus an existing tab and navigate it to the notification URL.
          client.navigate(target);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return undefined;
    })
  );
});
