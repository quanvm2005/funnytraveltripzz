/* Lets the installed app open offline. On each release raise VERSION here and the ?v= numbers in index.html, so nobody gets a mix of old and new files. */
const VERSION = 'ftt-10';
const SHELL = ['./', 'globezz.js?v=10', 'account.js?v=10', 'trip.js?v=10', 'organize.js?v=10', 'manifest.json', 'icons/icon-192.png', 'data/countries.json'];
const LIBRARIES = ['cdn.tailwindcss.com', 'unpkg.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
    e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
    e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('ftt-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
const keep = async (key, res) => {
    if (res.ok || res.type === 'opaque') { const copy = res.clone(); (await caches.open(VERSION)).put(key, copy).catch(() => {}); }
    return res;
};
self.addEventListener('fetch', e => {
    const req = e.request, url = new URL(req.url);
    if (req.method !== 'GET') return;
    const ours = url.origin === location.origin;
    const library = LIBRARIES.includes(url.hostname) || (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'));
    if (!ours && !library) return;                      // Firebase traffic is never cached
    if (req.mode === 'navigate') {                      // page: newest first, saved copy when offline
        e.respondWith(fetch(req.url, { cache: 'no-cache' }).then(r => keep('./', r)).catch(() => caches.match('./')));
    } else if (ours && !url.pathname.includes('/data/') && !url.pathname.includes('/icons/')) {
        e.respondWith(fetch(req).then(r => keep(req, r)).catch(() => caches.match(req)));
    } else {                                            // maps, icons, libraries: saved copy first, refreshed in the background
        const fresh = fetch(req).then(r => keep(req, r));
        e.waitUntil(fresh.catch(() => {}));
        e.respondWith(caches.match(req).then(hit => hit || fresh));
    }
});
