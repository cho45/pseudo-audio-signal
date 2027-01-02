const CACHE_NAME = 'g227-signal-v3';

const LOCAL_ASSETS = [
	'./',
	'./index.html',
	'./script.js',
	'./g227-filter.js',
	'./measurement-utils.js',
	'./spectrum-utils.js',
	'./noise-node.js',
	'./noise-processor.js',
	'./meter-core.js',
	'./meter-node.js',
	'./meter-processor.js',
	'./wav-generator.js',
	'./wav-worker.js',
	'./vendor/vue.esm-browser.prod.js',
	'./manifest.webmanifest',
	'./icon.svg',
];

self.addEventListener('install', (event) => {
	event.waitUntil((async () => {
		const cache = await caches.open(CACHE_NAME);
		await cache.addAll(LOCAL_ASSETS);
		await self.skipWaiting();
	})());
});

self.addEventListener('activate', (event) => {
	event.waitUntil((async () => {
		const keys = await caches.keys();
		await Promise.all(
			keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
		);
		await self.clients.claim();
	})());
});

self.addEventListener('fetch', (event) => {
	const request = event.request;
	if (request.method !== 'GET') return;

	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	// Same-origin app assets: network-first with cache fallback for offline support
	event.respondWith((async () => {
		const cache = await caches.open(CACHE_NAME);
		try {
			const res = await fetch(request);
			if (res.ok) {
				await cache.put(request, res.clone());
			}
			return res;
		} catch {
			const cached = await cache.match(request);
			if (cached) return cached;
			if (request.mode === 'navigate') {
				const fallback = await cache.match('./index.html');
				if (fallback) return fallback;
			}
			throw new Error(`Offline and uncached: ${request.url}`);
		}
	})());
});
