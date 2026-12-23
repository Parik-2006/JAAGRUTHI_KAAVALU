/* Jagruthi Kaavalu service worker: offline app shell + Web Push.
   API responses are never cached, so the app cannot show stale data as live. */
const SHELL = "jk-shell-v4"; // bump when cached static assets (icons, branding) or install logic change (also src/lib/client/offline.ts)
const OFFLINE_URL = "/offline";

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    await c.addAll([OFFLINE_URL, "/pwa/icon-192.png", "/branding/logo-256.png", "/manifest.webmanifest"]);
    // The offline page is a Next.js page: without its scripts and styles it cannot hydrate offline
    // and Next replaces it with "Application error". Precache every /_next/static asset it references.
    const res = await c.match(OFFLINE_URL);
    const html = res ? await res.text() : "";
    const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+)"/g)].map((m) => m[1]))];
    await c.addAll(assets);
    // Phase 5: fonts and other media referenced from the precached CSS (url(...)) so the offline guide renders
    // in Kannada and Hindi scripts without a network. Best effort: a missing file must not abort install.
    const media = new Set();
    for (const a of assets.filter((x) => x.endsWith(".css"))) {
      const css = await (await c.match(a))?.text() ?? "";
      for (const m of css.matchAll(/url\(\s*["']?([^"')]+?)["']?\s*\)/g)) {
        if (m[1].startsWith("data:")) continue;
        const u = new URL(m[1], new URL(a, self.location.origin));
        if (u.origin !== self.location.origin || !u.pathname.startsWith("/_next/static/")) continue;
        // Fonts: only WOFF2 for the scripts the app uses (Latin, Devanagari, Kannada), not every subset.
        if (/\.(woff2?|ttf|otf)$/.test(u.pathname) && !/\/[^/]*(latin|devanagari|kannada)-\d{3}-[^/]*\.woff2$/.test(u.pathname)) continue;
        media.add(u.pathname);
      }
    }
    await Promise.all([...media].map((u) => c.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL)));
    return;
  }
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || url.pathname.startsWith("/pwa/") || url.pathname.startsWith("/branding/")) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); return res;
    })));
  }
});
self.addEventListener("push", (e) => {
  let d = { title: "Jagruthi Kaavalu", body: "", url: "/app/alerts", tag: "jk" };
  try { d = { ...d, ...e.data.json() }; } catch (_) { /* plain text */ }
  e.waitUntil(self.registration.showNotification(d.title, {
    body: d.body, tag: d.tag, renotify: true, requireInteraction: true, icon: "/pwa/icon-192.png", badge: "/icons/icon-192.png", data: { url: d.url },
  }));
});
// Clicking only opens the app's alert page. It never performs a shut-off.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || "/app/alerts", location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.startsWith(location.origin)) { c.navigate(target); return c.focus(); }
    return self.clients.openWindow(target);
  }));
});
