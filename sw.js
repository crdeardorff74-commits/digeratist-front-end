// Digeratist: The Soundtracks — service worker.
// APP_VERSION must match PAGE_VERSION in index.html (a mismatch causes a
// refresh loop). /release and /rel bump both together.
importScripts('/config.js');

const APP_VERSION = '1.04';
const CACHE_NAME = `${PROJECT_SLUG}-v${APP_VERSION}`;

const CORE_ASSETS = [
    '/',
    '/index.html',
    '/styles.css',
    '/config.js',
    '/audience.js',
    '/i18n.js',
    '/settings.js',
    '/tracking.js',
    '/catalog.js',
    '/ratings.js',
    '/queue.js',
    '/player.js',
    '/lyrics.js',
    '/lyric-editor.js',
    '/share.js',
    '/controls-config.js',
    '/touch-controls.js',
    '/blogs.js',
    '/digeratist.js',
    '/manifest.json',
    '/favicon.ico',
    '/icons/icon-192x192.png',
    '/icons/icon-512x512.png',
    '/fonts/BebasNeue-latin.woff2',
];

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        // Per-asset add: one missing file must not empty the whole precache.
        await Promise.all(CORE_ASSETS.map(async (url) => {
            try { await cache.add(url); } catch (err) { console.log('PWA: precache failed', url, err); }
        }));
    })());
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((names) => Promise.all(names.filter((n) => n.startsWith(PROJECT_SLUG + '-') && n !== CACHE_NAME).map((n) => caches.delete(n))))
            .then(() => self.clients.claim())
            .then(() => self.clients.matchAll({ type: 'window' }))
            .then((clients) => clients.forEach((c) => c.postMessage({ type: 'SW_UPDATED', version: APP_VERSION })))
    );
});

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'GET_VERSION') {
        event.source.postMessage({ type: 'SW_VERSION', version: APP_VERSION });
    }
});

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    if (event.request.method !== 'GET' || !url.protocol.startsWith('http')) return;
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return;
    // Only this site's own files are cached. Songs (music host, range
    // requests, ~5 MB each), covers and the API go straight to the network
    // and the browser's own HTTP cache.
    if (url.origin !== self.location.origin) return;

    // Stale-while-revalidate.
    event.respondWith(
        caches.match(event.request).then((cached) => {
            const network = fetch(event.request).then((response) => {
                if (response.ok) {
                    const copy = response.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
                }
                return response;
            });
            if (cached) { network.catch(() => {}); return cached; }
            return network;
        })
    );
});
