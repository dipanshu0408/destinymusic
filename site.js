// Destiny Music public website: the shared header and footer, and the public bot info every page uses.
// Pages: /welcome (landing), /premium, /status, /commands, /faq, /legal, /privacy, /terms, /cookies, /licenses.

export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, children = []) {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (value === undefined || value === null || value === false) continue;
		if (key === "class") node.className = value;
		else if (key === "text") node.textContent = value;
		else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
		else node.setAttribute(key, value === true ? "" : value);
	}
	for (const child of [].concat(children)) {
		if (child === null || child === undefined || child === false) continue;
		node.append(typeof child === "string" ? document.createTextNode(child) : child);
	}
	return node;
}

export function svg(path, size = 20) {
	const ns = "http://www.w3.org/2000/svg";
	const icon = document.createElementNS(ns, "svg");
	icon.setAttribute("viewBox", "0 0 24 24");
	icon.setAttribute("width", String(size));
	icon.setAttribute("height", String(size));
	icon.setAttribute("aria-hidden", "true");
	const shape = document.createElementNS(ns, "path");
	shape.setAttribute("d", path);
	icon.append(shape);
	return icon;
}

export async function getJson(path) {
	const response = await fetch(path, { headers: { accept: "application/json" }, credentials: "same-origin" });
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`);
	return data;
}

export const ICONS = {
	discord:
		"M19.6 5.3A17 17 0 0 0 15.4 4l-.5 1.1a15.7 15.7 0 0 0-5.8 0L8.6 4a17 17 0 0 0-4.2 1.3C1.7 9.3 1 13.2 1.3 17a17 17 0 0 0 5.2 2.6l1.1-1.8a11 11 0 0 1-1.7-.8l.4-.3a12.2 12.2 0 0 0 11.4 0l.4.3-1.7.8 1.1 1.8a17 17 0 0 0 5.2-2.6c.4-4.4-.7-8.3-2.9-11.7ZM8.5 14.7c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9.9 1.9 2.1-.8 2.1-1.9 2.1Zm7 0c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9.9 1.9 2.1-.8 2.1-1.9 2.1Z",
	plus: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z",
	menu: "M3 6h18v2H3zm0 5h18v2H3zm0 5h18v2H3z",
	close: "M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z",
	mail: "M3 5h18v14H3zm2 2v.5l7 4.4 7-4.4V7zm14 2.9-7 4.4-7-4.4V17h14z",
	globe: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm6.9 9h-3a15.7 15.7 0 0 0-1.3-6A8 8 0 0 1 18.9 11zM12 4.1c.9 1.2 1.7 3.6 1.9 6.9h-3.8c.2-3.3 1-5.7 1.9-6.9zM9.4 5a15.7 15.7 0 0 0-1.3 6h-3A8 8 0 0 1 9.4 5zM5.1 13h3a15.7 15.7 0 0 0 1.3 6A8 8 0 0 1 5.1 13zm6.9 6.9c-.9-1.2-1.7-3.6-1.9-6.9h3.8c-.2 3.3-1 5.7-1.9 6.9zm2.6-.9a15.7 15.7 0 0 0 1.3-6h3a8 8 0 0 1-4.3 6z",
};

let infoPromise = null;
/** The bot's public info: name, server count, invite link, site links and sign-in methods. */
export function publicInfo() {
	infoPromise ??= getJson("/api/public").catch(() => ({
		bot: null,
		servers: 0,
		playing: 0,
		songsPlayed: 0,
		invite: null,
		site: { website: null, supportEmail: null, supportServer: null, operator: null, socials: [] },
		login: { discord: true, password: false },
	}));
	return infoPromise;
}

let sessionPromise = null;
export function session() {
	sessionPromise ??= getJson("/api/session").catch(() => null);
	return sessionPromise;
}

export const plural = (count, word) => `${Number(count).toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

const NAV = [
	{ href: "/welcome#features", label: "Features", match: null },
	{ href: "/premium", label: "Premium", match: "/premium" },
	{ href: "/commands", label: "Commands", match: "/commands" },
	{ href: "/leaderboard", label: "Leaderboard", match: "/leaderboard" },
	{ href: "/status", label: "Status", match: "/status" },
	{ href: "/faq", label: "FAQ", match: "/faq" },
];

/** The sign-in button: Discord, the owner password on the landing page, or "Open the dashboard". */
function loginLink(info, signedIn, className) {
	if (signedIn) return el("a", { class: className, href: "/" }, "Open the dashboard");
	if (info.login.discord) {
		return el("a", { class: className, href: "/auth/discord" }, [svg(ICONS.discord, 18), "Log in with Discord"]);
	}
	return el("a", { class: className, href: "/welcome#signin" }, "Log in");
}

function renderHeader(info, signedIn) {
	const header = $("site-header");
	if (!header) return;
	const here = location.pathname;
	const links = NAV.map((item) =>
		el("a", { href: item.href, "aria-current": item.match && here === item.match ? "page" : null }, item.label),
	);
	const toggle = el(
		"button",
		{ type: "button", class: "nav-toggle", "aria-expanded": "false", "aria-controls": "site-nav", "aria-label": "Show the menu" },
		svg(ICONS.menu, 22),
	);
	const nav = el("nav", { id: "site-nav", class: "masthead-nav", "aria-label": "Site" }, [...links, loginLink(info, signedIn, "btn btn-quiet")]);
	toggle.addEventListener("click", () => {
		const open = !header.classList.contains("nav-open");
		header.classList.toggle("nav-open", open);
		toggle.setAttribute("aria-expanded", String(open));
		toggle.setAttribute("aria-label", open ? "Hide the menu" : "Show the menu");
		toggle.replaceChildren(svg(open ? ICONS.close : ICONS.menu, 22));
	});
	nav.addEventListener("click", (event) => {
		if (event.target.closest("a") && header.classList.contains("nav-open")) toggle.click();
	});
	header.replaceChildren(
		el("a", { class: "brand", href: "/welcome", "aria-label": "Destiny Music home" }, [
			el("img", { src: "/logo.svg", alt: "", width: "32", height: "32" }),
			el("span", { text: "Destiny Music" }),
		]),
		toggle,
		nav,
	);
}

const STATUS_TEXT = {
	up: "All systems normal",
	degraded: "Some parts are slow or down",
	down: "Music is down right now",
	maintenance: "Down for maintenance",
};

function column(title, items) {
	const links = items.filter(Boolean);
	if (!links.length) return null;
	return el("div", { class: "footer-col" }, [el("h2", { text: title }), el("ul", {}, links.map((link) => el("li", {}, link)))]);
}

function renderFooter(info, signedIn) {
	const footer = $("site-footer");
	if (!footer) return;
	const site = info.site;
	const external = (href, text) => el("a", { href, target: "_blank", rel: "noopener" }, text);
	const statusPill = el("a", { class: "status-pill", href: "/status" }, [el("span", { class: "status-dot" }), el("span", { text: "System status" })]);

	footer.replaceChildren(
		el("div", { class: "footer-top" }, [
			el("div", { class: "footer-brand" }, [
				el("a", { class: "brand", href: "/welcome" }, [el("img", { src: "/logo.svg", alt: "", width: "28", height: "28" }), el("span", { text: "Destiny Music" })]),
				el("p", { text: "A music bot for Discord that the whole server can run. Free, with Premium for more." }),
				info.invite
					? el("a", { class: "btn btn-amber btn-small", href: info.invite, target: "_blank", rel: "noopener" }, [svg(ICONS.plus, 18), "Add to Discord"])
					: null,
				site.socials.length
					? el(
							"ul",
							{ class: "socials", "aria-label": "Destiny Music on social media" },
							site.socials.map((social) => el("li", {}, external(social.url, social.name))),
						)
					: null,
			]),
			column("Product", [
				el("a", { href: "/welcome#features" }, "Features"),
				el("a", { href: "/premium" }, "Premium"),
				el("a", { href: "/commands" }, "Commands"),
				el("a", { href: "/leaderboard" }, "Leaderboard"),
				el("a", { href: "/status" }, "Status"),
				el("a", { href: "/" }, signedIn ? "Open the dashboard" : "Dashboard"),
			]),
			column("Help", [
				el("a", { href: "/faq" }, "FAQ"),
				site.supportServer ? external(site.supportServer, "Support server") : null,
				site.supportEmail ? el("a", { href: `mailto:${site.supportEmail}` }, site.supportEmail) : null,
				site.website ? external(site.website, "Main website") : null,
			]),
			column("Legal", [
				el("a", { href: "/legal" }, "Legal and ownership"),
				el("a", { href: "/privacy" }, "Privacy policy"),
				el("a", { href: "/terms" }, "Terms of service"),
				el("a", { href: "/cookies" }, "Cookie notice"),
				el("a", { href: "/licenses" }, "Licenses and credits"),
			]),
		]),
		el("div", { class: "footer-bottom" }, [
			el("p", {
				text: `© ${new Date().getFullYear()} ${site.operator ?? "Team Destiny"}. Destiny Music and its logo belong to Team Destiny. Not made by or affiliated with Discord, YouTube, Spotify, Apple, Deezer or SoundCloud.`,
			}),
			statusPill,
		]),
	);

	// The status pill colours itself from the status page's data.
	getJson("/api/public/status")
		.then((status) => {
			statusPill.dataset.state = status.overall;
			statusPill.lastChild.textContent = STATUS_TEXT[status.overall] ?? "System status";
		})
		.catch(() => undefined);
}

/** Fills in the legal pages' contact details and the operator's name. */
function fillSiteText(info) {
	const site = info.site;
	for (const node of document.querySelectorAll("[data-site='operator']")) node.textContent = site.operator ?? "the people who run this Destiny Music bot";
	for (const node of document.querySelectorAll("[data-site='contact']")) {
		const parts = [];
		if (site.supportEmail) parts.push(el("a", { href: `mailto:${site.supportEmail}` }, site.supportEmail));
		if (site.supportServer) parts.push(el("a", { href: site.supportServer, target: "_blank", rel: "noopener" }, "our support server"));
		node.replaceChildren(...(parts.length ? parts.flatMap((part, index) => (index ? [" or ", part] : [part])) : ["the bot owner in its support server"]));
	}
	for (const node of document.querySelectorAll("[data-site='support-link']")) {
		if (site.supportServer) node.href = site.supportServer;
		else node.hidden = true;
	}
	for (const node of document.querySelectorAll("[data-site='email-link']")) {
		if (site.supportEmail) node.href = `mailto:${site.supportEmail}`;
		else node.hidden = true;
	}
	for (const node of document.querySelectorAll(".js-invite")) {
		if (info.invite) {
			node.href = info.invite;
			node.target = "_blank";
			node.rel = "noopener";
		} else if (node.classList.contains("btn")) node.hidden = true;
	}
}

/** Every public page calls this once. Resolves with { info, signedIn }. */
export async function initSite() {
	const [info, current] = await Promise.all([publicInfo(), session()]);
	const signedIn = Boolean(current?.authenticated);
	renderHeader(info, signedIn);
	renderFooter(info, signedIn);
	fillSiteText(info);
	return { info, signedIn, session: current };
}
