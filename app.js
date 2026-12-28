// Destiny Music dashboard client. No build step, no dependencies.
// All server text is inserted with textContent, never innerHTML.

import { setupPush } from "/push.js";
import {
	$,
	ApiError,
	api,
	el,
	formatClock,
	formatDate,
	formatDuration,
	formatTime,
	ICONS,
	icon,
	initials,
	reportError,
	safeImage,
	setFill,
	setUnauthorizedHandler,
	timeAgo,
	toast,
} from "/common.js";
import * as webPlayer from "/webplayer.js";
import { openSetup } from "/setup.js";
import { initBotProfile, loadBotProfile } from "/botprofile.js";
import { initExtras, renderExtras } from "/extras.js";
import { barCurrent, barGuild, barLikesChanged, barRoute, barUpdate, initBar } from "/playerbar.js";
import {
	bindRelated,
	initCatalog,
	loadRelated,
	openArtist,
	openExplore,
	openMood,
	isLink,
	openSearch,
	playButtons,
	renderFollowed,
	searchHash,
	videoIdOf,
} from "/catalog.js";
import { autoplayShort, openAutoplayMenu } from "/autoplay.js";
import { initHome, renderHome } from "/home.js";
import { initRecap, openRecap } from "/recap.js";
import { openStats } from "/analytics.js";
import {
	initPlaylists,
	leavePlaylistPage,
	loadServerPlaylists,
	openPlaylistPage,
	openSave,
	openSongMenu,
	renderLibraryPlaylists,
	songMenuButton,
} from "/playlists.js";

/** Served through the Vercel website (vercel-site/), which can't carry the live connection: poll instead. */
const VIA_PROXY = document.documentElement.dataset.site === "proxy";
const PLAYER_POLL_MS = VIA_PROXY ? 3000 : 1500; // only used while the live connection is down
const LIST_POLL_MS = 15000;
const LIVE_PING_MS = 45000;
const SEEK_STEP_MS = 10000;
const VOLUME_STEP = 5;

const FX = [
	{ id: "nightcore", label: "Nightcore" },
	{ id: "vaporwave", label: "Vaporwave" },
	{ id: "8d", label: "8D audio" },
	{ id: "karaoke", label: "Karaoke" },
	{ id: "tremolo", label: "Tremolo" },
	{ id: "vibrato", label: "Vibrato" },
	{ id: "lowpass", label: "Low pass" },
	{ id: "distortion", label: "Distortion" },
	{ id: "earrape", label: "Earrape" },
];

const EQ = [
	["off", "Flat (off)"],
	["bassboost-low", "Bass boost: low"],
	["bassboost-medium", "Bass boost: medium"],
	["bassboost-high", "Bass boost: high"],
	["superbass", "Superbass"],
	["television", "Television"],
	["BetterMusic", "Better music"],
	["Rock", "Rock"],
	["Pop", "Pop"],
	["Classic", "Classical"],
	["Electronic", "Electronic"],
	["FullSound", "Full sound"],
	["Gaming", "Gaming"],
];

const LOOP_ORDER = ["off", "queue", "track"];
/** Where someone was headed when they had to sign in (the landing page sends them back). */
const AFTER_LOGIN_KEY = "destiny-after-login";
const LOOP_LABEL = { off: "Off", queue: "Queue", track: "Song" };

const PREMIUM_PERKS = [
	"24/7 mode and autoplay",
	"Queue up to 1000 songs and volume up to 200%",
	"Unlimited saved playlists, and saving the queue as one",
	"History of 500 songs with listening stats",
	"A custom bot nickname in this server",
	"The bot's own picture, banner and About me in this server",
];


const state = {
	session: null,
	guildId: null,
	player: null,
	playerFetchedAt: 0,
	trackKey: null,
	queueKey: null,
	guilds: [],
	overview: null,
	tab: "queue",
	lyrics: null,
	lyricsIndex: -1,
	seeking: false,
	dragging: null,
	volumeTimer: null,
	unmuteVolume: 100,
	/** A Now playing tab to open once the server's page shows (player bar buttons). */
	pendingTab: null,
	pollTimer: null,
	listTimer: null,
	tickTimer: null,
	ambientUrl: null,
	busy: false,
	/** Song links the signed-in person likes (Discord sign-in only). */
	likes: new Set(),
	/** Queue select mode: the picked queue positions. null = not selecting. */
	selected: null,
	/** DJ mode in the open server: { djMode, isDj } (managers are always DJs). */
	access: { djMode: false, isDj: true },
};

/** "manager" or "listener" in the open server. Owners and password sign-ins manage everything. */
const roleOf = (guildId) => state.guilds.find((guild) => guild.id === guildId)?.role ?? "manager";
/** The server the player bar followed last, so it comes back after a reload. */
const BAR_GUILD_KEY = "destiny-bar-guild";
const isListener = () => Boolean(state.guildId) && roleOf(state.guildId) === "listener";
/** DJ mode is on and this member has no DJ role: skip, back, volume, seek, shuffle, remove and autoplay are off. */
const djLocked = () => isListener() && state.access.djMode && !state.access.isDj;

const guildApi = (resource, options) => api(`/api/guilds/${state.guildId}/${resource}`, options);

// ---------------------------------------------------------------- the room (ambient cover art)

function setAmbient(url) {
	if (url === state.ambientUrl) return;
	state.ambientUrl = url;
	const img = $("ambient-art");
	img.classList.remove("is-lit");
	if (!url) return;
	const probe = new Image();
	probe.referrerPolicy = "no-referrer";
	probe.onload = () => {
		if (state.ambientUrl !== url) return;
		img.src = url;
		requestAnimationFrame(() => img.classList.add("is-lit"));
	};
	probe.src = url;
}

// ---------------------------------------------------------------- live connection

const live = { socket: null, ready: false, retry: 0, retryTimer: null, pingTimer: null };

function connectLive() {
	if (VIA_PROXY || live.socket || !state.session?.authenticated) return;
	let socket;
	try {
		socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
	} catch {
		scheduleReconnect();
		return;
	}
	live.socket = socket;
	socket.addEventListener("open", () => {
		live.ready = true;
		live.retry = 0;
		subscribeLive();
		clearInterval(live.pingTimer);
		live.pingTimer = setInterval(() => sendLive({ type: "ping" }), LIVE_PING_MS);
	});
	socket.addEventListener("message", (event) => {
		let message;
		try {
			message = JSON.parse(event.data);
		} catch {
			return;
		}
		if (message.type === "player" && message.data?.guild?.id === state.guildId) applyPlayer(message.data);
	});
	socket.addEventListener("close", (event) => {
		live.socket = null;
		live.ready = false;
		clearInterval(live.pingTimer);
		if (event.code === 4001) {
			showLogin();
			return;
		}
		if (state.session?.authenticated) scheduleReconnect();
	});
}

function scheduleReconnect() {
	clearTimeout(live.retryTimer);
	const delay = Math.min(30000, 1000 * 2 ** live.retry);
	live.retry++;
	live.retryTimer = setTimeout(connectLive, delay);
}

function sendLive(message) {
	if (live.ready && live.socket?.readyState === WebSocket.OPEN) live.socket.send(JSON.stringify(message));
}

function subscribeLive() {
	sendLive(state.guildId ? { type: "subscribe", guildId: state.guildId } : { type: "unsubscribe" });
}

function closeLive() {
	clearTimeout(live.retryTimer);
	clearInterval(live.pingTimer);
	const socket = live.socket;
	live.socket = null;
	live.ready = false;
	socket?.close();
}

// ---------------------------------------------------------------- auth

/** Signed out (or the session ended): the landing page at "/" has the sign-in. */
function showLogin() {
	stopTimers();
	closeLive();
	if (state.session) state.session.authenticated = false;
	if (location.hash.length > 2) sessionStorage.setItem(AFTER_LOGIN_KEY, location.hash);
	location.replace("/");
}

// ---------------------------------------------------------------- status notice banner

const NOTICE_LABEL = { maintenance: "Planned maintenance", incident: "Known issue", info: "News" };
const NOTICE_AHEAD_MS = 2 * 86_400_000;
const noticeWhen = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
// A new update brings a hidden banner back.
const noticeKey = (n) => `destiny-notice-hidden:${n.id}:${n.startsAt}:${n.endsAt ?? ""}:${n.updates?.[0]?.id ?? ""}`;

/** Shows the notice that's on now (or the next one, within two days), unless this person hid it. */
async function loadNotice() {
	let notices;
	try {
		const response = await fetch("/api/public/notices", { headers: { accept: "application/json" } });
		if (!response.ok) return;
		notices = await response.json();
	} catch {
		return;
	}
	const now = Date.now();
	const notice = notices.active[0] ?? notices.upcoming.find((n) => n.startsAt - now <= NOTICE_AHEAD_MS);
	const banner = $("notice-banner");
	if (!notice || localStorage.getItem(noticeKey(notice))) {
		banner.hidden = true;
		return;
	}
	const ends = notice.endsAt ? ` until ${noticeWhen.format(notice.endsAt)}` : "";
	$("notice-banner-title").textContent =
		notice.state === "active" ? `${NOTICE_LABEL[notice.kind]} now: ${notice.title}.` : `${NOTICE_LABEL[notice.kind]} ${noticeWhen.format(notice.startsAt)}${ends}: ${notice.title}.`;
	// The newest update says more about now than the original message ("Moving the data now").
	const latest = notice.updates?.[0];
	$("notice-banner-text").textContent = latest ? `Update: ${latest.message}` : notice.message;
	banner.dataset.state = notice.state;
	banner.dataset.impact = notice.impact;
	banner.dataset.key = noticeKey(notice);
	banner.hidden = false;
}

$("notice-banner-close").addEventListener("click", () => {
	const banner = $("notice-banner");
	if (banner.dataset.key) localStorage.setItem(banner.dataset.key, "1");
	banner.hidden = true;
});

async function showApp() {
	$("app").hidden = false;
	// Back to the page someone was on before signing in.
	const wanted = sessionStorage.getItem(AFTER_LOGIN_KEY);
	sessionStorage.removeItem(AFTER_LOGIN_KEY);
	if (wanted && location.hash.length <= 2 && /^#\/[\w/?=&%.-]*$/.test(wanted)) location.hash = wanted;
	renderUser();
	connectLive();
	loadNotice();
	setInterval(() => {
		if (!document.hidden) loadNotice();
	}, 60_000);
	await Promise.allSettled([loadOverview(), loadGuilds(), loadLikes()]);
	route();
	clearInterval(state.listTimer);
	state.listTimer = setInterval(() => {
		if (document.hidden) return;
		loadGuilds().catch(() => {});
		if (!state.guildId) loadOverview().catch(() => {});
	}, LIST_POLL_MS);
}

function renderUser() {
	const s = state.session;
	const user = s.user;
	$("user-name").textContent = user ? user.name : "Owner";
	$("user-role").textContent = s.isOwner ? (user ? "Bot owner: every feature unlocked" : "Signed in with password") : s.manages ? "Server manager" : "Listener";
	$("owner-badge").hidden = !s.isOwner;
	$("user-owner-pill").hidden = !s.isOwner;
	$("account-btn").title = s.isOwner ? "Your account (bot owner)" : "Your account";
	$("me-link").hidden = !user;
	const avatar = safeImage(user?.avatarUrl);
	$("user-avatar").src = avatar ?? "/favicon.svg";
	$("owner-link").hidden = !s.ownerPanel;
	setupPush(user).catch(() => undefined);
}

function stopTimers() {
	clearInterval(state.pollTimer);
	clearInterval(state.listTimer);
	clearInterval(state.tickTimer);
	state.pollTimer = state.listTimer = state.tickTimer = null;
}

$("logout").addEventListener("click", async () => {
	try {
		await api("/api/logout", { method: "POST", body: {} });
	} finally {
		showLogin();
	}
});

// ---------------------------------------------------------------- overview + guild list

async function loadOverview() {
	const overview = await api("/api/overview");
	state.overview = overview;
	if (overview.bot) {
		$("bot-name").textContent = overview.bot.name;
		const avatar = safeImage(overview.bot.avatarUrl);
		if (avatar) $("bot-avatar").src = avatar;
		document.title = `${overview.bot.name} dashboard`;
	}
	renderOverview();
}

function renderOverview() {
	const o = state.overview;
	if (!o) return;
	const hour = new Date().getHours();
	const name = state.session?.user?.name;
	const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
	$("home-title").textContent = name ? `${greeting}, ${name}.` : `${greeting}.`;

	const servers = `${o.guilds} server${o.guilds === 1 ? "" : "s"}`;
	$("home-status").textContent =
		o.playing > 0
			? `Playing music in ${o.playing} of ${servers}. Online for ${formatDuration(o.uptime)}, ${o.ping} ms to Discord.`
			: `In ${servers}, nothing playing right now. Online for ${formatDuration(o.uptime)}, ${o.ping} ms to Discord.`;

	$("nodes-well").hidden = !state.session?.isOwner;
	const list = $("node-list");
	list.replaceChildren();
	if (!o.nodes.length) {
		list.append(el("li", { class: "muted", text: "No Lavalink nodes configured. Add one to NODES in .env." }));
		return;
	}
	for (const node of o.nodes) {
		const memPct = node.memoryReservable ? Math.round((node.memoryUsed / node.memoryReservable) * 100) : 0;
		const cpuPct = Math.round(node.lavalinkLoad * 100);
		const meter = (label, value, pct) =>
			el("div", {}, [
				el("div", { class: "meter-label" }, [el("span", { text: label }), el("span", { text: value })]),
				el("div", { class: "vu", vars: { "--level": `${Math.min(100, Math.max(0, pct))}%` } }),
			]);
		list.append(
			el("li", { class: "node" }, [
				el("div", { class: "node-name" }, [
					el("span", { class: `led ${node.connected ? "is-live" : "is-down"}`, "aria-hidden": "true" }),
					el("span", { text: node.id }),
					el("span", { class: "muted small", text: node.connected ? `${node.ping} ms` : "Offline" }),
				]),
				el("div", { class: "meters" }, [
					meter("Playing", `${node.playingPlayers} of ${node.players}`, node.players ? (node.playingPlayers / node.players) * 100 : 0),
					meter("CPU", `${cpuPct}%`, cpuPct),
					meter("Memory", `${memPct}%`, memPct),
				]),
			]),
		);
	}
}

async function loadGuilds() {
	state.guilds = await api("/api/guilds");
	renderGuilds();
	followPlayingServer();
}

/** On any page, the player bar picks up a server where music is playing (the last one opened first). */
async function followPlayingServer() {
	if (barGuild()) return;
	const playing = state.guilds.filter((guild) => guild.player?.title);
	const last = localStorage.getItem(BAR_GUILD_KEY);
	const guild = playing.find((g) => g.id === last) ?? playing[0];
	if (!guild) return;
	try {
		const fetchedAt = Date.now();
		const player = await api(`/api/guilds/${guild.id}/player`);
		if (!barGuild()) barUpdate(player, fetchedAt);
	} catch {
		// The bar simply stays hidden.
	}
}

function renderGuilds() {
	const list = $("guild-list");
	list.replaceChildren();
	if (!state.guilds.length) {
		list.append(
			el("li", {
				class: "muted small",
				text: state.session?.isOwner
					? "Invite the bot to a server to see it here."
					: "None of your servers has the bot yet.",
			}),
		);
		return;
	}
	for (const guild of state.guilds) {
		const iconUrl = safeImage(guild.iconUrl);
		const sub = guild.player
			? guild.player.title
				? `${guild.player.paused ? "Paused" : "Playing"}: ${guild.player.title}`
				: "Connected"
			: guild.premium
				? `Premium, ${guild.memberCount} members`
				: `${guild.memberCount} members`;
		list.append(
			el("li", {}, [
				el(
					"a",
					{
						href: `#/guild/${guild.id}`,
						class: "guild-link",
						"aria-current": guild.id === state.guildId ? "page" : null,
						title: guild.premium ? `${guild.name} (Premium)` : guild.name,
					},
					[
						el(
							"span",
							{ class: `guild-icon ${guild.premium ? "is-premium" : ""}` },
							iconUrl ? el("img", { src: iconUrl, alt: "" }) : initials(guild.name),
						),
						el("span", { class: "guild-text" }, [
							el("span", { class: "guild-name", text: guild.name }),
							el("span", { class: "guild-sub", text: sub }),
						]),
						el("span", {
							class: `led ${guild.player?.playing && !guild.player?.paused ? "is-live" : ""}`,
							"aria-hidden": "true",
						}),
					],
				),
			]),
		);
	}
}

// ---------------------------------------------------------------- routing

const PAGE_VIEWS = ["playlist-view", "search-view", "artist-view", "browse-view", "recap-view"];

/** Pages that aren't a server: playlists, search, artists and albums. */
function pageRoute() {
	const hash = location.hash;
	const shared = hash.match(/^#\/guild\/(\d{17,20})\/list\/(\d+)$/);
	if (shared) {
		return { view: "playlist-view", guildId: shared[1], open: () => openPlaylistPage("server", { guildId: shared[1], id: Number(shared[2]) }) };
	}
	const mine = hash.match(/^#\/playlist\/(.+)$/);
	if (mine) {
		let name;
		try {
			name = decodeURIComponent(mine[1]);
		} catch {
			return { view: "playlist-view", open: () => (location.hash = "#/me") };
		}
		return { view: "playlist-view", open: () => openPlaylistPage("mine", { name }) };
	}
	const album = hash.match(/^#\/album\/(MPREb_[\w-]{5,40}|VL[\w-]{10,80})$/);
	if (album) return { view: "playlist-view", open: () => openPlaylistPage("catalog", { id: album[1] }) };
	const artist = hash.match(/^#\/artist\/(UC[\w-]{22})$/);
	if (artist) return { view: "artist-view", open: () => openArtist(artist[1]) };
	if (hash === "#/explore") return { view: "browse-view", open: openExplore };
	const mood = hash.match(/^#\/mood\/([\w%=-]{8,200})$/);
	if (mood) {
		let params;
		try {
			params = decodeURIComponent(mood[1]);
		} catch {
			return { view: "browse-view", open: () => (location.hash = "#/explore") };
		}
		return { view: "browse-view", open: () => openMood(params) };
	}
	const recap = hash.match(/^#\/recap(?:\/(\d{17,20}))?$/);
	if (recap) return { view: "recap-view", open: () => openRecap(recap[1] ?? null) };
	if (hash === "#/search" || hash.startsWith("#/search?")) {
		return { view: "search-view", open: () => openSearch(new URLSearchParams(hash.slice("#/search".length + 1))) };
	}
	return null;
}

function route() {
	const match = location.hash.match(/^#\/guild\/(\d{17,20})$/);
	barRoute(match ? match[1] : null);
	if (!match) leaveVideo();
	closeNav();
	$("nav-home").setAttribute("aria-current", location.hash === "#/" || location.hash === "" ? "page" : "false");
	$("nav-explore").setAttribute("aria-current", location.hash === "#/explore" || location.hash.startsWith("#/mood/") ? "page" : "false");
	document.body.classList.toggle("route-np", Boolean(match));
	clearInterval(state.pollTimer);
	clearInterval(state.tickTimer);
	state.player = null;
	state.trackKey = null;
	state.queueKey = null;
	state.lyrics = null;
	$("search-results").replaceChildren();
	$("search-input").value = "";
	$("me-link").setAttribute("aria-current", location.hash === "#/me" ? "page" : "false");

	const page = pageRoute();
	for (const id of PAGE_VIEWS) $(id).hidden = id !== page?.view;
	$("stats-view").hidden = true;
	state.selected = null;
	if (page?.view !== "search-view") $("top-q").value = "";
	if (page) {
		state.guildId = page.guildId ?? null;
		subscribeLive();
		setAmbient(null);
		$("guild-view").hidden = true;
		$("home-view").hidden = true;
		$("me-view").hidden = true;
		$("setup-view").hidden = true;
		document.body.classList.remove("is-listener");
		renderGuilds();
		if (page.view !== "playlist-view") leavePlaylistPage();
		page.open();
		window.scrollTo(0, 0);
		return;
	}
	leavePlaylistPage();

	if (location.hash === "#/me" && state.session?.user) {
		state.guildId = null;
		subscribeLive();
		setAmbient(null);
		$("guild-view").hidden = true;
		$("home-view").hidden = true;
		$("me-view").hidden = false;
		$("setup-view").hidden = true;
		document.body.classList.remove("is-listener");
		renderGuilds();
		loadMyMusic().catch(reportError);
		renderLibraryPlaylists();
		renderFollowed();
		return;
	}
	$("me-view").hidden = true;

	const statsMatch = location.hash.match(/^#\/guild\/(\d{17,20})\/stats$/);
	if (statsMatch) {
		const guild = state.guilds?.find((g) => g.id === statsMatch[1]);
		if (guild && guild.role !== "manager") {
			location.hash = `#/guild/${guild.id}`;
			return;
		}
		state.guildId = statsMatch[1];
		subscribeLive();
		setAmbient(null);
		$("guild-view").hidden = true;
		$("home-view").hidden = true;
		$("setup-view").hidden = true;
		$("stats-view").hidden = false;
		document.body.classList.remove("is-listener");
		renderGuilds();
		openStats(statsMatch[1], guild?.name ?? "");
		window.scrollTo(0, 0);
		return;
	}

	const setupMatch = location.hash.match(/^#\/guild\/(\d{17,20})\/setup$/);
	if (setupMatch) {
		const guild = state.guilds?.find((g) => g.id === setupMatch[1]);
		if (guild && guild.role !== "manager") {
			location.hash = `#/guild/${guild.id}`;
			return;
		}
		state.guildId = setupMatch[1];
		subscribeLive();
		$("guild-view").hidden = true;
		$("home-view").hidden = true;
		$("setup-view").hidden = false;
		document.body.classList.remove("is-listener");
		renderGuilds();
		openSetup(setupMatch[1], guild?.name ?? "");
		return;
	}
	$("setup-view").hidden = true;

	if (!match) {
		state.guildId = null;
		subscribeLive();
		setAmbient(null);
		$("guild-view").hidden = true;
		$("home-view").hidden = false;
		document.body.classList.remove("is-listener");
		renderGuilds();
		loadOverview().catch(reportError);
		renderHome().catch(reportError);
		return;
	}

	state.guildId = match[1];
	localStorage.setItem(BAR_GUILD_KEY, match[1]);
	$("open-setup").href = `#/guild/${match[1]}/setup`;
	$("open-stats").href = `#/guild/${match[1]}/stats`;
	loadAccess(match[1]);
	subscribeLive();
	$("home-view").hidden = true;
	$("guild-view").hidden = false;
	applyRole();
	selectTab("queue", false);
	renderGuilds();
	refreshPlayer().then(applyPendingTab);
	state.pollTimer = setInterval(() => {
		if (!document.hidden && !live.ready) refreshPlayer();
	}, PLAYER_POLL_MS);
	state.tickTimer = setInterval(tickPosition, 250);
}

window.addEventListener("hashchange", route);

// ---------------------------------------------------------------- player

async function refreshPlayer() {
	const guildId = state.guildId;
	try {
		const player = await guildApi("player");
		if (guildId !== state.guildId) return;
		applyPlayer(player);
	} catch (error) {
		if (error.status === 404 || error.status === 403) {
			toast(error.message, true);
			location.hash = "#/";
		}
	}
}

function applyPlayer(player) {
	const firstLoad = !state.player || state.player.guild.id !== player.guild.id;
	const wasActive = state.player?.active;
	state.player = player;
	state.playerFetchedAt = Date.now();
	renderPlayer(player);
	renderExtras(player);
	barUpdate(player, state.playerFetchedAt);
	webPlayer.syncUpdate(player, state.playerFetchedAt);
	if (firstLoad) renderWebKeys();
	if (firstLoad || wasActive !== player.active) updateVoicePicker(player);

	const key = player.current ? `${player.current.uri ?? ""}|${player.current.title}` : null;
	if (key !== state.trackKey) {
		state.trackKey = key;
		if (state.tab === "lyrics") loadLyrics();
		if (state.tab === "related") loadRelated(player.current);
		if (state.tab === "history" && !firstLoad) loadHistory();
	}
	if (state.tab === "activity") renderActivity(player);
}

function renderPlayer(p) {
	$("guild-name").textContent = p.guild.name;
	const guildIcon = safeImage(p.guild.iconUrl);
	$("guild-icon").hidden = !guildIcon;
	if (guildIcon) $("guild-icon").src = guildIcon;
	$("guild-voice").textContent = p.voiceChannel ? `In ${p.voiceChannel.name}` : "Not in a voice channel";

	const chip = $("plan-chip");
	chip.textContent = p.premium ? "Premium" : "Free plan";
	chip.classList.toggle("is-premium", p.premium);
	chip.title = p.premium ? "This server has Premium" : "Redeem a Premium code";
	chip.disabled = isListener();
	$("owner-access").hidden = !state.session?.isOwner;

	const track = p.current;
	const art = safeImage(track?.artworkUrl);
	$("np-art").hidden = !art;
	$("np-art-empty").hidden = Boolean(art);
	// dataset.want: a picture that failed (and was swapped or cleared) isn't asked for again every update.
	if (art && $("np-art").dataset.want !== art) {
		$("np-art").dataset.want = art;
		$("np-art").classList.remove("img-failed");
		$("np-art").src = art;
	}
	setAmbient(art);

	$("np-state").textContent = !track ? "" : track.isStream ? "Live" : p.paused ? "Paused" : "Playing";
	$("np-title").textContent = track ? track.title : "Nothing playing";
	$("np-artist").textContent = track
		? [track.author, track.requester ? `added by ${track.requester}` : null].filter(Boolean).join(", ")
		: p.active
			? "The queue is empty. Search below to add songs."
			: "Search below to start the music.";
	renderLike(track);

	const seek = $("np-seek");
	seek.disabled = !track || !track.isSeekable || track.isStream || djLocked();
	$("np-dur").textContent = track ? (track.isStream ? "Live" : formatTime(track.duration)) : "0:00";
	tickPosition();

	// Transport
	for (const control of document.querySelectorAll(".transport .key, #volume")) control.disabled = !p.active;
	document.querySelector('[data-op="previous"]').disabled = !p.active || !p.hasPrevious;
	document.querySelector('[data-op="shuffle"]').disabled = !p.active || p.queueLength < 2;
	if (djLocked()) {
		for (const op of ["skip", "previous", "shuffle"]) {
			const button = document.querySelector(`[data-op="${op}"]`);
			if (button) button.disabled = true;
		}
		$("volume").disabled = true;
	}
	// SVG elements have no .hidden property, so toggle the attribute.
	$("icon-pause").toggleAttribute("hidden", p.paused || !track);
	$("icon-play").toggleAttribute("hidden", !(p.paused || !track));
	$("play-pause").setAttribute("aria-label", p.paused ? "Resume" : "Pause");
	$("play-pause").disabled = !p.active || !track;

	const loopButton = $("loop");
	loopButton.classList.toggle("is-on", p.repeatMode !== "off");
	$("loop-label").textContent = LOOP_LABEL[p.repeatMode] ?? "Off";
	loopButton.setAttribute("aria-label", `Loop: ${LOOP_LABEL[p.repeatMode] ?? "Off"}`);

	const autoplay = $("autoplay");
	const autoplayOn = Boolean(p.autoplayMode && p.autoplayMode !== "off");
	autoplay.setAttribute("aria-pressed", String(autoplayOn));
	autoplay.classList.toggle("is-locked", !p.premium && !autoplayOn);
	autoplay.disabled = djLocked();
	$("autoplay-label").textContent = autoplayShort(p);

	const volume = $("volume");
	volume.max = String(p.limits.volume);
	if (!state.volumeTimer && document.activeElement !== volume) {
		volume.value = String(Math.min(p.volume, p.limits.volume));
		$("volume-out").textContent = p.volume;
		setFill(volume);
	}

	const sleep = $("sleep-select");
	sleep.disabled = !p.active || !p.premium;
	$("sleep-note").textContent = p.sleepAt ? `Music stops at ${formatClock(p.sleepAt)}.` : p.premium ? "" : "Premium.";
	if (!p.sleepAt && document.activeElement !== sleep) sleep.value = "";

	renderGame(p.game);
	renderQueue(p);
	renderFx(p);
	$("save-queue").classList.toggle("is-locked", !p.premium);
}

function currentPosition() {
	const p = state.player;
	if (!p?.current) return 0;
	const elapsed = p.playing && !p.paused ? Date.now() - state.playerFetchedAt : 0;
	return Math.min(p.position + elapsed, p.current.duration || Number.POSITIVE_INFINITY);
}

function tickPosition() {
	const p = state.player;
	const seek = $("np-seek");
	if (state.tab === "lyrics" || !$("lyrics-full").hidden) highlightLyrics();
	if (state.seeking) return;
	if (!p?.current || p.current.isStream) {
		$("np-pos").textContent = p?.current?.isStream ? formatTime(currentPosition()) : "0:00";
		seek.value = 0;
		setFill(seek);
		return;
	}
	const pos = currentPosition();
	$("np-pos").textContent = formatTime(pos);
	seek.value = p.current.duration ? Math.round((pos / p.current.duration) * 1000) : 0;
	setFill(seek);
}

async function control(op, value, to, extra = {}) {
	try {
		applyPlayer(await guildApi("control", { method: "POST", body: { op, value, to, ...extra } }));
		return true;
	} catch (error) {
		// DJ mode may have been switched since the page opened.
		if (error.status === 403 && isListener()) loadAccess(state.guildId);
		reportError(error);
		return false;
	}
}

for (const button of document.querySelectorAll("[data-op]")) {
	button.addEventListener("click", async () => {
		const op = button.dataset.op;
		if ((await control(op)) && op === "shuffle") toast("Queue shuffled.");
		if (op === "stop") toast("Stopped and cleared the queue.");
	});
}

const togglePlay = () => control(state.player?.paused ? "resume" : "pause");
$("play-pause").addEventListener("click", togglePlay);

function cycleLoop() {
	const current = state.player?.repeatMode ?? "off";
	const next = LOOP_ORDER[(LOOP_ORDER.indexOf(current) + 1) % LOOP_ORDER.length];
	control("loop", next);
	toast(`Loop: ${LOOP_LABEL[next]}.`);
}
$("loop").addEventListener("click", cycleLoop);

$("autoplay").addEventListener("click", (event) => openAutoplayMenu(event, state.guildId, state.player, applyPlayer));

const seekInput = $("np-seek");
seekInput.addEventListener("input", () => {
	state.seeking = true;
	setFill(seekInput);
	const duration = state.player?.current?.duration ?? 0;
	$("np-pos").textContent = formatTime((Number(seekInput.value) / 1000) * duration);
});
seekInput.addEventListener("change", async () => {
	const duration = state.player?.current?.duration ?? 0;
	await control("seek", Math.round((Number(seekInput.value) / 1000) * duration));
	state.seeking = false;
});

function setVolume(value, { immediate = false } = {}) {
	const volume = $("volume");
	volume.value = String(value);
	$("volume-out").textContent = String(value);
	setFill(volume);
	clearTimeout(state.volumeTimer);
	state.volumeTimer = setTimeout(
		async () => {
			await control("volume", Number(value));
			state.volumeTimer = null;
		},
		immediate ? 0 : 250,
	);
}

$("volume").addEventListener("input", (event) => setVolume(Number(event.target.value)));

// ---------------------------------------------------------------- tabs

const TABS = ["queue", "related", "lyrics", "history", "activity", "playlists"];
const visibleTabs = () => TABS.filter((tab) => !$(`tab-${tab}`).hidden);

function selectTab(name, focus = true) {
	state.tab = name;
	for (const tab of TABS) {
		const button = $(`tab-${tab}`);
		const selected = tab === name;
		button.setAttribute("aria-selected", String(selected));
		button.tabIndex = selected ? 0 : -1;
		$(`panel-${tab}`).hidden = !selected;
		if (selected && focus) button.focus();
	}
	if (!state.guildId) return;
	if (name === "related") loadRelated(state.player?.current ?? null);
	if (name === "lyrics") loadLyrics();
	if (name === "history") loadHistory();
	if (name === "activity" && state.player) renderActivity(state.player);
	if (name === "playlists") loadPlaylists();
}

for (const tab of TABS) {
	const button = $(`tab-${tab}`);
	button.addEventListener("click", () => selectTab(tab, false));
	button.addEventListener("keydown", (event) => {
		const tabs = visibleTabs();
		const index = tabs.indexOf(tab);
		let next = null;
		if (event.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
		if (event.key === "ArrowLeft") next = tabs[(index - 1 + tabs.length) % tabs.length];
		if (event.key === "Home") next = tabs[0];
		if (event.key === "End") next = tabs[tabs.length - 1];
		if (next) {
			event.preventDefault();
			selectTab(next);
		}
	});
}

// ---------------------------------------------------------------- queue (with drag and drop)

function renderQueue(p) {
	if (state.dragging !== null) return;
	renderUndo(p);
	$("dj-hint").hidden = !djLocked();
	$("select-queue").hidden = p.queueLength === 0 && state.selected === null;
	$("dedupe-queue").disabled = p.queueLength < 2;
	const key = JSON.stringify([
		p.queue.map((t) => [t.uri, t.title, t.requester]),
		p.queueLength,
		p.active,
		isListener(),
		djLocked(),
		state.selected ? [...state.selected] : null,
	]);
	$("clear-queue").disabled = p.queueLength === 0;
	$("queue-meta").textContent = p.queueLength
		? `${p.queueLength} of ${p.limits.queue} song${p.queueLength === 1 ? "" : "s"}, ${formatDuration(p.queueDuration)}`
		: "";
	if (key === state.queueKey) return;
	state.queueKey = key;

	const list = $("queue-list");
	$("queue-hint").hidden = p.queueLength < 2 || isListener();
	list.replaceChildren();
	$("queue-empty").hidden = p.queueLength > 0;

	const selecting = state.selected !== null;
	if (selecting) {
		// Queue positions shift as songs play: drop picks that are past the end.
		for (const index of state.selected) if (index >= p.queue.length) state.selected.delete(index);
		renderSelectBar();
	}
	p.queue.forEach((track, index) => {
		const art = safeImage(track.artworkUrl);
		const manager = !isListener();
		const mine = Boolean(track.requesterId && track.requesterId === state.session?.user?.id);
		const pickable = manager || (mine && !djLocked());
		const row = el("li", { class: manager && !selecting ? "row" : "row is-readonly", draggable: manager && !selecting ? "true" : null, "data-index": String(index) }, [
			selecting
				? el("input", {
						type: "checkbox",
						class: "row-check",
						checked: state.selected.has(index) || null,
						"aria-label": `Select ${track.title}`,
						onchange: (event) => {
							if (event.target.checked) state.selected.add(index);
							else state.selected.delete(index);
							state.queueKey = null;
							renderSelectBar();
						},
						"data-pickable": pickable ? "true" : "false",
					})
				: manager
					? el("span", { class: "grip", title: "Drag to reorder", "aria-hidden": "true" }, icon(ICONS.grip))
					: null,
			art ? el("img", { class: "row-art", src: art, alt: "", loading: "lazy", draggable: "false" }) : el("span", { class: "row-art" }),
			el("div", { class: "row-text" }, [
				el("span", { class: "row-title", text: track.title }),
				el("span", {
					class: "row-sub",
					text: [track.author, track.isStream ? "live" : formatTime(track.duration), track.requester ? `added by ${track.requester}` : null]
						.filter(Boolean)
						.join(", "),
				}),
			]),
			!manager
				? el("div", { class: "row-actions" }, [
						songMenuButton(track),
						mine && !djLocked()
							? el("button", { type: "button", class: "icon-btn", title: "Remove your song", "aria-label": `Remove ${track.title}`, onclick: () => control("remove", index) }, icon(ICONS.remove))
							: null,
					])
				: el("div", { class: "row-actions" }, [
				songMenuButton(track),
				el("button", { type: "button", class: "icon-btn", title: "Play now", "aria-label": `Play ${track.title} now`, onclick: () => control("jump", index) }, icon(ICONS.play)),
				el(
					"button",
					{ type: "button", class: "icon-btn", title: "Move up", "aria-label": `Move ${track.title} up`, disabled: index === 0, onclick: () => control("move", index, index - 1) },
					icon(ICONS.up),
				),
				el(
					"button",
					{
						type: "button",
						class: "icon-btn",
						title: "Move down",
						"aria-label": `Move ${track.title} down`,
						disabled: index >= p.queueLength - 1,
						onclick: () => control("move", index, index + 1),
					},
					icon(ICONS.down),
				),
				el("button", { type: "button", class: "icon-btn", title: "Remove", "aria-label": `Remove ${track.title}`, onclick: () => control("remove", index) }, icon(ICONS.remove)),
			]),
		]);
		list.append(row);
	});
	if (p.queueLength > p.queue.length) {
		list.append(el("li", { class: "muted small", text: `And ${p.queueLength - p.queue.length} more.` }));
	}
}

function clearDropMarks() {
	for (const row of document.querySelectorAll(".is-drop-before, .is-drop-after")) {
		row.classList.remove("is-drop-before", "is-drop-after");
	}
}

const queueList = $("queue-list");
queueList.addEventListener("dragstart", (event) => {
	const row = event.target.closest?.("li.row");
	if (!row || isListener()) return;
	state.dragging = Number(row.dataset.index);
	row.classList.add("is-dragging");
	event.dataTransfer.effectAllowed = "move";
	event.dataTransfer.setData("text/plain", row.dataset.index);
});
queueList.addEventListener("dragover", (event) => {
	if (state.dragging === null) return;
	const row = event.target.closest?.("li.row");
	if (!row) return;
	event.preventDefault();
	event.dataTransfer.dropEffect = "move";
	const rect = row.getBoundingClientRect();
	const before = event.clientY < rect.top + rect.height / 2;
	clearDropMarks();
	row.classList.add(before ? "is-drop-before" : "is-drop-after");
});
queueList.addEventListener("drop", (event) => {
	if (state.dragging === null) return;
	const row = event.target.closest?.("li.row");
	event.preventDefault();
	const from = state.dragging;
	const target = row ? Number(row.dataset.index) : null;
	const before = row?.classList.contains("is-drop-before");
	finishDrag();
	if (target === null) return;
	const slot = before ? target : target + 1;
	const to = slot > from ? slot - 1 : slot;
	if (to !== from) control("move", from, to);
});
queueList.addEventListener("dragend", finishDrag);

// Touch screens don't send drag events: the grip follows the finger with pointer events instead.
let touchDrag = null;
queueList.addEventListener("pointerdown", (event) => {
	if (event.pointerType === "mouse" || isListener()) return;
	const grip = event.target.closest?.(".grip");
	const row = grip?.closest("li.row");
	if (!row) return;
	event.preventDefault();
	grip.setPointerCapture(event.pointerId);
	touchDrag = { pointerId: event.pointerId, from: Number(row.dataset.index), target: null, before: false };
	state.dragging = touchDrag.from;
	row.classList.add("is-dragging");
});
queueList.addEventListener("pointermove", (event) => {
	if (!touchDrag || event.pointerId !== touchDrag.pointerId) return;
	event.preventDefault();
	const row = document.elementFromPoint(event.clientX, event.clientY)?.closest?.("li.row");
	clearDropMarks();
	if (!row || !queueList.contains(row)) {
		touchDrag.target = null;
		return;
	}
	const rect = row.getBoundingClientRect();
	touchDrag.target = Number(row.dataset.index);
	touchDrag.before = event.clientY < rect.top + rect.height / 2;
	row.classList.add(touchDrag.before ? "is-drop-before" : "is-drop-after");
	// Scroll the page when the finger nears the top or bottom edge.
	if (event.clientY < 60) window.scrollBy(0, -12);
	else if (event.clientY > window.innerHeight - 60) window.scrollBy(0, 12);
});
function endTouchDrag(event, cancelled) {
	if (!touchDrag || event.pointerId !== touchDrag.pointerId) return;
	const { from, target, before } = touchDrag;
	touchDrag = null;
	finishDrag();
	if (cancelled || target === null) return;
	const slot = before ? target : target + 1;
	const to = slot > from ? slot - 1 : slot;
	if (to !== from) control("move", from, to);
}
queueList.addEventListener("pointerup", (event) => endTouchDrag(event, false));
queueList.addEventListener("pointercancel", (event) => endTouchDrag(event, true));

function finishDrag() {
	state.dragging = null;
	clearDropMarks();
	for (const row of document.querySelectorAll(".is-dragging")) row.classList.remove("is-dragging");
	state.queueKey = null;
	if (state.player) renderQueue(state.player);
}

$("clear-queue").addEventListener("click", async () => {
	if (await control("clear")) toast("Queue cleared. You can undo it for 10 minutes.");
});

// ---------------------------------------------------------------- queue tools: select, remove, move to top, save, dedupe, undo

/** The picked songs a member may act on: their own (managers: all). */
function pickedIndexes({ ownOnly = false } = {}) {
	const picked = [...(state.selected ?? [])].sort((a, b) => a - b);
	if (!ownOnly || !isListener()) return picked;
	const me = state.session?.user?.id;
	return picked.filter((index) => state.player?.queue[index]?.requesterId === me);
}

function renderSelectBar() {
	const bar = $("select-bar");
	bar.hidden = state.selected === null;
	if (bar.hidden) return;
	const count = state.selected.size;
	const removable = pickedIndexes({ ownOnly: true }).length;
	$("select-count").textContent = count ? `${count} picked` : "Pick songs";
	$("select-remove").disabled = !removable || djLocked();
	$("select-remove").textContent = isListener() && removable < count ? `Remove your ${removable}` : "Remove";
	$("select-top").disabled = !count;
	$("select-save").disabled = !count;
	$("select-all").textContent = count && count >= (state.player?.queue.length ?? 0) ? "Select none" : "Select all";
}

function setSelecting(on) {
	state.selected = on ? new Set() : null;
	$("select-queue").setAttribute("aria-pressed", String(on));
	$("select-queue").textContent = on ? "Done" : "Select";
	state.queueKey = null;
	renderSelectBar();
	if (state.player) renderQueue(state.player);
}

$("select-queue").addEventListener("click", () => setSelecting(state.selected === null));
$("select-all").addEventListener("click", () => {
	const length = state.player?.queue.length ?? 0;
	state.selected = state.selected.size >= length ? new Set() : new Set(Array.from({ length }, (_, index) => index));
	state.queueKey = null;
	renderSelectBar();
	renderQueue(state.player);
});
$("select-remove").addEventListener("click", async () => {
	const indexes = pickedIndexes({ ownOnly: true });
	if (!indexes.length) return;
	if (await control("removeMany", undefined, undefined, { indexes })) {
		toast(`Removed ${indexes.length} song${indexes.length === 1 ? "" : "s"}.`);
		setSelecting(false);
	}
});
$("select-top").addEventListener("click", async () => {
	const indexes = pickedIndexes();
	if (!indexes.length) return;
	if (await control("top", undefined, undefined, { indexes })) {
		toast(`Moved ${indexes.length} song${indexes.length === 1 ? "" : "s"} to the top.`);
		setSelecting(false);
	}
});
$("select-save").addEventListener("click", () => {
	const songs = pickedIndexes()
		.map((index) => state.player?.queue[index])
		.filter((track) => track?.uri && /^https?:\/\//.test(track.uri))
		.map((track) => ({ uri: track.uri, title: track.title, author: track.author, artworkUrl: track.artworkUrl, duration: track.duration }));
	if (!songs.length) {
		toast("Those songs can't be saved to a playlist.", true);
		return;
	}
	openSave(songs);
});
$("dedupe-queue").addEventListener("click", async () => {
	const before = state.player?.queueLength ?? 0;
	if (await control("dedupe")) {
		const removed = before - (state.player?.queueLength ?? before);
		toast(`Removed ${removed} duplicate${removed === 1 ? "" : "s"}. You can undo it for 10 minutes.`);
	}
});
$("undo-btn").addEventListener("click", async () => {
	if (await control("undo")) toast("Put the songs back.");
});

function renderUndo(p) {
	const undo = p.undo;
	const mineToUndo = Boolean(undo && (!isListener() || undo.byId === state.session?.user?.id));
	$("undo-bar").hidden = !mineToUndo;
	if (mineToUndo) $("undo-text").textContent = `${undo.count} song${undo.count === 1 ? " was" : "s were"} just removed.`;
}

// ---------------------------------------------------------------- activity

const ACTIVITY_VERBS = {
	play: "Now playing",
	add: "Added",
	skip: "Skipped",
	pause: "Paused",
	resume: "Resumed",
	remove: "Removed",
	volume: "Volume",
	queue: "Queue",
	autoplay: "Autoplay",
	command: "Command",
	stop: "Stopped",
};

function renderActivity(p) {
	const list = $("activity-list");
	const items = p.activity ?? [];
	if (!items.length) {
		list.replaceChildren(el("li", { class: "empty", text: "Nothing yet. Songs added, skips and commands show up here as they happen." }));
		return;
	}
	list.replaceChildren(
		...items.map((item) =>
			el("li", { class: "activity-item", "data-kind": item.kind }, [
				el("span", { class: "activity-kind", text: ACTIVITY_VERBS[item.kind] ?? item.kind }),
				el("span", { class: "activity-text" }, [item.who ? el("strong", { text: `${item.who} ` }) : null, item.text]),
				el("time", { class: "activity-time", datetime: new Date(item.at).toISOString(), text: timeAgo(item.at) }),
			]),
		),
	);
}

// ---------------------------------------------------------------- DJ mode

async function loadAccess(guildId) {
	state.access = { djMode: false, isDj: true };
	if (roleOf(guildId) !== "listener") return;
	try {
		const access = await api(`/api/guilds/${guildId}/access`);
		if (state.guildId !== guildId) return;
		state.access = access;
		state.queueKey = null;
		if (state.player) renderPlayer(state.player);
	} catch {
		// Without the answer, the server still checks every action.
	}
}

// ---------------------------------------------------------------- effects + sleep timer

function buildFx() {
	const keys = $("fx-keys");
	for (const fx of FX) {
		keys.append(
			el(
				"button",
				{
					type: "button",
					class: "key key-led",
					"data-fx": fx.id,
					"aria-pressed": "false",
					onclick: () => setFilter(fx.id),
				},
				[el("span", { class: "led", "aria-hidden": "true" }), fx.label],
			),
		);
	}
	const select = $("eq-select");
	for (const [value, label] of EQ) select.append(el("option", { value, text: label }));
	select.append(el("option", { value: "custom", text: "Custom (set by a command)", hidden: true }));
	select.addEventListener("change", async () => {
		if (select.value === "custom") return;
		try {
			applyPlayer(await guildApi("eq", { method: "POST", body: { mode: select.value } }));
		} catch (error) {
			reportError(error);
		}
	});
}

function renderFx(p) {
	for (const button of document.querySelectorAll("[data-fx]")) {
		button.setAttribute("aria-pressed", String(Boolean(p.filters[button.dataset.fx])));
		button.disabled = !p.active;
	}
	const select = $("eq-select");
	select.disabled = !p.active;
	if (document.activeElement !== select) select.value = p.eq;
	$("fx-reset").disabled = !p.active;
}

async function setFilter(name) {
	try {
		applyPlayer(await guildApi("filter", { method: "POST", body: { name } }));
		return true;
	} catch (error) {
		reportError(error);
		return false;
	}
}

$("fx-reset").addEventListener("click", async () => {
	if (await setFilter("reset")) toast("All effects reset.");
});

$("sleep-select").addEventListener("change", async (event) => {
	const value = event.target.value;
	try {
		applyPlayer(await guildApi("sleep", { method: "POST", body: { minutes: value ? Number(value) : null } }));
		toast(value ? `Sleep timer set for ${event.target.selectedOptions[0].textContent}.` : "Sleep timer off.");
	} catch (error) {
		reportError(error);
	}
});

// ---------------------------------------------------------------- lyrics

async function loadLyrics() {
	const body = $("lyrics-body");
	const p = state.player;
	state.lyricsIndex = -1;
	$("lyrics-source").textContent = "";
	if (!p?.current) {
		state.lyrics = null;
		$("lyrics-title").textContent = "Lyrics";
		body.replaceChildren(el("p", { class: "empty", text: "Play a song to see its lyrics here." }));
		return;
	}
	const key = state.trackKey;
	$("lyrics-title").textContent = p.current.title;
	body.replaceChildren(el("p", { class: "muted", text: "Looking for lyrics…" }));
	try {
		const lyrics = await guildApi("lyrics");
		if (key !== state.trackKey) return;
		state.lyrics = lyrics;
		$("lyrics-source").textContent = lyrics.source ? `From ${lyrics.source}` : "";
		body.replaceChildren();
		body.scrollTop = 0;
		if (lyrics.lines) {
			for (const line of lyrics.lines) body.append(el("p", { class: "lyrics-line", text: line.text || "♪" }));
			highlightLyrics();
		} else if (lyrics.text) {
			body.append(el("p", { class: "lyrics-plain", text: lyrics.text }));
		} else {
			// Lavalink had none: try YouTube Music's (plain, not synced).
			const catalog = await catalogLyrics(p.current);
			if (key !== state.trackKey) return;
			if (catalog) {
				state.lyrics = { ...lyrics, text: catalog.text, source: catalog.source };
				$("lyrics-source").textContent = catalog.source ? `From ${catalog.source}` : "";
				body.append(el("p", { class: "lyrics-plain", text: catalog.text }));
			} else {
				body.append(el("p", { class: "empty", text: "No lyrics found for this song." }));
			}
		}
		if (!$("lyrics-full").hidden) renderFullLyrics();
	} catch (error) {
		if (key !== state.trackKey) return;
		state.lyrics = null;
		body.replaceChildren(el("p", { class: "empty", text: error.message }));
	}
}

async function catalogLyrics(track) {
	const videoId = videoIdOf(track.uri ?? "");
	if (!videoId) return null;
	try {
		return await api(`/api/music/lyrics?v=${videoId}`);
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------- lyrics, full screen

function renderFullLyrics() {
	const lyrics = state.lyrics;
	const current = state.player?.current;
	$("lf-title").textContent = current?.title ?? "Lyrics";
	$("lf-sub").textContent = current?.author ?? "";
	const art = safeImage(current?.artworkUrl);
	if (art) $("lf-art").src = art;
	else $("lf-art").removeAttribute("src");
	$("lf-source").textContent = lyrics?.source ? `Lyrics from ${lyrics.source}` : "";
	const body = $("lf-body");
	body.classList.toggle("is-plain", !lyrics?.lines);
	if (lyrics?.lines) {
		const seekable = roleOf(state.guildId) === "manager" && current?.isSeekable !== false;
		body.replaceChildren(
			...lyrics.lines.map((line) =>
				seekable
					? el("button", { type: "button", class: "lf-line", onclick: () => control("seek", line.time) }, line.text || "♪")
					: el("p", { class: "lf-line", text: line.text || "♪" }),
			),
		);
		// Forces highlightLyrics to mark the current line now, not at the next line change.
		state.lyricsIndex = -2;
		highlightLyrics();
	} else {
		body.replaceChildren(el("p", { class: "lf-plain", text: lyrics?.text ?? "No lyrics for this song." }));
	}
}

function openFullLyrics() {
	$("lyrics-full").hidden = false;
	document.body.classList.add("lyrics-open");
	renderFullLyrics();
	$("lf-close").focus();
}

function closeFullLyrics() {
	if ($("lyrics-full").hidden) return;
	$("lyrics-full").hidden = true;
	document.body.classList.remove("lyrics-open");
	$("lyrics-expand").focus();
}

$("lyrics-expand").addEventListener("click", openFullLyrics);
$("lf-close").addEventListener("click", closeFullLyrics);
$("lyrics-full").addEventListener("keydown", (event) => {
	if (event.key === "Escape") {
		event.stopPropagation();
		closeFullLyrics();
	}
	// Keep keyboard focus inside the full-screen lyrics.
	if (event.key === "Tab") {
		const focusable = [...$("lyrics-full").querySelectorAll("button, [tabindex='0']")];
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}
});
window.addEventListener("hashchange", closeFullLyrics);

function highlightLyrics() {
	const lines = state.lyrics?.lines;
	if (!lines) return;
	const pos = currentPosition();
	let index = -1;
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].time <= pos) index = i;
		else break;
	}
	if (index === state.lyricsIndex) return;
	state.lyricsIndex = index;
	const body = $("lyrics-body");
	const nodes = body.querySelectorAll(".lyrics-line");
	nodes.forEach((node, i) => {
		node.classList.toggle("is-now", i === index);
		node.classList.toggle("is-past", i < index);
	});
	const current = nodes[index];
	if (current && !body.matches(":hover")) body.scrollTop = current.offsetTop - body.clientHeight * 0.35;
	if (!$("lyrics-full").hidden) {
		const full = $("lf-body");
		const fullNodes = full.querySelectorAll(".lf-line");
		fullNodes.forEach((node, i) => {
			node.classList.toggle("is-now", i === index);
			node.classList.toggle("is-past", i < index);
		});
		const now = fullNodes[index];
		if (now) full.scrollTo({ top: now.offsetTop - full.clientHeight * 0.4, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
	}
}

// ---------------------------------------------------------------- history + stats

async function loadHistory() {
	const list = $("history-list");
	try {
		const history = await guildApi("history");
		renderStats(history);
		$("history-meta").textContent = history.premium
			? `Keeping the last ${history.limit} songs`
			: `Free servers keep the last ${history.limit} songs`;
		list.replaceChildren();
		if (!history.entries.length) {
			list.append(el("li", { class: "empty", text: "Nothing played yet. Songs show up here once they start." }));
			return;
		}
		for (const entry of history.entries) {
			const art = safeImage(entry.artworkUrl);
			const target = entry.uri ?? `${entry.title} ${entry.author}`;
			list.append(
				el("li", { class: "row history-row" }, [
					art ? el("img", { class: "row-art", src: art, alt: "", loading: "lazy" }) : el("span", { class: "row-art" }),
					el("div", { class: "row-text" }, [
						el("span", { class: "row-title", text: entry.title }),
						el("span", {
							class: "row-sub",
							text: [entry.author, entry.requester ? `added by ${entry.requester}` : null, timeAgo(entry.playedAt)].filter(Boolean).join(", "),
						}),
					]),
					el("div", { class: "row-actions" }, [
						el("button", { type: "button", class: "text-btn", onclick: () => addMusic(target, false, `Added: ${entry.title}`) }, "Play again"),
						entry.uri ? songMenuButton(entry) : null,
					]),
				]),
			);
		}
	} catch (error) {
		list.replaceChildren(el("li", { class: "form-error", text: error.message }));
	}
}

function renderStats(history) {
	const box = $("stats");
	box.replaceChildren();
	const s = history.stats;
	if (!s) {
		box.append(
			el("div", { class: "upsell" }, [
				el("p", { text: "Premium keeps 500 songs and adds listening stats: top songs, top listeners and your busiest hour." }),
				el("button", { type: "button", class: "key key-small", onclick: () => openSettings(true) }, "Redeem a code"),
			]),
		);
		return;
	}
	const tile = (value, label) =>
		el("div", { class: "stat glass" }, [el("div", { class: "stat-value", text: value }), el("div", { class: "stat-label", text: label })]);
	const hour =
		s.busiestHour === null ? "None yet" : new Date(2000, 0, 1, s.busiestHour).toLocaleTimeString(undefined, { hour: "numeric" });
	const hours = s.listenedMs / 3_600_000;
	const listened = hours >= 1 ? `${Math.round(hours)} h` : `${Math.round(s.listenedMs / 60_000)} min`;
	box.append(tile(String(s.plays), "Songs played"), tile(listened, "Of music"), tile(hour, "Busiest hour"));

	const rank = (items, label) => {
		const max = Math.max(1, ...items.map((item) => item.plays));
		return el("div", {}, [
			el("h3", { text: label }),
			items.length
				? el(
						"ol",
						{ class: "rank" },
						items.map((item) =>
							el("li", { vars: { "--share": `${Math.round((item.plays / max) * 100)}%` } }, [
								el("span", { text: item.title ?? item.name }),
								el("span", { class: "muted small", text: `${item.plays}×` }),
							]),
						),
					)
				: el("p", { class: "muted small", text: "Nothing yet." }),
		]);
	};
	box.append(el("div", { class: "stat stat-wide glass" }, [rank(s.topTracks, "Top songs"), rank(s.topRequesters, "Top listeners")]));
}

// ---------------------------------------------------------------- playlists

async function loadPlaylists() {
	if (state.guildId) loadServerPlaylists(state.guildId);
	const list = $("playlist-list");
	const form = $("save-queue-form");
	if (!state.session?.user) {
		form.hidden = true;
		$("import-form").hidden = true;
		$("playlists-meta").textContent = "";
		list.replaceChildren(el("li", { class: "empty", text: "Sign in with Discord to see and play your saved playlists." }));
		return;
	}
	form.hidden = false;
	$("import-form").hidden = false;
	try {
		renderPlaylists(await guildApi("playlists"));
	} catch (error) {
		list.replaceChildren(el("li", { class: "form-error", text: error.message }));
	}
}

function renderPlaylists(view) {
	$("playlists-meta").textContent =
		view.limit === null ? `${view.playlists.length} saved` : `${view.playlists.length} of ${view.limit} on the free plan`;
	$("save-queue").classList.toggle("is-locked", !view.premium);
	const list = $("playlist-list");
	list.replaceChildren();
	if (!view.playlists.length) {
		list.append(el("li", { class: "empty", text: "No playlists yet. Save the queue, or make one with /create in Discord." }));
		return;
	}
	for (const playlist of view.playlists) {
		list.append(
			el("li", {}, [
				el("a", { class: "playlist-name", href: `#/playlist/${encodeURIComponent(playlist.name)}`, text: playlist.name }),
				el("span", { class: "muted small", text: `${playlist.songs} song${playlist.songs === 1 ? "" : "s"}` }),
				el(
					"button",
					{ type: "button", class: "text-btn", disabled: playlist.songs === 0, onclick: () => playlistAction("load", playlist.name) },
					"Play",
				),
				el("button", { type: "button", class: "text-btn is-danger", onclick: () => playlistAction("delete", playlist.name) }, "Delete"),
			]),
		);
	}
}

async function playlistAction(op, name) {
	if (op === "delete" && !confirm(`Delete the playlist "${name}"? This can't be undone.`)) return;
	try {
		const body = { op, name };
		if (op === "load" && !state.player?.active) {
			const voiceChannelId = $("voice-select").value;
			if (!voiceChannelId) throw new ApiError(409, "Pick a voice channel in the Queue tab first.");
			body.voiceChannelId = voiceChannelId;
		}
		const result = await guildApi("playlist", { method: "POST", body });
		if (op === "load") {
			applyPlayer(result);
			toast(`Playing ${name}.`);
		} else {
			renderPlaylists(result);
			toast(op === "delete" ? `Deleted ${name}.` : `Saved ${name}.`);
		}
	} catch (error) {
		reportError(error);
	}
}

$("save-queue-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	if (!state.player?.premium) {
		toast("Saving the queue is a Premium feature. Redeem a code in Server settings.", true);
		return;
	}
	const name = $("save-queue-name").value.trim();
	if (!name) return;
	await playlistAction("saveQueue", name);
	$("save-queue-name").value = "";
});

// ---------------------------------------------------------------- add music

async function updateVoicePicker(p) {
	const picker = $("voice-pick");
	$("voice-hint").hidden = p.active || !isListener();
	if (p.active || isListener()) {
		picker.hidden = true;
		return;
	}
	try {
		const channels = await guildApi("channels");
		const select = $("voice-select");
		select.replaceChildren();
		const joinable = channels.filter((channel) => channel.joinable);
		for (const channel of joinable) {
			const label = channel.members ? `${channel.name} (${channel.members} listening)` : channel.name;
			select.append(el("option", { value: channel.id, text: label }));
		}
		// Preselect the channel where people already are.
		const busiest = [...joinable].sort((a, b) => b.members - a.members)[0];
		if (busiest) select.value = busiest.id;
		if (!joinable.length) select.append(el("option", { value: "", text: "No voice channel the bot can join" }));
		picker.hidden = false;
	} catch (error) {
		reportError(error);
	}
}

$("search-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const query = $("search-input").value.trim();
	const results = $("search-results");
	if (!query) {
		$("search-input").focus();
		return;
	}
	const button = event.submitter ?? $("search-form").querySelector('[type="submit"]');
	button.disabled = true;
	results.replaceChildren(el("p", { class: "muted", text: "Searching…" }));
	try {
		renderResults(await guildApi(`search?q=${encodeURIComponent(query)}`), query);
	} catch (error) {
		results.replaceChildren(el("p", { class: "form-error", text: error.message }));
	} finally {
		button.disabled = false;
	}
});

function renderResults(result, query) {
	const box = $("search-results");
	box.replaceChildren();
	if (!result.tracks.length) {
		box.append(el("p", { class: "muted", text: "No results. Try different words or paste a direct link." }));
		return;
	}

	if (result.loadType === "playlist") {
		box.append(
			el("div", { class: "result-head" }, [
				el("span", { text: `${result.playlistName ?? "Playlist"}: showing ${result.tracks.length} songs` }),
				el("button", { type: "button", class: "text-btn", onclick: () => addMusic(query, false, "Playlist added to the queue.") }, "Add whole playlist"),
			]),
		);
	}

	for (const track of result.tracks) {
		const art = safeImage(track.artworkUrl);
		const target = track.uri ?? `${track.title} ${track.author}`;
		box.append(
			el("div", { class: "row" }, [
				art ? el("img", { class: "row-art", src: art, alt: "", loading: "lazy" }) : el("span", { class: "row-art" }),
				el("div", { class: "row-text" }, [
					el("span", { class: "row-title", text: track.title }),
					el("span", { class: "row-sub", text: `${track.author}, ${track.isStream ? "live" : formatTime(track.duration)}` }),
				]),
				el("div", { class: "row-actions" }, [
					...playButtons(track, () => addMusic(target, false, (player) => (player.current?.uri === track.uri ? `Now playing: ${track.title}` : `Added to the queue: ${track.title}`))),
					songMenuButton(track),
				]),
			]),
		);
	}
}

async function addMusic(query, next, message) {
	if (state.busy) return;
	state.busy = true;
	try {
		const body = { query, next };
		// Managers pick the voice channel; members' songs start in the channel they're in.
		if (!state.player?.active && !isListener()) {
			const voiceChannelId = $("voice-select").value;
			if (!voiceChannelId) throw new ApiError(409, "Pick a voice channel the bot can join.");
			body.voiceChannelId = voiceChannelId;
		}
		const player = await guildApi("play", { method: "POST", body });
		applyPlayer(player);
		toast(typeof message === "function" ? message(player) : message);
	} catch (error) {
		reportError(error);
	} finally {
		state.busy = false;
	}
}

// ---------------------------------------------------------------- settings + server premium

const dialog = $("settings-dialog");

async function openSettings(focusPremium = false) {
	$("settings-error").textContent = "";
	try {
		const [s, premium] = await Promise.all([guildApi("settings"), guildApi("premium")]);
		$("set-prefix").value = s.prefix;
		$("set-volume").max = String(premium.limits.volume);
		$("set-volume").value = s.defaultVolume;
		$("set-dj").checked = s.djMode;
		renderCardLayout(s.cardLayout);

		const toggle247 = $("set-247");
		toggle247.checked = s.stay247;
		const locked247 = !premium.active && !s.stay247;
		toggle247.disabled = locked247 || (!s.stay247 && !s.canEnable247);
		toggle247.closest(".switch").classList.toggle("is-locked", locked247);
		const hint = $("set-247-hint");
		hint.textContent = locked247
			? "24/7 is a Premium feature."
			: !s.stay247 && !s.canEnable247
				? "Start playing in a voice channel first, then turn on 24/7."
				: "";
		hint.hidden = !hint.textContent;

		renderServerPremium(premium);
		loadBotProfile(state.guildId);
		dialog.showModal();
		if (focusPremium) $("redeem-code").focus();
	} catch (error) {
		reportError(error);
	}
}

function renderServerPremium(premium) {
	$("premium-status").textContent = premium.active
		? premium.expiresAt === null
			? "This server has Premium, with no end date."
			: `This server has Premium until ${formatDate(premium.expiresAt)}.`
		: "This server is on the free plan. Redeem a code from the bot owner to unlock Premium.";
	const perks = $("premium-perks");
	perks.replaceChildren(...PREMIUM_PERKS.map((perk) => el("li", { text: perk })));
	perks.hidden = premium.active;
	$("redeem-code").placeholder = premium.active ? "Add more time with another code" : "DESTINY-XXXX-XXXX-XXXX";
	$("nickname").disabled = !premium.active;
	$("nickname-save").disabled = !premium.active;
	$("nickname-save").classList.toggle("is-locked", !premium.active);
	for (const input of document.querySelectorAll('input[name="card-layout"]')) {
		const locked = !premium.active && input.value !== "classic";
		input.disabled = locked;
		input.closest(".layout-option").classList.toggle("is-locked", locked);
	}
	const hint = $("layout-hint");
	hint.textContent = premium.active ? "" : "Minimal, Spotlight and Cassette need Premium.";
	hint.hidden = !hint.textContent;
}

function renderCardLayout(layout) {
	for (const input of document.querySelectorAll('input[name="card-layout"]')) input.checked = input.value === layout;
}

for (const input of document.querySelectorAll('input[name="card-layout"]')) {
	input.addEventListener("change", async () => {
		if (!input.checked) return;
		const name = input.closest(".layout-option").querySelector(".layout-name").textContent;
		try {
			await guildApi("cardtheme", { method: "POST", body: { layout: input.value } });
			toast(`The now-playing card now uses ${name}.`);
		} catch (error) {
			$("settings-error").textContent = error.message;
			openSettings(false);
		}
	});
}

// ---------------------------------------------------------------- Guess the song, live

const GAME_ASK = { title: "Players type the song's title in Discord.", artist: "Players type the singer in Discord.", both: "Players type the title and the singer in Discord (a point each)." };
const GAME_MODE = { title: "Title", artist: "Artist", both: "Title and artist" };
const ROUND_MS = 30_000;
let gameClock = null;
let gameEndsAt = null;

function tickGameClock() {
	const fill = $("game-clock-fill");
	if (!gameEndsAt) {
		fill.style.width = "0%";
		return;
	}
	const left = Math.max(0, gameEndsAt - Date.now());
	fill.style.width = `${(left / ROUND_MS) * 100}%`;
	const seconds = Math.ceil(left / 1000);
	$("game-time").textContent = left > 0 ? `${seconds} ${seconds === 1 ? "second" : "seconds"} left in this round.` : "Round over: revealing the answer.";
}

function renderGame(game) {
	const panel = $("game-panel");
	panel.hidden = !game;
	if (!game) {
		clearInterval(gameClock);
		gameClock = null;
		gameEndsAt = null;
		return;
	}
	$("game-round").textContent = game.round ? `Round ${game.round} of ${game.rounds}` : `${game.rounds} rounds`;
	$("game-ask").textContent = `${game.genre} · ${GAME_MODE[game.mode] ?? ""}. ${GAME_ASK[game.mode] ?? ""}`;
	gameEndsAt = game.endsAt;
	if (!game.endsAt) {
		const found = [game.found.title && "the title", game.found.artist && "the artist"].filter(Boolean);
		$("game-time").textContent = game.round ? (found.length ? `Someone got ${found.join(" and ")}. Next round soon.` : "Next round soon.") : "Starting soon.";
	}
	tickGameClock();
	if (game.endsAt && !gameClock) gameClock = setInterval(tickGameClock, 250);
	if (!game.endsAt && gameClock) {
		clearInterval(gameClock);
		gameClock = null;
	}
	const scores = $("game-scores");
	scores.replaceChildren(
		...(game.scores.length
			? game.scores.map((entry) => el("li", {}, [el("span", { class: "game-name", text: entry.name }), el("span", { class: "game-points", text: `${entry.points} ${entry.points === 1 ? "point" : "points"}` })]))
			: [el("li", { class: "muted", text: "No points yet." })]),
	);
}

$("open-settings").addEventListener("click", () => openSettings(false));
$("plan-chip").addEventListener("click", () => openSettings(true));
$("settings-cancel").addEventListener("click", () => dialog.close());

$("settings-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	$("settings-error").textContent = "";
	const save = $("settings-save");
	save.disabled = true;
	try {
		await guildApi("settings", {
			method: "PATCH",
			body: {
				prefix: $("set-prefix").value.trim(),
				defaultVolume: Number($("set-volume").value),
				djMode: $("set-dj").checked,
				stay247: $("set-247").checked,
			},
		});
		dialog.close();
		toast("Settings saved.");
	} catch (error) {
		$("settings-error").textContent = error.message;
	} finally {
		save.disabled = false;
	}
});

$("redeem-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const code = $("redeem-code").value.trim();
	if (!code) return;
	try {
		const premium = await guildApi("redeem", { method: "POST", body: { code } });
		$("redeem-code").value = "";
		renderServerPremium(premium);
		toast("Premium unlocked for this server.");
		refreshPlayer();
		loadGuilds().catch(() => {});
		openSettings(false);
	} catch (error) {
		$("settings-error").textContent = error.message;
	}
});

initBotProfile();

$("nickname-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const nickname = $("nickname").value.trim();
	try {
		await guildApi("nickname", { method: "POST", body: { nickname: nickname || null } });
		toast(nickname ? `The bot is now called ${nickname} here.` : "Bot nickname reset.");
	} catch (error) {
		$("settings-error").textContent = error.message;
	}
});

// ---------------------------------------------------------------- web player entry points

async function renderWebKeys() {
	const guildId = state.guildId;
	let allowed = false;
	try {
		allowed = (await webPlayer.access(guildId)).guild;
	} catch {
		allowed = false;
	}
	if (guildId !== state.guildId) return;
	for (const id of ["web-listen", "web-watch"]) {
		$(id).classList.toggle("is-locked", !allowed);
		$(id).title = allowed ? "" : "Premium: personal Premium, or Premium on this server";
	}
}

$("web-listen").addEventListener("click", () => {
	if (state.player) webPlayer.openSync(state.guildId, state.player.guild.name, { muted: false });
});
$("web-watch").addEventListener("click", () => {
	if (state.player) webPlayer.openSync(state.guildId, state.player.guild.name, { muted: true });
});
$("open-webplayer").addEventListener("click", () => webPlayer.openSolo());
$("likes-web").addEventListener("click", async () => {
	try {
		const likes = await api("/api/me/likes");
		if (!likes.length) {
			toast("Like some songs first.", true);
			return;
		}
		webPlayer.openSolo(likes, 0);
	} catch (error) {
		reportError(error);
	}
});

// ---------------------------------------------------------------- roles

/** Hides manager-only controls (CSS: body.is-listener .manager-only): stop, clear, reorder, settings. */
function applyRole() {
	const listener = isListener();
	document.body.classList.toggle("is-listener", listener);
	$("tab-playlists").hidden = !state.session?.user && listener;
}

// ---------------------------------------------------------------- likes

async function loadLikes() {
	if (!state.session?.user) return;
	const likes = await api("/api/me/likes");
	state.likes = new Set(likes.map((song) => song.uri));
	if (state.player) renderLike(state.player.current);
	barLikesChanged();
}

function renderLike(track) {
	const button = $("like-btn");
	const likeable = Boolean(state.session?.user && track?.uri && /^https?:\/\//.test(track.uri));
	button.hidden = !likeable;
	if (!likeable) return;
	const liked = state.likes.has(track.uri);
	button.setAttribute("aria-pressed", String(liked));
	button.setAttribute("aria-label", liked ? `Unlike ${track.title}` : `Like ${track.title}`);
}

async function toggleLike(track) {
	if (!track?.uri) return;
	const liked = state.likes.has(track.uri);
	try {
		if (liked) {
			await api("/api/me/likes/remove", { method: "POST", body: { uri: track.uri } });
			state.likes.delete(track.uri);
			toast(`Removed from your liked songs.`);
		} else {
			await api("/api/me/likes", { method: "POST", body: { uri: track.uri, title: track.title, author: track.author, artworkUrl: track.artworkUrl, duration: track.duration } });
			state.likes.add(track.uri);
			toast(`Liked ${track.title}.`);
		}
		renderLike(state.player?.current ?? track);
		barLikesChanged();
	} catch (error) {
		reportError(error);
	}
}

$("like-btn").addEventListener("click", () => {
	if (state.player?.current) toggleLike(state.player.current);
});

// ---------------------------------------------------------------- my music

async function loadMyMusic() {
	const [me, likes, history] = await Promise.all([api("/api/me"), api("/api/me/likes"), api("/api/me/history")]);
	state.likes = new Set(likes.map((song) => song.uri));
	const s = me.stats;
	$("me-lede").textContent = s.plays
		? `${s.plays} songs in ${s.servers} server${s.servers === 1 ? "" : "s"}${s.firstPlay ? ` since ${formatDate(s.firstPlay)}` : ""}.`
		: "Songs you add show up here, from every server.";
	const stat = (value, label) => el("div", { class: "stat glass" }, [el("div", { class: "stat-value", text: value }), el("div", { class: "stat-label", text: label })]);
	$("me-stats").replaceChildren(stat(String(s.plays), "Songs played"), stat(s.listenedMs >= 3_600_000 ? `${(s.listenedMs / 3_600_000).toFixed(1)} h` : formatDuration(s.listenedMs), "Music played"), stat(String(me.likes.count), "Liked songs"));

	const select = $("send-guild");
	const previous = select.value;
	select.replaceChildren(
		...(me.servers.length
			? me.servers.map((g) => el("option", { value: g.id, text: g.name }))
			: [el("option", { value: "", text: "None of your servers has the bot" })]),
	);
	if (me.servers.some((g) => g.id === previous)) select.value = previous;

	webPlayer
		.access(null)
		.then((a) => $("likes-web").classList.toggle("is-locked", !a.personal))
		.catch(() => {});
	$("likes-meta").textContent = me.likes.limit ? `${me.likes.count} of ${me.likes.limit} on the free plan` : `${me.likes.count} songs`;
	$("likes-list").replaceChildren(
		...(likes.length
			? likes.map((song) => {
					const art = safeImage(song.artworkUrl);
					return el("li", { class: "row is-readonly" }, [
						art ? el("img", { class: "row-art", src: art, alt: "", loading: "lazy" }) : el("span", { class: "row-art" }),
						el("div", { class: "row-text" }, [
							el("span", { class: "row-title", text: song.title }),
							el("span", { class: "row-sub", text: [song.author, song.duration ? formatTime(song.duration) : null].filter(Boolean).join(", ") }),
						]),
						el("div", { class: "row-actions" }, [
							el("button", { type: "button", class: "text-btn", title: "Play in this browser (Premium)", onclick: () => webPlayer.openSolo(likes, likes.indexOf(song)) }, "Play here"),
							el("button", { type: "button", class: "text-btn", onclick: (e) => sendLiked(e.currentTarget, song) }, "Add"),
							songMenuButton(song),
							el(
								"button",
								{
									type: "button",
									class: "icon-btn",
									"aria-label": `Unlike ${song.title}`,
									title: "Unlike",
									onclick: async () => {
										await toggleLike(song);
										loadMyMusic().catch(reportError);
									},
								},
								icon(ICONS.remove),
							),
						]),
					]);
				})
			: [el("li", { class: "empty", text: "No liked songs yet. Press the heart next to a song, or use /like in Discord." })]),
	);

	$("me-history").replaceChildren(
		...(history.length
			? history.slice(0, 25).map((row) =>
					el("li", { class: "history-row row is-readonly" }, [
						safeImage(row.artworkUrl) ? el("img", { class: "row-art", src: row.artworkUrl, alt: "", loading: "lazy" }) : el("span", { class: "row-art" }),
						el("div", { class: "row-text" }, [
							el("span", { class: "row-title", text: row.title }),
							el("span", { class: "row-sub", text: [row.author, row.guildName ?? "a server the bot left", timeAgo(row.playedAt)].join(", ") }),
						]),
						row.uri ? el("div", { class: "row-actions" }, [songMenuButton(row)]) : null,
					]),
				)
			: [el("li", { class: "empty", text: "Nothing yet." })]),
	);

	const top = s.topTracks;
	$("me-top").replaceChildren(
		...(top.length
			? top.map((t) => el("li", { vars: { "--share": `${(t.plays / top[0].plays) * 100}%` } }, [el("span", { text: `${t.title}, ${t.author}` }), el("span", { text: String(t.plays) })]))
			: [el("li", { class: "empty", text: "Play a few songs to see your favourites." })]),
	);

	const premium = me.premium;
	$("me-premium").textContent = premium.active
		? premium.expiresAt
			? `You have personal Premium until ${formatDate(premium.expiresAt)}: unlimited likes and playlists in every server.`
			: "You have personal Premium for good: unlimited likes and playlists in every server."
		: `Personal Premium removes the ${me.likes.limit ?? 100}-like and 3-playlist limits in every server. Bot owners hand out codes.`;
}

async function sendLiked(button, song) {
	const select = $("send-guild");
	const guildId = select.value;
	if (!guildId) {
		toast("Pick a server first.", true);
		return;
	}
	button.disabled = true;
	try {
		const player = await api(`/api/guilds/${guildId}/play`, { method: "POST", body: { query: song.uri, next: false } });
		toast(player.current?.uri === song.uri ? `Now playing: ${song.title}` : `Added to the queue: ${song.title}`);
	} catch (error) {
		reportError(error);
	} finally {
		button.disabled = false;
	}
}

$("me-redeem").addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = event.submitter;
	button.disabled = true;
	try {
		await api("/api/me/redeem", { method: "POST", body: { code: $("me-code").value.trim() } });
		$("me-code").value = "";
		toast("Personal Premium is on. Enjoy!");
		loadMyMusic().catch(reportError);
	} catch (error) {
		reportError(error);
	} finally {
		button.disabled = false;
	}
});

// ---------------------------------------------------------------- keyboard shortcuts

const keysDialog = $("keys-dialog");
$("keys-close").addEventListener("click", () => keysDialog.close());

document.addEventListener("keydown", (event) => {
	if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
	if ($("app").hidden || document.querySelector("dialog[open]")) return;
	const target = event.target;
	if (target.closest?.("input, select, textarea, [contenteditable='true']")) {
		if (event.key === "Escape") target.blur();
		return;
	}
	if (event.key === "?") {
		event.preventDefault();
		keysDialog.showModal();
		return;
	}
	const p = state.player;
	if (!state.guildId || !p) return;
	const onButton = target.closest?.("button, a, [role='tab']");
	if (event.key === "h" || event.key === "H") {
		if (p.current && state.session?.user) toggleLike(p.current);
		return;
	}

	switch (event.key) {
		case " ":
			if (onButton || !p.active || !p.current) return;
			event.preventDefault();
			togglePlay();
			break;
		case "n":
		case "N":
			if (p.active) control("skip");
			break;
		case "p":
		case "P":
			if (p.active && p.hasPrevious) control("previous");
			break;
		case "ArrowRight":
		case "ArrowLeft": {
			if (onButton || !p.current?.isSeekable || p.current.isStream) return;
			event.preventDefault();
			const delta = event.key === "ArrowRight" ? SEEK_STEP_MS : -SEEK_STEP_MS;
			control("seek", Math.round(Math.min(p.current.duration, Math.max(0, currentPosition() + delta))));
			break;
		}
		case "ArrowUp":
		case "ArrowDown": {
			if (onButton || !p.active) return;
			event.preventDefault();
			const delta = event.key === "ArrowUp" ? VOLUME_STEP : -VOLUME_STEP;
			setVolume(Math.min(p.limits.volume, Math.max(0, Number($("volume").value) + delta)));
			break;
		}
		case "m":
		case "M":
			if (!p.active) return;
			if (p.volume > 0) {
				state.unmuteVolume = p.volume;
				setVolume(0, { immediate: true });
				toast("Muted.");
			} else {
				setVolume(Math.min(p.limits.volume, state.unmuteVolume || 100), { immediate: true });
				toast("Unmuted.");
			}
			break;
		case "s":
		case "S":
			if (p.active && p.queueLength > 1) control("shuffle").then((ok) => ok && toast("Queue shuffled."));
			break;
		case "l":
		case "L":
			if (p.active) cycleLoop();
			break;
		case "/":
			event.preventDefault();
			selectTab("queue", false);
			$("search-input").focus();
			break;
		default:
			return;
	}
});

// ---------------------------------------------------------------- start

document.addEventListener("visibilitychange", () => {
	if (!document.hidden && state.guildId && !live.ready) refreshPlayer();
});

setUnauthorizedHandler(() => showLogin());
buildFx();
setFill($("volume"));

api("/api/session")
	.then((session) => {
		state.session = session;
		return session.authenticated ? showApp() : showLogin();
	})
	.catch(() => {
		$("app").hidden = false;
		toast("Can't reach the bot. Is it running?", true);
	});

initExtras({
	guildApi,
	getPlayer: () => state.player,
	applyPlayer,
	renderPlaylists,
	isListener,
});

/** Opens a server's Now playing on one of its tabs (the player bar's Up next and Lyrics buttons). */
function openPanel(guildId, tab) {
	state.pendingTab = tab;
	if (location.hash === `#/guild/${guildId}`) applyPendingTab();
	else location.hash = `#/guild/${guildId}`;
}

function applyPendingTab() {
	const tab = state.pendingTab;
	state.pendingTab = null;
	if (!tab || $(`tab-${tab}`).hidden) return;
	selectTab(tab, false);
	$(`tab-${tab}`).scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

initBar({
	openPanel,
	roleOf,
	canLike: () => Boolean(state.session?.user),
	isLiked: (track) => state.likes.has(track.uri),
	toggleLike,
	onPlayer: (player) => {
		if (player.guild.id === state.guildId) applyPlayer(player);
	},
});

initPlaylists({
	session: () => state.session,
	guilds: () => state.guilds,
	contextGuild: () => state.guildId ?? barGuild() ?? state.guilds?.[0]?.id ?? null,
	currentGuild: () => state.guildId,
	roleOf,
	applyPlayer: (player) => {
		if (player.guild.id === state.guildId && !$("guild-view").hidden) applyPlayer(player);
	},
});

initHome({ session: () => state.session });
initRecap({ session: () => state.session, guilds: () => state.guilds });

initCatalog({
	session: () => state.session,
	guilds: () => state.guilds,
	roleOf,
	currentGuild: () => (location.hash.match(/^#\/guild\/(\d{17,20})$/) ? state.guildId : null),
	applyPlayer: (player) => {
		if (player.guild.id === state.guildId && !$("guild-view").hidden) applyPlayer(player);
	},
});
bindRelated(() => state.player?.current ?? null);

$("np-more").addEventListener("click", (event) => {
	event.stopPropagation();
	if (state.player?.current) openSongMenu(event.currentTarget, state.player.current);
});
$("bar-more").addEventListener("click", (event) => {
	event.stopPropagation();
	const current = barCurrent();
	if (current) openSongMenu(event.currentTarget, current);
});

// ---------------------------------------------------------------- top bar: search, menu, account

$("top-search").addEventListener("submit", (event) => {
	event.preventDefault();
	const query = $("top-q").value.trim();
	if (!query) return;
	// A link opens its card (picture, title, Play in Discord or in the browser); words open the search page.
	const type = isLink(query) ? "songs" : location.hash.startsWith("#/search") ? (new URLSearchParams(location.hash.slice(9)).get("type") ?? "songs") : "songs";
	const hash = searchHash(query, type);
	if (location.hash === hash) route();
	else location.hash = hash;
});

// Pasting a link needs no Enter: it's read straight away.
for (const [input, form] of [
	["top-q", "top-search"],
	["search-input", "search-form"],
]) {
	$(input).addEventListener("paste", () => {
		setTimeout(() => {
			if (isLink($(input).value)) $(form).requestSubmit();
		});
	});
}

function closeNav() {
	document.body.classList.remove("nav-open");
	$("nav-toggle").setAttribute("aria-expanded", "false");
	$("nav-scrim").hidden = true;
}

$("nav-toggle").addEventListener("click", () => {
	const open = !document.body.classList.contains("nav-open");
	document.body.classList.toggle("nav-open", open);
	$("nav-toggle").setAttribute("aria-expanded", String(open));
	$("nav-scrim").hidden = !open;
});
$("nav-scrim").addEventListener("click", closeNav);

function setAccountMenu(open) {
	$("account-menu").hidden = !open;
	$("account-btn").setAttribute("aria-expanded", String(open));
}
$("account-btn").addEventListener("click", () => setAccountMenu($("account-menu").hidden));
document.addEventListener("click", (event) => {
	if (!$("account-menu").hidden && !event.target.closest(".account")) setAccountMenu(false);
});
document.addEventListener("keydown", (event) => {
	if (event.key !== "Escape") return;
	if (!$("account-menu").hidden) {
		setAccountMenu(false);
		$("account-btn").focus();
	}
	if (document.body.classList.contains("nav-open")) closeNav();
});

// ---------------------------------------------------------------- Now playing: Song / Video

// Video mode lays the web player (official YouTube embed, synced to the bot) over the artwork.
const stage = { on: false, raf: 0 };

function placeStage() {
	stage.raf = 0;
	if (!stage.on) return;
	const rect = $("np-stage").getBoundingClientRect();
	const dock = $("wp");
	dock.style.setProperty("--stage-x", `${rect.left}px`);
	dock.style.setProperty("--stage-y", `${rect.top}px`);
	dock.style.setProperty("--stage-w", `${rect.width}px`);
	dock.style.setProperty("--stage-h", `${rect.height}px`);
}

function queuePlaceStage() {
	if (stage.on && !stage.raf) stage.raf = requestAnimationFrame(placeStage);
}

function renderStageSwitch() {
	$("np-song").setAttribute("aria-pressed", String(!stage.on));
	$("np-video").setAttribute("aria-pressed", String(stage.on));
	document.querySelector(".deck").classList.toggle("is-video", stage.on);
}

function unstage() {
	if (!stage.on) return;
	stage.on = false;
	$("wp").classList.remove("staged");
	renderStageSwitch();
}

/** Leaving Now playing: a muted video closes; a web player with sound keeps playing in its dock. */
function leaveVideo() {
	if (!stage.on) return;
	const muted = webPlayer.isMuted();
	unstage();
	if (muted) webPlayer.close();
}

$("np-song").addEventListener("click", () => {
	if (!stage.on) return;
	leaveVideo();
});
$("np-video").addEventListener("click", async () => {
	if (stage.on || !state.player) return;
	if (!state.player.current) {
		toast("Nothing is playing yet.", true);
		return;
	}
	let allowed = false;
	try {
		allowed = (await webPlayer.access(state.guildId)).guild;
	} catch {
		allowed = false;
	}
	if (!allowed) {
		toast("Video is a Premium feature: personal Premium, or Premium on this server.", true);
		return;
	}
	stage.on = true;
	renderStageSwitch();
	$("wp").classList.add("staged");
	placeStage();
	const following = webPlayer.followedGuild() === state.guildId;
	if (!following) await webPlayer.openSync(state.guildId, state.player.guild.name, { muted: true });
	queuePlaceStage();
});
webPlayer.onClose(unstage);
window.addEventListener("scroll", queuePlaceStage, { passive: true, capture: true });
window.addEventListener("resize", queuePlaceStage);
new ResizeObserver(queuePlaceStage).observe($("np-stage"));

// ---------------------------------------------------------------- installable app

if ("serviceWorker" in navigator && window.isSecureContext) {
	navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

let installPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
	event.preventDefault();
	installPrompt = event;
	$("install-app").hidden = false;
});
window.addEventListener("appinstalled", () => {
	installPrompt = null;
	$("install-app").hidden = true;
	toast("Destiny Music is installed. Open it from your apps.");
});
$("install-app").addEventListener("click", async () => {
	if (!installPrompt) return;
	installPrompt.prompt();
	await installPrompt.userChoice.catch(() => undefined);
	installPrompt = null;
	$("install-app").hidden = true;
});
