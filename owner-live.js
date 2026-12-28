// Destiny Music Control Center: Live servers. A grid of every voice channel the bot is in (who's listening,
// what's playing), the rest of the servers below, a panel to run any server, and song search.
import { $, api, el, ICONS, icon, initials, reportError, safeImage, toast } from "/common.js";
import { blockWithDialog } from "/owner-blocks.js";
import { renderProfileTab, renderSettingsTab } from "/owner-server.js";

/** Served through the Vercel website (vercel-site/), which can't carry the live connection: poll instead. */
const VIA_PROXY = document.documentElement.dataset.site === "proxy";
const PANEL_MS = VIA_PROXY ? 3000 : 2500;
const REST_PAGE = 48;
const EFFECTS = ["nightcore", "vaporwave", "karaoke", "8d", "tremolo", "vibrato", "lowpass", "distortion", "earrape"];
const EFFECT_NAMES = { nightcore: "Nightcore", vaporwave: "Vaporwave", karaoke: "Karaoke", "8d": "8D", tremolo: "Tremolo", vibrato: "Vibrato", lowpass: "Low-pass", distortion: "Distortion", earrape: "Very loud" };
const AUTOPLAY = [
	["off", "Off"],
	["similar", "Similar songs"],
	["artist", "Same artist"],
	["discover", "Discover new"],
];
const LOOP_NEXT = { off: "queue", queue: "track", track: "off" };
const LOOP_NAMES = { off: "Loop off", queue: "Looping the queue", track: "Looping this song" };
const ICON_PATHS = {
	pause: "M7 5h4v14H7zm6 0h4v14h-4z",
	next: "M6 5l9 7-9 7zm10 0h2v14h-2z",
	prev: "M18 5l-9 7 9 7zM6 5h2v14H6z",
	stop: "M6 6h12v12H6z",
	shuffle: "M4 7h3l9 10h4m0 0-2-2m2 2-2 2M4 17h3l3-3.3M14 10.3 16 7h4m0 0-2-2m2 2-2 2",
	loop: "M7 7h10l-2-2m2 2-2 2M17 17H7l2 2m-2-2 2-2",
	close: "M6 6l12 12M18 6 6 18",
	search: "M10.5 4a6.5 6.5 0 1 0 4 11.6l4 4 1.4-1.4-4-4A6.5 6.5 0 0 0 10.5 4zm0 2a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z",
};

const live = {
	voice: [],
	guilds: [],
	guildsAt: 0,
	filter: "all",
	text: "",
	restShown: REST_PAGE,
	fetchedAt: 0,
	open: null,
	player: null,
	playerAt: 0,
	panelTimer: null,
	channels: null,
	pickSong: null,
	tab: "player",
	selecting: false,
	selected: new Set(),
	socket: null,
	socketReady: false,
	pushedAt: 0,
	retry: 0,
	run: async (_button, task) => task(),
	confirm: async (message) => window.confirm(message),
};

const clock = (ms) => {
	const total = Math.max(0, Math.floor(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = String(total % 60).padStart(2, "0");
	return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};
const people = (members) => members.filter((m) => !m.bot);
const svgIcon = (name) => icon(ICON_PATHS[name] ?? ICONS[name]);
const guildApi = (guildId, path, options) => api(`/api/guilds/${guildId}/${path}`, options);

function logo(guild, size) {
	return safeImage(guild.iconUrl)
		? el("img", { class: "lv-logo", src: guild.iconUrl, alt: "", width: size, height: size, loading: "lazy" })
		: el("span", { class: "lv-logo lv-logo-empty", "aria-hidden": "true", text: initials(guild.name) || "?" });
}

function face(member) {
	return safeImage(member.avatarUrl)
		? el("img", { class: "lv-face", src: member.avatarUrl, alt: "", width: 28, height: 28, loading: "lazy" })
		: el("span", { class: "lv-face lv-face-empty", "aria-hidden": "true", text: initials(member.name) || "?" });
}

/** Where the song is now: the reading plus the time since, while it plays. */
function positionOf(view, fetchedAt) {
	if (!view.current) return 0;
	const moving = view.playing && !view.paused && !view.current.isStream;
	return Math.min(view.current.duration || 0, view.position + (moving ? Date.now() - fetchedAt : 0));
}

// ---------------------------------------------------------------- grid

export async function loadLive() {
	connectSocket();
	// The live connection sends every change; poll only when it's down or quiet for a while.
	if (!(live.socketReady && Date.now() - live.pushedAt < 30_000)) {
		live.voice = await api("/api/owner/voice");
		live.fetchedAt = Date.now();
	}
	// The full server list changes slowly: refresh it every minute.
	if (Date.now() - live.guildsAt > 60_000) {
		live.guilds = await api("/api/owner/guilds?range=7d").catch(() => live.guilds);
		live.guildsAt = Date.now();
	}
	renderLive();
	if (live.open) renderMembers();
	if (live.pendingOpen) {
		const guildId = live.pendingOpen;
		live.pendingOpen = null;
		openPanel(guildId);
		showTab("profile");
	}
}

function matches(text, ...fields) {
	if (!text) return true;
	return fields.some((field) => field?.toLowerCase().includes(text));
}

function renderLive() {
	const text = live.text;
	const voiceIds = new Set(live.voice.map((v) => v.guild.id));
	const listening = live.voice.reduce((sum, v) => sum + people(v.members).length, 0);
	$("lv-lede").textContent = live.voice.length
		? `In ${live.voice.length} voice ${live.voice.length === 1 ? "channel" : "channels"} with ${listening} ${listening === 1 ? "person" : "people"}, across ${live.guilds.length || "–"} servers.`
		: `Not in any voice channel right now, across ${live.guilds.length || "–"} servers.`;

	const voice = live.voice.filter((v) => {
		if (live.filter === "playing" && !(v.playing && !v.paused)) return false;
		if (live.filter === "paused" && !v.paused) return false;
		if (live.filter === "premium" && !v.premium) return false;
		if (live.filter === "idle") return false;
		return matches(text, v.guild.name, v.channel.name, v.current?.title, v.current?.author, ...v.members.map((m) => m.name));
	});
	const grid = $("lv-voice");
	grid.replaceChildren(...voice.map(voiceCard));
	$("lv-voice-empty").hidden = voice.length > 0;
	$("lv-voice-empty").textContent = live.voice.length ? "No voice channel matches." : "The bot isn't in a voice channel. Search for a song above to start one.";

	const rest = live.guilds.filter((g) => {
		if (voiceIds.has(g.id)) return false;
		if (["playing", "paused"].includes(live.filter)) return false;
		if (live.filter === "premium" && !g.premium) return false;
		return matches(text, g.name);
	});
	$("lv-rest-h").textContent = rest.length ? `Other servers (${rest.length})` : "Other servers";
	$("lv-rest").replaceChildren(...rest.slice(0, live.restShown).map(serverCard));
	$("lv-rest-empty").hidden = rest.length > 0;
	$("lv-more").hidden = rest.length <= live.restShown;
	$("lv-more").textContent = `Show ${Math.min(REST_PAGE, rest.length - live.restShown)} more`;
	tickCards();
}

function voiceCard(view) {
	const track = view.current;
	const humans = people(view.members);
	const state = view.quiet ? "Game or welcome clip" : view.paused ? "Paused" : view.playing ? null : "Idle";
	const art = safeImage(track?.artworkUrl);
	const picked = live.selected.has(view.guild.id);
	return el("li", { class: `lv-card${live.selecting ? " is-selecting" : ""}${picked ? " is-picked" : ""}`, "data-guild": view.guild.id }, [
		live.selecting
			? el("label", { class: "lv-pickbox" }, [
					el("input", { type: "checkbox", checked: picked, "aria-label": `Select ${view.guild.name}`, onchange: (e) => toggleSelected(view.guild.id, e.currentTarget.checked) }),
				])
			: null,
		el(
			"button",
			{ type: "button", class: "lv-hit", "aria-label": `Manage ${view.guild.name}: ${track ? `${track.title} by ${track.author}` : "nothing playing"}, ${humans.length} listening`, onclick: () => (live.selecting ? toggleSelected(view.guild.id, !live.selected.has(view.guild.id), true) : openPanel(view.guild.id)) },
			[
				el("div", { class: `lv-thumb${art ? "" : " lv-thumb-empty"}` }, [
					art ? el("img", { class: "lv-thumb-blur", src: art, alt: "", loading: "lazy" }) : null,
					art ? el("img", { class: "lv-thumb-art", src: art, alt: "", loading: "lazy" }) : el("span", { class: "lv-thumb-mark", text: initials(view.guild.name) || "♪" }),
					el("span", { class: `lv-badge${state ? " is-state" : ""}`, "data-left": "", text: state ?? (track?.isStream ? "Live" : "") }),
					el("span", { class: "lv-progress", "aria-hidden": "true" }, el("i", {})),
				]),
				el("div", { class: "lv-meta" }, [
					logo(view.guild, 36),
					el("div", { class: "lv-text" }, [
						el("strong", { class: "lv-title", text: track ? track.title : "Nothing playing" }),
						el("span", { class: "lv-sub", text: view.guild.name }),
						el("span", { class: "lv-sub", text: `${view.channel.name} · ${humans.length} listening${view.queueLength ? ` · ${view.queueLength} up next` : ""}` }),
					]),
				]),
			],
		),
		el("ul", { class: "lv-faces", "aria-label": `In ${view.channel.name}` }, [
			...humans.slice(0, 7).map((m) => el("li", { title: m.name }, [face(m), el("span", { class: "visually-hidden", text: m.name })])),
			humans.length > 7 ? el("li", { class: "lv-face-more", text: `+${humans.length - 7}` }) : null,
			humans.length === 0 ? el("li", { class: "lv-nobody", text: "Nobody listening" }) : null,
		]),
	]);
}

function serverCard(guild) {
	return el(
		"li",
		{ class: "lv-server" },
		el("button", { type: "button", class: "lv-server-hit", onclick: () => openPanel(guild.id) }, [
			logo(guild, 44),
			el("span", { class: "lv-server-text" }, [
				el("strong", { text: guild.name }),
				el("span", { class: "lv-sub", text: `${guild.memberCount.toLocaleString()} members${guild.premium ? " · Premium" : ""}${guild.blocked ? " · Blocked" : ""}` }),
			]),
		]),
	);
}

/** Moves every card's progress line and time-left badge once a second. */
function tickCards() {
	for (const view of live.voice) {
		const card = document.querySelector(`.lv-card[data-guild="${view.guild.id}"]`);
		if (!card || !view.current || view.current.isStream) continue;
		const at = positionOf(view, live.fetchedAt);
		const duration = view.current.duration || 1;
		card.querySelector(".lv-progress i").style.setProperty("--p", `${Math.min(100, (at / duration) * 100)}%`);
		const badge = card.querySelector(".lv-badge");
		if (!badge.classList.contains("is-state")) badge.textContent = `${clock(duration - at)} left`;
	}
	if (live.open && live.player) tickPanel();
}

// ---------------------------------------------------------------- panel

function voiceOf(guildId) {
	return live.voice.find((v) => v.guild.id === guildId) ?? null;
}

function guildOf(guildId) {
	const v = voiceOf(guildId);
	if (v) return { ...v.guild, premium: v.premium };
	return live.guilds.find((g) => g.id === guildId) ?? { id: guildId, name: "Server", iconUrl: null, memberCount: 0, premium: false };
}

export function openPanel(guildId) {
	live.open = guildId;
	live.player = null;
	live.channels = null;
	const guild = guildOf(guildId);
	const dialog = $("lv-panel");
	$("lv-p-logo").replaceChildren(logo(guild, 56));
	$("lv-p-name").textContent = guild.name;
	$("lv-p-full").href = `/#/guild/${guildId}`;
	$("lv-p-search").value = "";
	$("lv-p-results").replaceChildren();
	renderServerActions();
	renderMembers();
	showTab("player");
	$("lv-tab-profile").replaceChildren();
	$("lv-tab-settings").replaceChildren();
	if (!dialog.open) dialog.showModal();
	refreshPanel();
	loadMoveTargets();
	sendSocket({ type: "subscribe", guildId });
	clearInterval(live.panelTimer);
	live.panelTimer = setInterval(() => {
		// The live connection pushes player changes; poll only as a fallback.
		if (!document.hidden && !(live.socketReady && Date.now() - live.playerAt < 10_000)) refreshPanel();
	}, PANEL_MS);
}

const tabCtx = {
	run: (button, task) => live.run(button, task),
	confirm: (message) => live.confirm(message),
	changed: () => {
		live.guildsAt = 0;
		loadLive().catch(() => undefined);
		renderServerActions();
	},
	left: () => {
		closePanel();
		live.guildsAt = 0;
		loadLive().catch(() => undefined);
	},
	openUser: (userId) => {
		closePanel();
		window.dispatchEvent(new CustomEvent("owner:user", { detail: userId }));
	},
};

function showTab(name) {
	live.tab = name;
	for (const tab of document.querySelectorAll("[data-lv-tab]")) {
		const on = tab.dataset.lvTab === name;
		tab.setAttribute("aria-selected", String(on));
		tab.tabIndex = on ? 0 : -1;
	}
	$("lv-tab-player").hidden = name !== "player";
	$("lv-tab-profile").hidden = name !== "profile";
	$("lv-tab-settings").hidden = name !== "settings";
	const guildId = live.open;
	if (!guildId) return;
	if (name === "profile") renderProfileTab($("lv-tab-profile"), guildId, tabCtx).catch(reportError);
	if (name === "settings") renderSettingsTab($("lv-tab-settings"), guildId, tabCtx).catch(reportError);
}

/** The voice channels the bot could move to (only while it's in one). */
async function loadMoveTargets() {
	const form = $("lv-p-move");
	const guildId = live.open;
	const voice = voiceOf(guildId);
	form.hidden = true;
	if (!voice) return;
	const channels = await guildApi(guildId, "channels").catch(() => []);
	if (live.open !== guildId) return;
	const targets = channels.filter((c) => c.joinable && c.id !== voice.channel.id);
	if (!targets.length) return;
	$("lv-p-move-to").replaceChildren(...targets.map((c) => el("option", { value: c.id, text: `${c.name}${c.members ? ` (${c.members})` : ""}` })));
	form.hidden = false;
}

function closePanel() {
	sendSocket({ type: "unsubscribe" });
	live.open = null;
	clearInterval(live.panelTimer);
	const dialog = $("lv-panel");
	if (dialog.open) dialog.close();
}

async function refreshPanel() {
	const guildId = live.open;
	if (!guildId) return;
	try {
		const player = await guildApi(guildId, "player");
		if (live.open !== guildId) return;
		applyPanel(player);
	} catch (error) {
		reportError(error);
	}
}

function applyPanel(player) {
	live.player = player;
	live.playerAt = Date.now();
	renderNow();
	renderQueue();
	renderEffects();
}

async function act(button, task, done) {
	return live.run(button, async () => {
		const result = await task();
		if (result && typeof result === "object" && "queue" in result) applyPanel(result);
		if (done) toast(done);
		return result;
	});
}

function control(button, op, value, to) {
	return act(button, () => guildApi(live.open, "control", { method: "POST", body: { op, value, to } }));
}

function renderSub() {
	const guild = guildOf(live.open);
	const voice = voiceOf(live.open);
	const bits = [`${(guild.memberCount ?? 0).toLocaleString()} members`];
	if (guild.premium) bits.push("Premium");
	bits.push(voice ? `in ${voice.channel.name}` : "not in a voice channel");
	$("lv-p-sub").textContent = bits.join(" · ");
}

function renderNow() {
	const p = live.player;
	renderSub();
	const box = $("lv-p-now");
	if (!p.current) {
		box.replaceChildren(
			el("p", { class: "lv-quiet", text: p.active ? "Nothing is playing. Search for a song below to add it." : "The bot isn't in a voice channel here. Search for a song below, pick a channel, and it joins." }),
		);
		return;
	}
	const t = p.current;
	const loop = p.repeatMode ?? "off";
	const seek = el("input", { type: "range", class: "lv-seek", min: 0, max: t.duration || 0, step: 1000, "aria-label": "Seek", disabled: t.isStream || !t.isSeekable });
	seek.addEventListener("change", () => control(seek, "seek", Number(seek.value)));
	const volume = el("input", { type: "range", class: "lv-volume", min: 0, max: p.limits?.volume ?? 100, value: p.volume, "aria-label": `Volume ${p.volume}%` });
	let volumeTimer;
	volume.addEventListener("input", () => {
		volume.setAttribute("aria-label", `Volume ${volume.value}%`);
		$("lv-p-vol").textContent = `${volume.value}%`;
		clearTimeout(volumeTimer);
		volumeTimer = setTimeout(() => control(null, "volume", Number(volume.value)), 250);
	});
	const key = (name, label, onclick, pressed) =>
		el("button", { type: "button", class: `lv-key${name === "play" || name === "pause" ? " lv-key-main" : ""}`, title: label, "aria-label": label, "aria-pressed": pressed === undefined ? undefined : String(pressed), onclick }, svgIcon(name));
	const autoplay = el(
		"select",
		{ class: "lv-select", "aria-label": "When the queue ends" },
		AUTOPLAY.map(([value, label]) => el("option", { value, text: label, selected: (p.autoplayMode ?? "off") === value })),
	);
	autoplay.addEventListener("change", () => control(autoplay, "autoplay", autoplay.value));
	box.replaceChildren(
		el("div", { class: "lv-now" }, [
			safeImage(t.artworkUrl) ? el("img", { class: "lv-now-art", src: t.artworkUrl, alt: "", width: 112, height: 112 }) : el("span", { class: "lv-now-art lv-thumb-empty", "aria-hidden": "true" }),
			el("div", { class: "lv-now-text" }, [
				el("strong", { class: "lv-now-title", text: t.title }),
				el("span", { class: "lv-sub", text: t.author }),
				el("span", { class: "lv-sub", text: t.requester ? `Added by ${t.requester}` : p.game ? "Guess the song round" : "" }),
			]),
		]),
		el("div", { class: "lv-seekrow" }, [el("span", { id: "lv-p-at", class: "lv-time", text: "0:00" }), seek, el("span", { class: "lv-time", text: t.isStream ? "Live" : clock(t.duration) })]),
		el("div", { class: "lv-keys" }, [
			key("prev", "Previous song", (e) => control(e.currentTarget, "previous")),
			p.paused ? key("play", "Resume", (e) => control(e.currentTarget, "resume")) : key("pause", "Pause", (e) => control(e.currentTarget, "pause")),
			key("next", "Skip", (e) => control(e.currentTarget, "skip")),
			key("shuffle", "Shuffle the queue", (e) => act(e.currentTarget, () => guildApi(live.open, "control", { method: "POST", body: { op: "shuffle" } }), "Queue shuffled.")),
			key("loop", LOOP_NAMES[loop], (e) => control(e.currentTarget, "loop", LOOP_NEXT[loop]), loop !== "off"),
			key("stop", "Stop and clear the queue", async (e) => {
				if (await live.confirm(`Stop the music in ${guildOf(live.open).name} and clear its queue?`)) control(e.currentTarget, "stop");
			}),
			el("label", { class: "lv-volrow" }, [el("span", { class: "visually-hidden", text: "Volume" }), volume, el("span", { id: "lv-p-vol", class: "lv-time", text: `${p.volume}%` })]),
		]),
		el("label", { class: "lv-autoplay" }, [el("span", { text: "When the queue ends" }), autoplay]),
	);
	tickPanel();
}

function tickPanel() {
	const p = live.player;
	if (!p?.current) return;
	const at = positionOf(p, live.playerAt);
	const seek = document.querySelector("#lv-p-now .lv-seek");
	if (seek && document.activeElement !== seek) seek.value = String(at);
	const label = $("lv-p-at");
	if (label) label.textContent = clock(at);
}

function renderQueue() {
	const p = live.player;
	const list = $("lv-p-queue");
	$("lv-p-queue-h").textContent = p.queueLength ? `Up next (${p.queueLength})` : "Up next";
	$("lv-p-clear").disabled = !p.queueLength;
	$("lv-p-dedupe").disabled = p.queueLength < 2;
	if (!p.queue.length) {
		list.replaceChildren(el("li", { class: "lv-quiet", text: "The queue is empty." }));
		return;
	}
	const last = p.queue.length - 1;
	const small = (name, label, onclick, disabled) => el("button", { type: "button", class: "icon-btn", title: label, "aria-label": label, disabled, onclick }, icon(ICONS[name]));
	list.replaceChildren(
		...p.queue.map((track, index) =>
			el("li", { class: "lv-row", "data-index": String(index) }, [
				el("span", { class: "lv-grip", title: "Drag to move", "aria-hidden": "true" }, icon(ICONS.grip)),
				el("span", { class: "lv-row-n", text: String(index + 1) }),
				el("span", { class: "lv-row-text" }, [el("span", { class: "lv-row-title", text: track.title }), el("span", { class: "lv-sub", text: `${track.author}${track.requester ? ` · ${track.requester}` : ""}` })]),
				el("span", { class: "lv-time", text: track.isStream ? "Live" : clock(track.duration) }),
				el("span", { class: "lv-row-keys" }, [
					small("play", `Play ${track.title} now`, (e) => control(e.currentTarget, "jump", index)),
					small("up", `Move ${track.title} up`, (e) => control(e.currentTarget, "move", index, index - 1), index === 0),
					small("down", `Move ${track.title} down`, (e) => control(e.currentTarget, "move", index, index + 1), index === last),
					small("remove", `Remove ${track.title}`, (e) => control(e.currentTarget, "remove", index)),
				]),
			]),
		),
		p.queueLength > p.queue.length ? el("li", { class: "lv-quiet", text: `And ${p.queueLength - p.queue.length} more.` }) : null,
	);
}

function renderEffects() {
	const p = live.player;
	const box = $("lv-p-effects");
	if (!p.active) {
		box.replaceChildren(el("p", { class: "lv-quiet", text: "Effects work once music is playing." }));
		return;
	}
	box.replaceChildren(
		...EFFECTS.map((name) =>
			el("button", {
				type: "button",
				class: "lv-chip",
				"aria-pressed": String(Boolean(p.filters?.[name])),
				text: EFFECT_NAMES[name],
				onclick: (e) => act(e.currentTarget, () => guildApi(live.open, "filter", { method: "POST", body: { name } })),
			}),
		),
		el("button", { type: "button", class: "lv-chip lv-chip-reset", text: "Reset", onclick: (e) => act(e.currentTarget, () => guildApi(live.open, "filter", { method: "POST", body: { name: "reset" } }), "Effects reset.") }),
	);
}

function renderMembers() {
	const voice = voiceOf(live.open);
	const list = $("lv-p-members");
	$("lv-p-members-h").textContent = voice ? `In ${voice.channel.name} (${people(voice.members).length})` : "In voice";
	if (!voice) {
		list.replaceChildren(el("li", { class: "lv-quiet", text: "The bot isn't in a voice channel here." }));
		return;
	}
	list.replaceChildren(
		...voice.members.map((m) => {
			const states = [
				m.serverMuted ? "Server-muted" : m.muted ? "Muted" : null,
				m.serverDeafened ? "Server-deafened" : m.deafened ? "Deafened" : null,
				m.streaming ? "Live" : null,
				m.video ? "Camera on" : null,
			].filter(Boolean);
			const tags = [m.bot ? "Bot" : null, m.premium ? "Premium" : null, m.blocked ? "Blocked" : null].filter(Boolean);
			const actions = m.bot
				? []
				: [
						el("button", { type: "button", class: "key key-quiet key-small", text: "Profile", onclick: () => tabCtx.openUser(m.id) }),
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: m.serverMuted ? "Unmute" : "Mute",
							disabled: !voice.canMute,
							title: voice.canMute ? undefined : "The bot needs the Mute Members permission",
							onclick: (e) => memberAction(e.currentTarget, m, m.serverMuted ? "unmute" : "mute"),
						}),
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Disconnect",
							disabled: !voice.canDisconnect,
							title: voice.canDisconnect ? undefined : "The bot needs the Move Members permission",
							onclick: (e) => memberAction(e.currentTarget, m, "disconnect"),
						}),
						el("button", { type: "button", class: `key key-quiet key-small${m.blocked ? "" : " lv-block"}`, text: m.blocked ? "Unblock" : "Block", onclick: (e) => memberBlock(e.currentTarget, m) }),
					];
			return el("li", { class: "lv-member" }, [
				face(m),
				el("span", { class: "lv-member-text" }, [
					el("span", { class: "lv-row-title" }, [el("span", { text: m.name }), ...tags.map((tag) => el("span", { class: `lv-tag lv-tag-${tag.toLowerCase()}`, text: tag }))]),
					el("span", { class: "lv-sub", text: states.join(" · ") || "Listening" }),
				]),
				el("span", { class: "lv-member-keys" }, actions),
			]);
		}),
	);
}

async function memberAction(button, member, op) {
	const guild = guildOf(live.open);
	if (op === "disconnect" && !(await live.confirm(`Disconnect ${member.name} from the voice channel in ${guild.name}?`))) return;
	await live.run(button, async () => {
		await api("/api/owner/voice/member", { method: "POST", body: { guildId: live.open, userId: member.id, op } });
		toast(op === "disconnect" ? `Disconnected ${member.name}.` : op === "mute" ? `Server-muted ${member.name}.` : `Unmuted ${member.name}.`);
		await loadLive();
	});
}

async function memberBlock(button, member) {
	if (!member.blocked) {
		if (await blockWithDialog(button, { kind: "user", id: member.id, name: member.name }, live.run)) await loadLive();
		return;
	}
	await live.run(button, async () => {
		await api("/api/owner/blocks/remove", { method: "POST", body: { kind: "user", id: member.id } });
		toast(`Unblocked ${member.name}.`);
		await loadLive();
	});
}

function renderServerActions() {
	const guild = guildOf(live.open);
	$("lv-p-actions").replaceChildren(
		el("button", {
			type: "button",
			class: "key key-quiet",
			text: guild.premium ? "Remove Premium" : "Give Premium for 30 days",
			onclick: (e) =>
				live.run(e.currentTarget, async () => {
					if (guild.premium) {
						if (!(await live.confirm(`Remove Premium from ${guild.name}?`))) return;
						await api("/api/owner/premium/revoke", { method: "POST", body: { kind: "guild", id: guild.id } });
						toast(`Removed Premium from ${guild.name}.`);
					} else {
						await api("/api/owner/premium/grant", { method: "POST", body: { kind: "guild", id: guild.id, days: 30 } });
						toast(`Gave ${guild.name} Premium for 30 days.`);
					}
					live.guildsAt = 0;
					await loadLive();
					renderServerActions();
				}),
		}),
		el("button", {
			type: "button",
			class: "key key-quiet",
			text: "Leave voice",
			disabled: !voiceOf(guild.id),
			onclick: (e) =>
				live.run(e.currentTarget, async () => {
					await api("/api/owner/guilds/stop", { method: "POST", body: { guildId: guild.id } });
					toast(`Left the voice channel in ${guild.name}.`);
					await loadLive();
					refreshPanel();
				}),
		}),
		el("button", { type: "button", class: "key key-quiet", text: "Server profile", onclick: () => showTab("profile") }),
		el("button", { type: "button", class: "key key-quiet", text: "Settings", onclick: () => showTab("settings") }),
	);
}

// ---------------------------------------------------------------- search

/** Song search for one server: results list; clicking a song adds it there. */
async function searchInto(guildId, query, list, onPick) {
	list.replaceChildren(el("li", { class: "lv-quiet", text: "Searching…" }));
	const result = await guildApi(guildId, `search?q=${encodeURIComponent(query)}`);
	if (!result.tracks.length) {
		list.replaceChildren(el("li", { class: "lv-quiet", text: `No songs found for “${query}”.` }));
		return;
	}
	list.replaceChildren(
		...result.tracks.slice(0, 10).map((track) =>
			el("li", { class: "lv-result" }, [
				el("button", { type: "button", class: "lv-result-hit", onclick: (e) => onPick(e.currentTarget, track, false) }, [
					safeImage(track.artworkUrl) ? el("img", { src: track.artworkUrl, alt: "", width: 40, height: 40, loading: "lazy" }) : el("span", { class: "lv-result-art", "aria-hidden": "true" }),
					el("span", { class: "lv-row-text" }, [el("span", { class: "lv-row-title", text: track.title }), el("span", { class: "lv-sub", text: track.author })]),
					el("span", { class: "lv-time", text: track.isStream ? "Live" : clock(track.duration) }),
				]),
				el("button", { type: "button", class: "key key-quiet key-small", text: "Play next", onclick: (e) => onPick(e.currentTarget, track, true) }),
			]),
		),
	);
}

async function channelsFor(guildId) {
	return guildApi(guildId, "channels");
}

/** Adds a song to a server; when the bot isn't in voice there, it joins the chosen channel. */
async function addSong(button, guildId, track, next, voiceChannelId) {
	return live.run(button, async () => {
		const player = await guildApi(guildId, "play", { method: "POST", body: { query: track.uri ?? `${track.title} ${track.author}`, next, voiceChannelId } });
		toast(`${next ? "Playing next" : "Added"}: ${track.title} in ${guildOf(guildId).name}.`);
		if (live.open === guildId && player && typeof player === "object" && "queue" in player) applyPanel(player);
		loadLive().catch(() => undefined);
		return true;
	});
}

async function panelPick(button, track, next) {
	const guildId = live.open;
	let channel;
	if (!voiceOf(guildId)) {
		channel = $("lv-p-channel").value;
		if (!channel) {
			toast("Pick a voice channel for the bot to join first.", true);
			$("lv-p-channel").focus();
			return;
		}
	}
	await addSong(button, guildId, track, next, channel);
}

$("lv-p-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const query = $("lv-p-search").value.trim();
	if (!query || !live.open) return;
	const row = $("lv-p-channel-row");
	if (!voiceOf(live.open)) {
		row.hidden = false;
		if (!live.channels) {
			live.channels = await channelsFor(live.open).catch(() => []);
			$("lv-p-channel").replaceChildren(
				el("option", { value: "", text: "Pick a voice channel" }),
				...live.channels.filter((c) => c.joinable).map((c) => el("option", { value: c.id, text: `${c.name}${c.members ? ` (${c.members} in it)` : ""}` })),
			);
		}
	} else row.hidden = true;
	await searchInto(live.open, query, $("lv-p-results"), panelPick).catch(reportError);
});

// Top search: any server. Searching goes through a server the bot is in; picking a song asks where.
$("lv-search").addEventListener("submit", async (event) => {
	event.preventDefault();
	const query = $("lv-q").value.trim();
	const through = live.voice[0]?.guild.id ?? live.guilds[0]?.id;
	if (!query) return;
	if (!through) {
		toast("The bot isn't in any server yet.", true);
		return;
	}
	const box = $("lv-results");
	box.hidden = false;
	await searchInto(through, query, $("lv-results-list"), (button, track, next) => pickServer(button, track, next)).catch(reportError);
});

$("lv-results-close").addEventListener("click", () => {
	$("lv-results").hidden = true;
});

function pickServer(_button, track, next) {
	live.pickSong = { track, next };
	const dialog = $("lv-pick");
	$("lv-pick-song").textContent = `${track.title} · ${track.author}`;
	const options = [
		...live.voice.map((v) => ({ id: v.guild.id, name: v.guild.name, sub: `${v.channel.name} · ${people(v.members).length} listening`, guild: v.guild, voice: true })),
		...live.guilds.filter((g) => !voiceOf(g.id)).map((g) => ({ id: g.id, name: g.name, sub: "Not in voice: pick a channel", guild: g, voice: false })),
	];
	$("lv-pick-list").replaceChildren(
		...options.slice(0, 60).map((o) =>
			el("li", {}, el("button", { type: "button", class: "lv-pick-hit", onclick: (e) => pickTarget(e.currentTarget, o) }, [logo(o.guild, 32), el("span", { class: "lv-row-text" }, [el("strong", { text: o.name }), el("span", { class: "lv-sub", text: o.sub })])])),
		),
	);
	$("lv-pick-channels").hidden = true;
	if (!dialog.open) dialog.showModal();
}

async function pickTarget(button, option) {
	const { track, next } = live.pickSong;
	if (option.voice) {
		if (await addSong(button, option.id, track, next)) $("lv-pick").close();
		return;
	}
	const channels = await channelsFor(option.id).catch(reportError);
	if (!channels) return;
	const box = $("lv-pick-channels");
	box.hidden = false;
	$("lv-pick-channels-h").textContent = `Which voice channel in ${option.name}?`;
	const joinable = channels.filter((c) => c.joinable);
	$("lv-pick-channel-list").replaceChildren(
		...(joinable.length
			? joinable.map((c) =>
					el("li", {}, el("button", { type: "button", class: "key key-quiet", text: `${c.name}${c.members ? ` (${c.members})` : ""}`, onclick: async (e) => {
						if (await addSong(e.currentTarget, option.id, track, next, c.id)) $("lv-pick").close();
					} })),
				)
			: [el("li", { class: "lv-quiet", text: "The bot can't join any voice channel there." })]),
	);
	box.scrollIntoView({ block: "nearest" });
}

// ---------------------------------------------------------------- drag to reorder the panel's queue

function startDrag(event) {
	const grip = event.target.closest(".lv-grip");
	if (!grip || event.button > 0) return;
	const row = grip.closest(".lv-row");
	const list = $("lv-p-queue");
	const from = Number(row.dataset.index);
	event.preventDefault();
	row.classList.add("is-dragging");
	let to = from;
	const move = (e) => {
		const over = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".lv-row");
		for (const r of list.querySelectorAll(".lv-row")) r.classList.remove("drop-above", "drop-below");
		if (over && list.contains(over)) {
			const box = over.getBoundingClientRect();
			const index = Number(over.dataset.index);
			const below = e.clientY > box.top + box.height / 2;
			over.classList.add(below ? "drop-below" : "drop-above");
			to = below ? index + (index < from ? 1 : 0) : index - (index > from ? 1 : 0);
		}
		const panel = $("lv-panel");
		const edge = panel.getBoundingClientRect();
		if (e.clientY < edge.top + 60) panel.scrollBy(0, -12);
		else if (e.clientY > edge.bottom - 60) panel.scrollBy(0, 12);
	};
	const up = () => {
		window.removeEventListener("pointermove", move);
		window.removeEventListener("pointerup", up);
		window.removeEventListener("pointercancel", up);
		row.classList.remove("is-dragging");
		for (const r of list.querySelectorAll(".lv-row")) r.classList.remove("drop-above", "drop-below");
		const last = (live.player?.queue.length ?? 1) - 1;
		to = Math.max(0, Math.min(last, to));
		if (to !== from) control(null, "move", from, to);
	};
	window.addEventListener("pointermove", move);
	window.addEventListener("pointerup", up);
	window.addEventListener("pointercancel", up);
}

// ---------------------------------------------------------------- bulk select

function toggleSelected(guildId, on, rerender = false) {
	if (on) live.selected.add(guildId);
	else live.selected.delete(guildId);
	$("lv-bulk-count").textContent = `${live.selected.size} selected`;
	for (const button of document.querySelectorAll("[data-lv-bulk]")) button.disabled = live.selected.size === 0;
	if (rerender) renderLive();
}

function setSelecting(on) {
	live.selecting = on;
	if (!on) live.selected.clear();
	$("lv-select").setAttribute("aria-pressed", String(on));
	$("lv-select").textContent = on ? "Done" : "Select";
	$("lv-bulk").hidden = !on;
	toggleSelected("", false, true);
}

async function bulk(button, op) {
	const ids = [...live.selected];
	if (op === "announce") {
		$("lv-announce").showModal();
		return;
	}
	const label = { pause: "Pause", resume: "Resume", stop: "Stop the music and leave voice in" }[op];
	if (op === "stop" && !(await live.confirm(`${label} ${ids.length} server${ids.length === 1 ? "" : "s"}? Their queues are cleared.`))) return;
	await live.run(button, async () => {
		const result = await api("/api/owner/voice/bulk", { method: "POST", body: { guildIds: ids, op } });
		toast(`Done in ${result.done} of ${result.of} server${result.of === 1 ? "" : "s"}.`);
		await loadLive();
	});
}

// ---------------------------------------------------------------- live connection

function sendSocket(message) {
	if (live.socket?.readyState === WebSocket.OPEN) live.socket.send(JSON.stringify(message));
}

function connectSocket() {
	if (VIA_PROXY || live.socket) return;
	let socket;
	try {
		socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
	} catch {
		return;
	}
	live.socket = socket;
	socket.addEventListener("open", () => {
		live.socketReady = true;
		live.retry = 0;
		sendSocket({ type: "watchAll" });
		if (live.open) sendSocket({ type: "subscribe", guildId: live.open });
	});
	socket.addEventListener("message", (event) => {
		let message;
		try {
			message = JSON.parse(event.data);
		} catch {
			return;
		}
		if (message.type === "voice" && Array.isArray(message.data)) {
			live.voice = message.data;
			live.fetchedAt = Date.now();
			live.pushedAt = Date.now();
			if (document.getElementById("view-live") && !$("view-live").hidden) renderLive();
			if (live.open) renderMembers();
		} else if (message.type === "player" && message.data?.guild?.id === live.open) {
			applyPanel(message.data);
		}
	});
	socket.addEventListener("close", () => {
		live.socket = null;
		live.socketReady = false;
		// Reconnect with a growing wait (2 s up to 30 s).
		live.retry = Math.min(live.retry + 1, 5);
		setTimeout(connectSocket, Math.min(30_000, 2000 * 2 ** (live.retry - 1)));
	});
}

// ---------------------------------------------------------------- wiring

export function initLive({ run, confirm }) {
	live.run = run;
	live.confirm = confirm;
	// Other pages open a server's panel (on its Profile tab) with this event.
	window.addEventListener("owner:guild", (event) => {
		live.pendingOpen = event.detail;
		if (location.hash === "#/live") loadLive().catch(() => {});
		else location.hash = "#/live";
	});
	for (const chip of document.querySelectorAll("[data-lv-filter]")) {
		chip.addEventListener("click", () => {
			live.filter = chip.dataset.lvFilter;
			for (const other of document.querySelectorAll("[data-lv-filter]")) other.setAttribute("aria-pressed", String(other === chip));
			live.restShown = REST_PAGE;
			renderLive();
		});
	}
	$("lv-filter").addEventListener("input", () => {
		live.text = $("lv-filter").value.trim().toLowerCase();
		live.restShown = REST_PAGE;
		renderLive();
	});
	$("lv-more").addEventListener("click", () => {
		live.restShown += REST_PAGE;
		renderLive();
	});
	$("lv-p-close").addEventListener("click", closePanel);
	$("lv-panel").addEventListener("close", () => {
		live.open = null;
		clearInterval(live.panelTimer);
	});
	$("lv-p-clear").addEventListener("click", async (e) => {
		if (await live.confirm("Clear the whole queue? It can be undone from the server's dashboard for 10 minutes.")) control(e.currentTarget, "clear");
	});
	$("lv-p-dedupe").addEventListener("click", (e) => act(e.currentTarget, () => guildApi(live.open, "control", { method: "POST", body: { op: "dedupe" } }), "Removed duplicate songs."));
	$("lv-pick-close").addEventListener("click", () => $("lv-pick").close());
	$("lv-p-queue").addEventListener("pointerdown", startDrag);
	$("lv-p-move").addEventListener("submit", async (event) => {
		event.preventDefault();
		const channelId = $("lv-p-move-to").value;
		if (!channelId) return;
		await live.run(event.submitter, async () => {
			const player = await api("/api/owner/voice/move", { method: "POST", body: { guildId: live.open, channelId } });
			applyPanel(player);
			toast(`Moved the bot to ${$("lv-p-move-to").selectedOptions[0].textContent}.`);
			await loadLive();
			loadMoveTargets();
		});
	});
	const tabs = [...document.querySelectorAll("[data-lv-tab]")];
	for (const tab of tabs) {
		tab.addEventListener("click", () => showTab(tab.dataset.lvTab));
		tab.addEventListener("keydown", (event) => {
			if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
			const next = tabs[(tabs.indexOf(tab) + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
			next.focus();
			showTab(next.dataset.lvTab);
		});
	}
	$("lv-select").addEventListener("click", () => setSelecting(!live.selecting));
	$("lv-bulk-all").addEventListener("click", () => {
		for (const v of live.voice) live.selected.add(v.guild.id);
		toggleSelected("", false, true);
	});
	for (const button of document.querySelectorAll("[data-lv-bulk]")) button.addEventListener("click", (e) => bulk(e.currentTarget, button.dataset.lvBulk));
	$("lv-announce-cancel").addEventListener("click", () => $("lv-announce").close());
	$("lv-announce-form").addEventListener("submit", async (event) => {
		event.preventDefault();
		const ids = [...live.selected];
		await live.run(event.submitter, async () => {
			const result = await api("/api/owner/announce", { method: "POST", body: { title: $("lv-announce-title").value.trim(), message: $("lv-announce-message").value.trim(), guildIds: ids } });
			toast(`Sent to ${result.sent} server${result.sent === 1 ? "" : "s"}${result.skipped ? `; ${result.skipped} skipped` : ""}.`);
			$("lv-announce-message").value = "";
			$("lv-announce").close();
		});
	});
	setInterval(() => {
		if (!document.hidden && live.voice.length) tickCards();
	}, 1000);
	setInterval(() => sendSocket({ type: "ping" }), 25_000);
}
