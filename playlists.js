// Destiny Music: playlists, YouTube Music style. The ⋮ menu next to every song, the "Save to playlist"
// dialog (your playlists and the server's), the Playlists grid in Library, and playlist pages with
// Play, Shuffle, Listen here, Rename, Lock and Delete.
import { $, api, ApiError, copyText, el, formatDuration, formatTime, ICONS, icon, reportError, safeImage, toast } from "/common.js";
import { barUpdate } from "/playerbar.js";
import * as webPlayer from "/webplayer.js";

const MORE_PATH = "M12 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4z";
const SAVE_PATH = "M14 10H3v2h11zm0-4H3v2h11zM3 16h7v-2H3zm13-6v4h-4v2h4v4h2v-4h4v-2h-4v-4z";
const LINK_PATH = "M10.6 13.4a1 1 0 0 1 0-1.4l3-3a1 1 0 1 1 1.4 1.4l-3 3a1 1 0 0 1-1.4 0zM8 17a3 3 0 0 1-2.1-5.1l2.3-2.3 1.4 1.4-2.3 2.3a1 1 0 0 0 1.4 1.4l2.3-2.3 1.4 1.4-2.3 2.3A3 3 0 0 1 8 17zm7.8-3.3-1.4-1.4 2.3-2.3a1 1 0 0 0-1.4-1.4l-2.3 2.3-1.4-1.4 2.3-2.3a3 3 0 0 1 4.2 4.2z";
const OPEN_PATH = "M14 3h7v7h-2V6.4l-9.3 9.3-1.4-1.4L17.6 5H14zM5 5h6v2H5v12h12v-6h2v8H3V5z";

const p = {
	deps: null,
	menuFor: null,
	providers: [],
	page: null,
	saveSong: null,
};

/**
 * deps: { session(), guilds(), contextGuild(), roleOf(guildId), applyPlayer(player) }
 */
export function initPlaylists(deps) {
	p.deps = deps;
}

/** Other features (radio, artist pages) add their own items to the ⋮ menu. fn(song, track) => [{ label, icon, run }] */
export function addMenuProvider(fn) {
	p.providers.push(fn);
}

const signedIn = () => Boolean(p.deps.session()?.user);
const guildName = (id) => (p.deps.guilds() ?? []).find((guild) => guild.id === id)?.name ?? "this server";
const isSongLink = (uri) => {
	try {
		const url = new URL(uri);
		return url.protocol === "https:" && /(^|\.)(youtube\.com|youtu\.be|soundcloud\.com|spotify\.com|deezer\.com|apple\.com)$/.test(url.hostname);
	} catch {
		return false;
	}
};
const songOf = (track) => ({
	uri: track.uri,
	title: track.title,
	author: track.author ?? (track.artists ?? []).map((artist) => artist.name).join(", "),
	duration: track.duration ?? track.durationMs ?? 0,
	artworkUrl: track.artworkUrl ?? track.artwork ?? null,
});
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Personal playlists live with the person but are reached through one of their servers. */
function mineApi(resource, options) {
	const guildId = p.deps.contextGuild();
	if (!guildId) return Promise.reject(new ApiError(409, "Add the bot to a server first."));
	return api(`/api/guilds/${guildId}/${resource}`, options);
}

// ---------------------------------------------------------------- the ⋮ menu

const menu = $("song-menu");
let menuAnchor = null;

/** A ⋮ button for any song row. extra: [{ label, icon, run }] shown first (Play next, Add to queue…). */
export function songMenuButton(track, extra = []) {
	return el(
		"button",
		{
			type: "button",
			class: "icon-btn song-more",
			"aria-label": `More options for ${track.title}`,
			"aria-haspopup": "menu",
			title: "More",
			onclick: (event) => {
				event.stopPropagation();
				openMenu(event.currentTarget, track, extra);
			},
		},
		icon(MORE_PATH),
	);
}

/** item: { label, run, icon?, note?, checked? } — "checked" makes it one choice of a radio group. */
function menuItem(item) {
	const radio = typeof item.checked === "boolean";
	return el(
		"button",
		{
			type: "button",
			role: radio ? "menuitemradio" : "menuitem",
			"aria-checked": radio ? String(item.checked) : null,
			class: `menu-item${item.checked ? " is-checked" : ""}`,
			onclick: () => {
				closeMenu();
				item.run();
			},
		},
		[
			item.icon ? icon(item.icon) : null,
			el("span", { class: "menu-text" }, [el("span", { text: item.label }), item.note ? el("span", { class: "menu-note", text: item.note }) : null]),
		],
	);
}

/** Opens the same popup menu with any list of choices (the autoplay picker uses it). */
export function openListMenu(anchor, title, items) {
	showMenu(anchor, title, items);
}

/** Opens the ⋮ menu for a song from any button (Now playing, the player bar). */
export function openSongMenu(anchor, track, extra = []) {
	openMenu(anchor, track, extra);
}

function openMenu(anchor, track, extra) {
	if (menuAnchor === anchor) {
		closeMenu();
		return;
	}
	const song = songOf(track);
	const items = [...extra];
	const linked = typeof song.uri === "string" && /^https:\/\//.test(song.uri);
	for (const provider of p.providers) items.push(...provider(song, track));
	if (linked && isSongLink(song.uri) && signedIn()) items.push({ label: "Save to playlist", icon: SAVE_PATH, run: () => openSave(song) });
	if (linked) {
		items.push({ label: "Copy song link", icon: LINK_PATH, run: () => copyText(song.uri).then(() => toast("Link copied.")) });
		items.push({ label: "Open the song's page", icon: OPEN_PATH, run: () => window.open(song.uri, "_blank", "noopener,noreferrer") });
	}
	showMenu(anchor, song.title, items);
}

function showMenu(anchor, title, items) {
	if (menuAnchor === anchor) {
		closeMenu();
		return;
	}
	if (!items.length) return;
	closeMenu();
	menu.replaceChildren(el("p", { class: "song-menu-title", text: title }), ...items.map(menuItem));
	menu.hidden = false;
	menuAnchor = anchor;
	anchor.setAttribute("aria-expanded", "true");
	const rect = anchor.getBoundingClientRect();
	const width = menu.offsetWidth;
	const height = menu.offsetHeight;
	const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
	const below = rect.bottom + 4 + height < window.innerHeight - 8;
	menu.style.setProperty("--menu-x", `${left + window.scrollX}px`);
	menu.style.setProperty("--menu-y", `${(below ? rect.bottom + 4 : Math.max(8, rect.top - height - 4)) + window.scrollY}px`);
	(menu.querySelector('[aria-checked="true"]') ?? menu.querySelector('[role^="menuitem"]'))?.focus();
}

function closeMenu() {
	if (menu.hidden) return;
	menu.hidden = true;
	menuAnchor?.setAttribute("aria-expanded", "false");
	menuAnchor = null;
}

document.addEventListener("click", (event) => {
	if (!menu.hidden && !menu.contains(event.target)) closeMenu();
});
document.addEventListener("keydown", (event) => {
	if (menu.hidden) return;
	if (event.key === "Escape") {
		const anchor = menuAnchor;
		closeMenu();
		anchor?.focus();
		return;
	}
	if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
	event.preventDefault();
	const items = [...menu.querySelectorAll('[role^="menuitem"]')];
	const index = items.indexOf(document.activeElement);
	const next = event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
	items[next]?.focus();
});
window.addEventListener("resize", closeMenu);
window.addEventListener("hashchange", closeMenu);

// ---------------------------------------------------------------- Save to playlist

const saveDialog = $("save-dialog");

/** Toasts sit under the dialog's backdrop, so the dialog says what happened itself. */
function saveStatus(message, isError = false) {
	const line = $("save-status");
	line.textContent = message;
	line.classList.toggle("form-error", isError);
}

export async function openSave(song) {
	if (!signedIn()) {
		toast("Sign in with Discord to save songs to playlists.", true);
		return;
	}
	// One song, or several (picked in the queue).
	p.saveSong = song;
	saveStatus("");
	$("save-song").textContent = Array.isArray(song)
		? `${song.length} song${song.length === 1 ? "" : "s"} from the queue`
		: [song.title, song.author].filter(Boolean).join(", ");
	$("save-list").replaceChildren(el("li", { class: "muted small", text: "Loading your playlists…" }));
	const serverId = p.deps.contextGuild();
	$("save-server-heading").hidden = true;
	$("save-server-list").hidden = true;
	if (!saveDialog.open) saveDialog.showModal();
	try {
		renderSaveList(await mineApi("playlists"));
	} catch (error) {
		$("save-list").replaceChildren(el("li", { class: "form-error", text: error.message }));
	}
	if (serverId) {
		try {
			renderServerSaveList(serverId, await api(`/api/guilds/${serverId}/serverplaylists`));
		} catch {
			// Server playlists are optional here.
		}
	}
}

function saveRow(cover, name, meta, onclick, disabled = false) {
	const art = safeImage(cover);
	return el("li", {}, [
		el("button", { type: "button", class: "save-row", disabled: disabled || null, onclick }, [
			art ? el("img", { class: "save-art", src: art, alt: "", loading: "lazy" }) : el("span", { class: "save-art" }, icon(SAVE_PATH)),
			el("span", { class: "save-text" }, [el("span", { class: "row-title", text: name }), el("span", { class: "row-sub", text: meta })]),
		]),
	]);
}

function renderSaveList(view) {
	const list = $("save-list");
	if (!view.playlists.length) {
		list.replaceChildren(el("li", { class: "muted small", text: "No playlists yet. Name one below." }));
		return;
	}
	list.replaceChildren(
		...view.playlists.map((playlist) =>
			saveRow(playlist.cover, playlist.name, plural(playlist.songs, "song"), () => saveTo(playlist.name, false)),
		),
	);
}

function renderServerSaveList(guildId, view) {
	const manager = p.deps.roleOf(guildId) === "manager";
	const usable = view.playlists.filter((playlist) => manager || !playlist.locked);
	if (!usable.length) return;
	$("save-server-heading").textContent = `Server playlists in ${guildName(guildId)}`;
	$("save-server-heading").hidden = false;
	const list = $("save-server-list");
	list.hidden = false;
	list.replaceChildren(
		...usable.map((playlist) =>
			saveRow(playlist.cover, playlist.name, `${plural(playlist.songs, "song")}${playlist.locked ? ", locked" : ""}`, () =>
				saveToServer(guildId, playlist),
			),
		),
	);
}

function savedText(saved, skipped, name) {
	if (saved + skipped === 1) return `Saved to ${name}.`;
	const text = `Saved ${saved} song${saved === 1 ? "" : "s"} to ${name}.`;
	return skipped ? `${text} ${skipped} ${skipped === 1 ? "was" : "were"} already in it.` : text;
}

async function saveTo(name, create) {
	const songs = Array.isArray(p.saveSong) ? p.saveSong : p.saveSong ? [p.saveSong] : [];
	if (!songs.length) return;
	try {
		let view = null;
		let skipped = 0;
		for (const [index, song] of songs.entries()) {
			try {
				view = await mineApi("playlist", { method: "POST", body: { op: "add", name, song, create: create && index === 0 } });
			} catch (error) {
				// Several songs: one already in the playlist doesn't stop the rest.
				if (songs.length === 1 || error.status !== 409 || index === 0) throw error;
				skipped++;
			}
		}
		if (view) renderSaveList(view);
		saveStatus(savedText(songs.length - skipped, skipped, name));
		if (p.page?.kind === "mine" && p.page.name === name) reloadPage();
		if (!$("me-view").hidden) renderLibraryPlaylists();
	} catch (error) {
		saveStatus(error.message, true);
	}
}

async function saveToServer(guildId, playlist) {
	const songs = Array.isArray(p.saveSong) ? p.saveSong : p.saveSong ? [p.saveSong] : [];
	if (!songs.length) return;
	try {
		let skipped = 0;
		for (const song of songs) {
			try {
				await api(`/api/guilds/${guildId}/serverplaylist`, { method: "POST", body: { op: "add", id: playlist.id, song } });
			} catch (error) {
				if (songs.length === 1 || error.status !== 409) throw error;
				skipped++;
			}
		}
		saveStatus(savedText(songs.length - skipped, skipped, playlist.name));
		renderServerSaveList(guildId, await api(`/api/guilds/${guildId}/serverplaylists`));
		if (p.page?.kind === "server" && p.page.id === playlist.id) reloadPage();
	} catch (error) {
		saveStatus(error.message, true);
	}
}

$("save-new").addEventListener("submit", async (event) => {
	event.preventDefault();
	const name = $("save-new-name").value.trim();
	if (!name) return;
	await saveTo(name, true);
	$("save-new-name").value = "";
});
$("save-close").addEventListener("click", () => saveDialog.close());

// ---------------------------------------------------------------- Library: your playlists

function coverTile(cover, name) {
	const art = safeImage(cover);
	return art
		? el("img", { class: "card-art", src: art, alt: "", loading: "lazy" })
		: el("span", { class: "card-art card-art-empty", "aria-hidden": "true", text: name.slice(0, 1).toUpperCase() });
}

export async function renderLibraryPlaylists() {
	const grid = $("lib-playlists");
	if (!signedIn()) {
		grid.replaceChildren(el("li", { class: "empty", text: "Sign in with Discord to make playlists." }));
		$("lib-new-playlist").hidden = true;
		return;
	}
	$("lib-new-playlist").hidden = false;
	try {
		const view = await mineApi("playlists");
		grid.replaceChildren(
			...view.playlists.map((playlist) =>
				el("li", {}, [
					el("a", { class: "card", href: `#/playlist/${encodeURIComponent(playlist.name)}` }, [
						coverTile(playlist.cover, playlist.name),
						el("span", { class: "card-title", text: playlist.name }),
						el("span", { class: "card-sub", text: plural(playlist.songs, "song") }),
					]),
				]),
			),
		);
		if (!view.playlists.length) grid.replaceChildren(el("li", { class: "empty", text: "No playlists yet. Make one, or use ⋮ next to any song." }));
	} catch (error) {
		grid.replaceChildren(el("li", { class: "form-error", text: error.message }));
	}
}

$("lib-new-playlist").addEventListener("click", async () => {
	const name = prompt("Name for the new playlist")?.trim();
	if (!name) return;
	try {
		await mineApi("playlist", { method: "POST", body: { op: "create", name } });
		toast(`Made ${name}.`);
		location.hash = `#/playlist/${encodeURIComponent(name)}`;
	} catch (error) {
		reportError(error);
	}
});

// ---------------------------------------------------------------- Now playing → Playlists tab: the server's playlists

export async function loadServerPlaylists(guildId) {
	const list = $("sp-list");
	try {
		const view = await api(`/api/guilds/${guildId}/serverplaylists`);
		$("sp-meta").textContent = `${view.playlists.length} of ${view.limit}`;
		list.replaceChildren(
			...(view.playlists.length
				? view.playlists.map((playlist) =>
						el("li", {}, [
							el("a", { class: "playlist-name", href: `#/guild/${guildId}/list/${playlist.id}`, text: playlist.name }),
							el("span", { class: "muted small", text: `${plural(playlist.songs, "song")}${playlist.locked ? ", locked" : ""}` }),
						]),
					)
				: [el("li", { class: "empty", text: "No server playlists yet. Anyone here can add songs to them." })]),
		);
	} catch (error) {
		list.replaceChildren(el("li", { class: "form-error", text: error.message }));
	}
}

$("sp-create").addEventListener("submit", async (event) => {
	event.preventDefault();
	const guildId = p.deps.currentGuild();
	const name = $("sp-name").value.trim();
	if (!guildId || !name) return;
	try {
		const view = await api(`/api/guilds/${guildId}/serverplaylist`, { method: "POST", body: { op: "create", name } });
		$("sp-name").value = "";
		toast(`Made ${view.name}.`);
		loadServerPlaylists(guildId);
	} catch (error) {
		reportError(error);
	}
});

// ---------------------------------------------------------------- playlist pages

/** kind "mine": { name }. kind "server": { guildId, id }. kind "catalog" (a YouTube Music album or playlist): { id }. */
export async function openPlaylistPage(kind, params) {
	p.page = { kind, ...params, songs: [], view: null };
	$("pl-title").textContent = kind === "mine" ? params.name : "Loading…";
	$("pl-kind").textContent = kind === "mine" ? "Your playlist" : kind === "server" ? `Server playlist in ${guildName(params.guildId)}` : "";
	$("pl-meta").textContent = "";
	$("pl-songs").replaceChildren();
	$("pl-cover").replaceChildren();
	await reloadPage();
}

async function reloadPage() {
	const page = p.page;
	if (!page) return;
	try {
		if (page.kind === "mine") {
			const view = await mineApi(`playlistsongs?name=${encodeURIComponent(page.name)}`);
			if (p.page !== page) return;
			page.view = view;
			page.songs = view.songs;
		} else if (page.kind === "server") {
			const view = await api(`/api/guilds/${page.guildId}/serverplaylist?id=${page.id}`);
			if (p.page !== page) return;
			page.view = view;
			page.songs = view.tracks;
		} else {
			const view = await api(`/api/music/collection?id=${encodeURIComponent(page.id)}`);
			if (p.page !== page) return;
			page.songs = view.tracks.map((track) => ({ ...songOf(track), artists: track.artists, album: track.album, videoId: track.videoId }));
			page.view = { ...view, name: view.title, duration: page.songs.reduce((total, song) => total + song.duration, 0) };
		}
		renderPage();
		await renderTarget();
	} catch (error) {
		if (p.page !== page) return;
		$("pl-title").textContent = "This playlist isn't available";
		$("pl-meta").textContent = error.message;
		for (const id of ["pl-play", "pl-shuffle", "pl-listen", "pl-rename", "pl-lock", "pl-delete", "pl-save"]) $(id).hidden = true;
		$("pl-target").hidden = true;
	}
}

function renderCover(songs, artwork = null) {
	const own = safeImage(artwork);
	const arts = own ? [own] : [...new Set(songs.map((song) => safeImage(song.artworkUrl)).filter(Boolean))].slice(0, 4);
	const box = $("pl-cover");
	box.classList.toggle("is-mosaic", arts.length >= 4);
	if (!arts.length) {
		box.replaceChildren(el("span", { class: "pl-cover-empty", "aria-hidden": "true" }, icon(SAVE_PATH)));
		return;
	}
	box.replaceChildren(...(arts.length >= 4 ? arts : arts.slice(0, 1)).map((src) => el("img", { src, alt: "" })));
}

function renderPage() {
	const page = p.page;
	const view = page.view;
	const songs = page.songs;
	const me = p.deps.session()?.user?.id ?? null;
	const server = page.kind === "server";
	const catalog = page.kind === "catalog";
	const manager = server ? p.deps.roleOf(page.guildId) === "manager" : !catalog;
	$("pl-title").textContent = view.name;
	if (server) $("pl-kind").textContent = `Server playlist in ${guildName(page.guildId)}${view.locked ? ", locked" : ""}`;
	if (catalog) {
		const parts = [view.subtitle];
		for (const [index, artist] of (view.artists ?? []).entries()) {
			parts.push(index ? ", " : " • ");
			parts.push(artist.id ? el("a", { href: `#/artist/${artist.id}`, text: artist.name }) : artist.name);
		}
		$("pl-kind").replaceChildren(...parts);
	}
	$("pl-meta").textContent = catalog && view.meta ? view.meta : songs.length ? `${plural(songs.length, "song")}, ${formatDuration(view.duration)}` : "No songs yet";
	renderCover(songs, catalog ? view.artwork : null);
	$("pl-save").hidden = !(catalog && view.playlistId && signedIn());

	$("pl-play").hidden = false;
	$("pl-shuffle").hidden = false;
	$("pl-listen").hidden = false;
	$("pl-play").disabled = !songs.length;
	$("pl-shuffle").disabled = !songs.length;
	$("pl-listen").disabled = !songs.length;
	$("pl-rename").hidden = !manager;
	$("pl-delete").hidden = !manager;
	$("pl-lock").hidden = !(server && manager);
	$("pl-lock").textContent = view.locked ? "Unlock" : "Lock";

	$("pl-songs").replaceChildren(
		...(songs.length
			? songs.map((song, index) => {
					const art = safeImage(song.artworkUrl);
					const removable = catalog ? false : server ? manager || (me && song.addedBy === me && !view.locked) : true;
					return el("li", { class: "track-row" }, [
						el("span", { class: "track-num", text: String(index + 1) }),
						art ? el("img", { class: "row-art", src: art, alt: "", loading: "lazy" }) : el("span", { class: "row-art" }),
						el("div", { class: "row-text" }, [
							el("span", { class: "row-title", text: song.title }),
							el("span", {
								class: "row-sub",
								text: [song.author, server && song.addedByName ? `added by ${song.addedByName}` : null].filter(Boolean).join(", "),
							}),
						]),
						el("span", { class: "track-time", text: song.isStream ? "Live" : song.duration ? formatTime(song.duration) : "" }),
						el("div", { class: "row-actions" }, [
							songMenuButton(song),
							removable
								? el(
										"button",
										{ type: "button", class: "icon-btn", "aria-label": `Remove ${song.title}`, title: "Remove from playlist", onclick: () => removeSong(index, song) },
										icon(ICONS.remove),
									)
								: null,
						]),
					]);
				})
			: [el("li", { class: "empty", text: "No songs yet. Use ⋮ next to any song and pick Save to playlist." })]),
	);
}

/** The server to play in: a server playlist's own server, or (for yours) any server you're in. */
async function renderTarget() {
	const page = p.page;
	const target = $("pl-target");
	const guildSelect = $("pl-guild");
	const voice = $("pl-voice");
	let guildId;
	if (page.kind === "server") {
		guildSelect.hidden = true;
		guildSelect.previousElementSibling.hidden = true;
		guildId = page.guildId;
	} else {
		const guilds = p.deps.guilds() ?? [];
		guildSelect.hidden = guilds.length < 2;
		guildSelect.previousElementSibling.hidden = guilds.length < 2;
		const preferred = guilds.find((guild) => guild.id === (page.target ?? p.deps.contextGuild())) ?? guilds[0];
		guildSelect.replaceChildren(...guilds.map((guild) => el("option", { value: guild.id, text: guild.name, selected: guild.id === preferred?.id || null })));
		guildId = preferred?.id ?? null;
	}
	page.target = guildId;
	$("pl-play").hidden = !guildId;
	$("pl-shuffle").hidden = !guildId;
	target.hidden = !guildId;
	voice.hidden = true;
	if (!guildId) return;
	try {
		const player = await api(`/api/guilds/${guildId}/player`);
		// Members start the music in their own voice channel; only managers pick one here.
		if (p.page !== page || player.active || p.deps.roleOf(guildId) !== "manager") return;
		const channels = (await api(`/api/guilds/${guildId}/channels`)).filter((channel) => channel.joinable);
		voice.replaceChildren(
			...channels.map((channel) =>
				el("option", { value: channel.id, text: channel.members ? `${channel.name} (${channel.members} listening)` : channel.name }),
			),
		);
		voice.hidden = channels.length === 0;
	} catch {
		voice.hidden = true;
	}
}

$("pl-guild").addEventListener("change", () => {
	if (!p.page) return;
	p.page.target = $("pl-guild").value;
	renderTarget();
});

async function play(shuffle) {
	const page = p.page;
	if (!page?.target) return;
	const body = { shuffle };
	if (!$("pl-voice").hidden && $("pl-voice").value) body.voiceChannelId = $("pl-voice").value;
	try {
		const player =
			page.kind === "mine"
				? await api(`/api/guilds/${page.target}/playlist`, { method: "POST", body: { ...body, op: "load", name: page.name } })
				: page.kind === "server"
					? await api(`/api/guilds/${page.guildId}/serverplaylist`, { method: "POST", body: { ...body, op: "play", id: page.id } })
					: await api(`/api/guilds/${page.target}/playsongs`, {
							method: "POST",
							body: { ...body, mode: "add", songs: page.songs.map(({ uri, title, author, duration, artworkUrl }) => ({ uri, title, author, duration, artworkUrl })) },
						});
		barUpdate(player);
		p.deps.applyPlayer(player);
		const where = guildName(page.kind === "server" ? page.guildId : page.target);
		toast(p.deps.roleOf(page.kind === "server" ? page.guildId : page.target) === "manager"
			? `${shuffle ? "Shuffling" : "Playing"} ${page.view.name} in ${where}.`
			: `${page.view.name} added to the queue in ${where}.`);
		renderTarget();
	} catch (error) {
		reportError(error);
	}
}

$("pl-play").addEventListener("click", () => play(false));
$("pl-shuffle").addEventListener("click", () => play(true));
$("pl-listen").addEventListener("click", () => {
	const songs = p.page?.songs ?? [];
	if (songs.length) webPlayer.openSolo(songs.map(songOf), 0);
});

$("pl-save").addEventListener("click", async () => {
	const page = p.page;
	if (page?.kind !== "catalog" || !page.view?.playlistId) return;
	const name = page.view.name.slice(0, 50);
	try {
		const result = await mineApi("playlist", {
			method: "POST",
			body: { op: "import", name, url: `https://www.youtube.com/playlist?list=${page.view.playlistId}` },
		});
		const saved = result.imported;
		toast(saved ? `Saved ${saved.songs} songs as ${name}.` : `Saved ${name} to your playlists.`);
	} catch (error) {
		reportError(error);
	}
});

$("pl-rename").addEventListener("click", async () => {
	const page = p.page;
	if (!page?.view) return;
	const name = prompt("New name for this playlist", page.view.name)?.trim();
	if (!name || name === page.view.name) return;
	try {
		if (page.kind === "mine") {
			await mineApi("playlist", { method: "POST", body: { op: "rename", name: page.name, newName: name } });
			toast(`Renamed to ${name}.`);
			location.hash = `#/playlist/${encodeURIComponent(name)}`;
		} else {
			await api(`/api/guilds/${page.guildId}/serverplaylist`, { method: "POST", body: { op: "rename", id: page.id, name } });
			toast(`Renamed to ${name}.`);
			reloadPage();
		}
	} catch (error) {
		reportError(error);
	}
});

$("pl-lock").addEventListener("click", async () => {
	const page = p.page;
	if (page?.kind !== "server" || !page.view) return;
	const op = page.view.locked ? "unlock" : "lock";
	try {
		await api(`/api/guilds/${page.guildId}/serverplaylist`, { method: "POST", body: { op, id: page.id } });
		toast(op === "lock" ? "Locked: only managers can change it now." : "Unlocked: everyone here can add songs.");
		reloadPage();
	} catch (error) {
		reportError(error);
	}
});

$("pl-delete").addEventListener("click", async () => {
	const page = p.page;
	if (!page?.view) return;
	if (!confirm(`Delete the playlist "${page.view.name}"? This can't be undone.`)) return;
	try {
		if (page.kind === "mine") {
			await mineApi("playlist", { method: "POST", body: { op: "delete", name: page.name } });
			location.hash = "#/me";
		} else {
			await api(`/api/guilds/${page.guildId}/serverplaylist`, { method: "POST", body: { op: "delete", id: page.id } });
			location.hash = `#/guild/${page.guildId}`;
		}
		toast(`Deleted ${page.view.name}.`);
	} catch (error) {
		reportError(error);
	}
});

async function removeSong(index, song) {
	const page = p.page;
	if (!page) return;
	try {
		if (page.kind === "mine") {
			await mineApi("playlist", { method: "POST", body: { op: "remove", name: page.name, index } });
		} else {
			await api(`/api/guilds/${page.guildId}/serverplaylist`, { method: "POST", body: { op: "remove", id: page.id, index } });
		}
		toast(`Removed ${song.title}.`);
		reloadPage();
	} catch (error) {
		reportError(error);
	}
}

export function leavePlaylistPage() {
	p.page = null;
}
