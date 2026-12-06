// Catnip – Service Worker: Offline-Hülle und Benachrichtigungen im Browser / auf dem iPhone.
const VERSION = "catnip-v3";
const SHELL = ["/", "/index.html", "/styles.css?v=3", "/care.js?v=3", "/app.js?v=3", "/manifest.webmanifest", "/icon.svg", "/miau.mp3"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Netz zuerst (damit Änderungen sofort ankommen), Cache nur als Rückfall ohne Internet.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)).catch(() => {}); }
      return res;
    }).catch(() => caches.match(e.request).then((hit) => hit || caches.match("/index.html")))
  );
});

self.addEventListener("push", (e) => {
  let d = { title: "Catnip", body: "" };
  try { if (e.data) d = Object.assign(d, e.data.json()); } catch { if (e.data) d.body = e.data.text(); }
  e.waitUntil((async () => {
    const list = await clients.matchAll({ type: "window", includeUncontrolled: true });
    list.forEach((c) => c.postMessage({ type: "push", data: d.data || {} }));
    await self.registration.showNotification(d.title || "Catnip", {
      body: d.body || "", icon: "/icon-192.png", badge: "/icon-192.png", tag: d.tag || undefined, renotify: !!d.tag,
      data: d.data || {},
    });
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  const tab = d.type === "message" || d.type === "test" ? "chat" : "cal";
  const target = "/?tab=" + tab + (d.day ? "&day=" + encodeURIComponent(d.day) : "");
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if ("focus" in c) { c.postMessage({ type: "open", tab, day: d.day || null }); return c.focus(); }
    }
    return clients.openWindow(target);
  }));
});
