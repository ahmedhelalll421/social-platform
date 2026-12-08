// Service worker — Web Push receiver.
// Registered from client/src/lib/push.ts (only when the browser supports
// service workers + PushManager). Handles:
//   push              -> showNotification(title, body, icon, url, tag)
//   notificationclick -> focus an open app tab, or open the notification URL
// No fetch caching here: this worker exists only for push.
'use strict';

/* eslint-disable no-restricted-globals */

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
    icon: '/favicon.svg',
    badge: '/favicon.svg',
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
