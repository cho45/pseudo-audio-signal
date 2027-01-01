const CACHE_NAME = 'g227-signal-v1';
const VUE_URL = 'https://cdn.jsdelivr.net/npm/vue@3.5.17/dist/vue.esm-browser.js';
const VUE_INTEGRITY = 'sha384-iiMmKVtbXgvvOwmjaZS6v2/rS5xQGBMdLsxKEEvf5MSurYAHThcqnGK8vellmwkO';

const LOCAL_ASSETS = [
	'./',
	'./index.html',
	'./script.js',
	'./g227-filter.js',
	'./measurement-utils.js',
	'./spectrum-utils.js',
	'./noise-node.js',
	'./noise-processor.js',
	'./wav-generator.js',
	'./wav-worker.js',
	'./manifest.webmanifest',
	'./icon.svg',
];

self.addEventListener('install', (event) => {
	event.waitUntil((async () => {
		const cache = await caches.open(CACHE_NAME);
		await cache.addAll(LOCAL_ASSETS);

		const vueRes = await fetch(VUE_URL, { mode: 'cors', integrity: VUE_INTEGRITY });
		if (!vueRes.ok) {
			throw new Error(`Failed to cache Vue CDN: ${vueRes.status}`);
		}
		await cache.put(VUE_URL, vueRes);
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

	// SRI-verified Vue CDN: cache-first (immutable versioned asset)
	if (request.url === VUE_URL) {
		event.respondWith((async () => {
			const cache = await caches.open(CACHE_NAME);
			const cached = await cache.match(VUE_URL);
			if (cached) return cached;

			const res = await fetch(VUE_URL, { mode: 'cors', integrity: VUE_INTEGRITY });
			if (res.ok) {
				await cache.put(VUE_URL, res.clone());
			}
			return res;
		})());
		return;
	}

	// Google Fonts: stale-while-revalidate with empty fallback when offline
	if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
		event.respondWith((async () => {
			const cache = await caches.open(CACHE_NAME);
			const cached = await cache.match(request);
			const networkFetch = fetch(request)
				.then((res) => {
					if (res.ok) {
						cache.put(request, res.clone());
					}
					return res;
				})
				.catch(() => null);

			if (cached) return cached;
			const networkRes = await networkFetch;
			return networkRes || new Response('', { status: 200 });
		})());
		return;
	}

	// Same-origin app assets: network-first with cache fallback for offline support
	if (url.origin === self.location.origin) {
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
	}
});
