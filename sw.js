// Destiny Music service worker: makes the dashboard installable and shows a friendly page offline.
// It never caches API answers, sign-in or the live connection: the dashboard always shows fresh data.
const CACHE = "destiny-shell-v20";
const SHELL = [
	"/offline.html",
	"/styles.css",
	"/favicon.svg",
	"/logo.svg",
	"/icons/icon-192.png",
];
const STATIC = new Set([
	"/styles.css",
	"/app.js",
	"/common.js",
	"/webplayer.js",
	"/setup.js",
	"/push.js",
	"/extras.js",
	"/playerbar.js",
	"/playlists.js",
	"/catalog.js",
	"/home.js",
	"/recap.js",
	"/autoplay.js",
	"/landing.js",
	"/site.css",
	"/site.js",
	"/site-page.js",
	"/status.js",
	"/commands.js",
	"/premium.js",
	"/analytics.js",
	"/favicon.svg",
	"/logo.svg",
	"/manifest.webmanifest",
	"/icons/icon-192.png",
	"/icons/icon-512.png",
	"/icons/maskable-512.png",
	"/icons/apple-touch-icon.png",
]);

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll(SHELL))
			.then(() => self.skipWaiting()),
	);
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("fetch", (event) => {
	const request = event.request;
	if (request.method !== "GET") return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	// Pages: always from the network; the offline page only when there is no connection.
	if (request.mode === "navigate") {
		event.respondWith(fetch(request).catch(() => caches.match("/offline.html")));
		return;
	}
	// The app's own files: network first (so updates show at once), the last copy when offline.
	if (STATIC.has(url.pathname)) {
		event.respondWith(
			fetch(request)
				.then((response) => {
					if (response.ok) {
						const copy = response.clone();
						caches.open(CACHE).then((cache) => cache.put(request, copy));
					}
					return response;
				})
				.catch(() => caches.match(request).then((hit) => hit ?? Response.error())),
		);
	}
	// Everything else (the API, sign-in, artwork) goes straight to the network.
});

// Notifications (dedications for you, scheduled music): sent by the bot, shown here.
self.addEventListener("push", (event) => {
	let message = { title: "Destiny Music", body: "", url: "/" };
	try {
		message = { ...message, ...event.data.json() };
	} catch {
		// A message without JSON: show the default.
	}
	event.waitUntil(
		self.registration.showNotification(message.title, {
			body: message.body,
			tag: message.tag,
			icon: "/icons/icon-192.png",
			badge: "/icons/icon-192.png",
			data: { url: typeof message.url === "string" && message.url.startsWith("/") ? message.url : "/" },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const url = new URL(event.notification.data?.url ?? "/", self.location.origin).href;
	event.waitUntil(
		self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
			const open = windows.find((client) => client.url.startsWith(self.location.origin));
			if (open) return open.navigate(url).then((client) => client?.focus());
			return self.clients.openWindow(url);
		}),
	);
});
