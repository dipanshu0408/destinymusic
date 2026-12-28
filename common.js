// Shared helpers for the Destiny Music dashboard pages. No build step, no dependencies.
// All server text is inserted with textContent, never innerHTML.

export const $ = (id) => document.getElementById(id);

// Settings saved in the browser before the rename to Destiny Music: moved to their new names once.
for (const [old, now] of [["fusion-bar-guild", "destiny-bar-guild"], ["fusion-play-in", "destiny-play-in"], ["fusion.webplayer.v1", "destiny.webplayer.v1"]]) {
	try {
		const value = localStorage.getItem(old);
		if (value !== null && localStorage.getItem(now) === null) localStorage.setItem(now, value);
		localStorage.removeItem(old);
	} catch {
		// Storage can be blocked; nothing to move then.
	}
}

let onUnauthorized = () => {};
/** What to do when the server says the session ended (show the sign-in screen). */
export function setUnauthorizedHandler(handler) {
	onUnauthorized = handler;
}

// ---------------------------------------------------------------- api

export class ApiError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

export async function api(path, { method = "GET", body } = {}) {
	const init = { method, headers: { "x-destiny-dashboard": "1" }, credentials: "same-origin" };
	if (body !== undefined) {
		init.headers["content-type"] = "application/json";
		init.body = JSON.stringify(body);
	}
	let response;
	try {
		response = await fetch(path, init);
	} catch {
		throw new ApiError(0, "Can't reach the bot. Is it running?");
	}
	let data = null;
	try {
		data = await response.json();
	} catch {
		data = null;
	}
	if (response.status === 401 && path !== "/api/login") {
		onUnauthorized();
		throw new ApiError(401, data?.error ?? "Sign in again.");
	}
	if (!response.ok) throw new ApiError(response.status, data?.error ?? `Request failed (${response.status}).`);
	return data;
}


// ---------------------------------------------------------------- helpers

export function formatTime(ms) {
	if (!Number.isFinite(ms) || ms < 0) ms = 0;
	const total = Math.floor(ms / 1000);
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = String(total % 60).padStart(2, "0");
	return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function formatDuration(ms) {
	const minutes = Math.round(ms / 60000);
	if (minutes < 60) return `${minutes} min`;
	const h = Math.floor(minutes / 60);
	return `${h} h ${minutes % 60} min`;
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export function timeAgo(timestamp) {
	const seconds = Math.round((timestamp - Date.now()) / 1000);
	const steps = [
		[60, "second"],
		[60, "minute"],
		[24, "hour"],
		[7, "day"],
		[4.35, "week"],
		[12, "month"],
		[Number.POSITIVE_INFINITY, "year"],
	];
	let value = seconds;
	for (const [size, unit] of steps) {
		if (Math.abs(value) < size) return relative.format(Math.round(value), unit);
		value /= size;
	}
	return "";
}

export const formatDate = (timestamp) =>
	new Date(timestamp).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export const formatClock = (timestamp) => new Date(timestamp).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/**
 * A picture that didn't load: YouTube's big thumbnails (maxresdefault, sddefault, hq720) are missing for
 * many videos, so fall back to hqdefault, which always exists; anything else becomes an empty tile.
 * One listener for the whole page covers pictures made in code and in the HTML.
 */
function imageFailed(img) {
	const src = img.getAttribute("src") ?? "";
	const smaller = src.replace(/\/(maxresdefault|sddefault|hq720)\.jpg.*$/, "/hqdefault.jpg");
	if (smaller !== src && /^https:\/\/i\.ytimg\.com\//.test(src)) {
		img.src = smaller;
		return;
	}
	img.classList.add("img-failed");
	img.removeAttribute("src");
}

document.addEventListener(
	"error",
	(event) => {
		if (event.target instanceof HTMLImageElement) imageFailed(event.target);
	},
	true,
);

export function el(tag, props = {}, children = []) {
	const node = document.createElement(tag);
	// Google's artwork servers refuse some pictures (429) when asked with this site's address as referrer.
	if (tag === "img") node.referrerPolicy = "no-referrer";
	for (const [key, value] of Object.entries(props)) {
		if (value === undefined || value === null || value === false) continue;
		if (key === "class") node.className = value;
		else if (key === "text") node.textContent = value;
		// CSP forbids inline style attributes; CSSOM custom properties are allowed.
		else if (key === "vars") for (const [name, v] of Object.entries(value)) node.style.setProperty(name, v);
		else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
		else node.setAttribute(key, value === true ? "" : value);
	}
	for (const child of [].concat(children)) if (child) node.append(child);
	return node;
}

export function safeImage(url) {
	return typeof url === "string" && url.startsWith("https://") ? url : null;
}

export function icon(path) {
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
	p.setAttribute("d", path);
	svg.append(p);
	return svg;
}

export const ICONS = {
	play: "M7 4.5v15L19.5 12z",
	up: "M12 6l6 6h-4v6h-4v-6H6z",
	down: "M12 18l-6-6h4V6h4v6h4z",
	remove: "M6 7h12l-1 13H7zm3-3h6l1 2H8z",
	grip: "M9 5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM9 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM9 16a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z",
	copy: "M8 3h11v13h-2V5H8zM5 7h10v14H5z",
};

export function initials(name) {
	return name
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((word) => word[0].toUpperCase())
		.join("");
}

export function setFill(range) {
	const min = Number(range.min) || 0;
	const max = Number(range.max) || 100;
	const pct = max > min ? ((Number(range.value) - min) / (max - min)) * 100 : 0;
	range.style.setProperty("--fill", `${Math.min(100, Math.max(0, pct))}%`);
}

let toastTimer;
export function toast(message, isError = false) {
	const node = $("toast");
	node.textContent = message;
	node.classList.toggle("is-error", isError);
	node.classList.add("is-visible");
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => node.classList.remove("is-visible"), isError ? 5000 : 2400);
}

export function reportError(error) {
	if (error?.status === 401) return;
	toast(error?.message ?? "Something went wrong.", true);
}

export async function copyText(text) {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}
