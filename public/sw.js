// Digital SchoolVerse service worker.
// Kept deliberately simple: it does not cache pages or data, so the
// portal can never serve a stale version. It exists so the app meets
// the installability requirements on browsers that ask for one, and
// so future offline work has a place to live.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Pass every request straight through to the network.
self.addEventListener("fetch", () => {
  return;
});

// Phone push notifications (Web Push, migration 0053). The payload
// is { title, body, link, icon } from /api/push/send.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || "Digital SchoolVerse";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "You have a new notification.",
      icon: data.icon || "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { link: data.link || "/" },
      // Emergency alarm payloads ask to stay on screen and vibrate
      // long; normal notifications carry none of these fields.
      ...(data.requireInteraction ? { requireInteraction: true } : {}),
      ...(data.renotify ? { renotify: true } : {}),
      ...(data.tag ? { tag: data.tag } : {}),
      ...(Array.isArray(data.vibrate) ? { vibrate: data.vibrate } : {}),
    }),
  );
});

// Tapping a notification opens the portal at the linked page,
// reusing an open window when there is one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || "/";
  const url = new URL(link, self.location.origin).href;
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (new URL(client.url).origin === self.location.origin) {
            client.focus();
            if ("navigate" in client) client.navigate(url);
            return;
          }
        }
        return self.clients.openWindow(url);
      }),
  );
});
