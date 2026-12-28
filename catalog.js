// Destiny Music: the YouTube Music-style catalog. Search with Songs, Videos, Albums, Artists and Playlists
// tabs, artist pages with Shuffle, Radio and Follow, radio from any song, the Related tab in Now playing,
// and the artists you follow in Library. "Play in Discord" sends songs to the server picked in "Play in";
// "Play in browser" (Premium) plays them in this browser.
import { $, api, el, formatTime, ICONS, icon, reportError, safeImage, toast } from "/common.js";
import { barGuild, barUpdate } from "/playerbar.js";
import { addMenuProvider, songMenuButton } from "/playlists.js";
import { canPlayInBrowser, openSolo, playInBrowser } from "/webplayer.js";

const RADIO_PATH =
	"M3.2 6.3 17.6 1l.7 1.9L8.6 6.5H20a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7.2a1 1 0 0 1 .2-.9zM8 18a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm6-7v2h5v-2zm0 4v2h5v-2z";
const NEXT_PATH = "M4 6h11v2H4zm0 5h11v2H4zm0 5h7v2H4zm13-2v-4l5 5-5 5v-4z";
const ARTIST_PATH = "M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4 0-8 2-8 5v2h16v-2c0-3-4-5-8-5z";
/** A speaker: plays in the Discord voice channel. */
export const DISCORD_PATH = "M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z";
/** Headphones: plays in this browser. */
export const BROWSER_PATH = "M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h3v-8H5v-1a7 7 0 0 1 14 0v1h-3v8h3a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9z";
const ALBUM_PATH = "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 14a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm0-5a1 1 0 1 0 0 2 1 1 0 0 0 0-2z";
const TARGET_KEY = "destiny-play-in";
const TYPES = ["songs", "videos", "albums", "artists", "playlists"];

const c = {
	deps: null,
	type: "songs",
	query: "",
	seq: 0,
	artist: null,
	pickedGuild: localStorage.getItem(TARGET_KEY),
	relatedFor: null,
	browserOk: null,
};

/**
 * deps: { session(), guilds(), roleOf(guildId), currentGuild(), applyPlayer(player) }
 */
export function initCatalog(deps) {
	c.deps = deps;
	addMenuProvider(menuItems);
	canPlayInBrowser().then((ok) => {
		c.browserOk = ok;
		document.body.classList.toggle("browser-locked", !ok);
	});
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const artistLine = (song) => (song.artists?.length ? song.artists.map((a) => a.name).join(", ") : (song.author ?? ""));
const guildName = (id) => (c.deps.guilds() ?? []).find((guild) => guild.id === id)?.name ?? "this server";

export function videoIdOf(uri) {
	try {
		const url = new URL(uri);
		const host = url.hostname.replace(/^(www|m|music)\./, "");
		const id = host === "youtu.be" ? url.pathname.slice(1) : host === "youtube.com" ? url.searchParams.get("v") : null;
		return id && /^[\w-]{11}$/.test(id) ? id : null;
	} catch {
		return null;
	}
}

/** What playsongs and playlists store for a song. */
const songRef = (song) => ({
	uri: song.uri,
	title: song.title,
	author: artistLine(song),
	duration: song.durationMs ?? song.duration ?? 0,
	artworkUrl: song.artwork ?? song.artworkUrl ?? null,
});

// ---------------------------------------------------------------- "Play in": which server songs go to

/** The server songs go to: the one open on screen, else the one picked in "Play in", else the player bar's. */
function targetGuild() {
	const guilds = c.deps.guilds() ?? [];
	const current = c.deps.currentGuild();
	if (current) return current;
	if (guilds.some((guild) => guild.id === c.pickedGuild)) return c.pickedGuild;
	const playing = barGuild();
	if (guilds.some((guild) => guild.id === playing)) return playing;
	return guilds[0]?.id ?? null;
}

const isManagerOf = (guildId) => c.deps.roleOf(guildId) === "manager";

export async function mountTarget(view) {
	const slot = view.querySelector("[data-target-slot]");
	if (!slot) return;
	const guilds = c.deps.guilds() ?? [];
	if (!guilds.length) {
		slot.replaceChildren();
		return;
	}
	const chosen = targetGuild();
	const guildSelect = el(
		"select",
		{
			"aria-label": "Server to play in",
			onchange: (event) => {
				c.pickedGuild = event.target.value;
				localStorage.setItem(TARGET_KEY, c.pickedGuild);
				mountTarget(view);
			},
		},
		guilds.map((guild) => el("option", { value: guild.id, selected: guild.id === chosen || null, text: guild.name })),
	);
	const voice = el("select", { "aria-label": "Voice channel", class: "cat-voice", hidden: true });
	const hint = el("span", { class: "cat-hint muted small", hidden: true, text: "Join a voice channel in Discord, then press play." });
	slot.replaceChildren(el("span", { text: "Play in" }), guildSelect, voice, hint);
	if (!chosen) return;
	try {
		const player = await api(`/api/guilds/${chosen}/player`);
		if (player.active) return;
		// Members start the music in the voice channel they're in; managers can pick one.
		if (!isManagerOf(chosen)) {
			hint.hidden = false;
			return;
		}
		const channels = (await api(`/api/guilds/${chosen}/channels`)).filter((channel) => channel.joinable);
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

function chosenVoice() {
	for (const select of document.querySelectorAll(".view:not([hidden]) .cat-voice")) {
		if (!select.hidden && select.value) return select.value;
	}
	if (!c.deps.currentGuild()) return undefined;
	const select = $("voice-select");
	return select && !$("voice-pick").hidden && select.value ? select.value : undefined;
}

/**
 * Sends songs to the server picked in "Play in". Every member can add songs: they play right away when
 * nothing is playing, otherwise they join the end of the queue. Managers can also play next or replace.
 */
/** Most songs a member adds in one go (the server keeps the same limit); managers can add 200. */
const MEMBER_SONG_BATCH = 50;

export async function playSongs(songs, mode, message, { shuffle = false } = {}) {
	const guildId = targetGuild();
	if (!guildId) {
		toast("Add the bot to a server first.", true);
		return false;
	}
	try {
		const manager = isManagerOf(guildId);
		// Shuffled here, before the limit, so a shuffle draws from the whole list.
		let picked = [...songs];
		if (shuffle) {
			for (let i = picked.length - 1; i > 0; i--) {
				const j = Math.floor(Math.random() * (i + 1));
				[picked[i], picked[j]] = [picked[j], picked[i]];
			}
		}
		picked = picked.slice(0, manager ? 200 : MEMBER_SONG_BATCH);
		const body = { songs: picked.map(songRef), mode: manager ? mode : "add", shuffle: false };
		const voiceChannelId = isManagerOf(guildId) ? chosenVoice() : undefined;
		if (voiceChannelId) body.voiceChannelId = voiceChannelId;
		const player = await api(`/api/guilds/${guildId}/playsongs`, { method: "POST", body });
		barUpdate(player);
		c.deps.applyPlayer(player);
		let text = typeof message === "function" ? message(player) : message;
		if (picked.length < songs.length) text = `${text}. The first ${picked.length} were added.`;
		toast(c.deps.currentGuild() ? text : `${text} (${guildName(guildId)})`);
		for (const view of document.querySelectorAll(".view:not([hidden])")) mountTarget(view);
		return true;
	} catch (error) {
		reportError(error);
		return false;
	}
}

/** "Play in Discord": plays now when the server is quiet, otherwise adds the song after everyone else's. */
export function playInDiscord(song) {
	return playSongs([song], "add", (player) => (player.current?.uri === song.uri ? `Now playing: ${song.title}` : `Added to the queue: ${song.title}`));
}

/**
 * The two buttons every song gets. onDiscord replaces the usual "Play in Discord" (the Add music box uses
 * its own); long spells the labels out (the link card).
 */
export function playButtons(song, onDiscord = () => playInDiscord(song), { long = false } = {}) {
	return [
		el(
			"button",
			{ type: "button", class: "play-btn", title: "Play in Discord", "aria-label": `Play ${song.title} in Discord`, onclick: onDiscord },
			[icon(DISCORD_PATH), el("span", { text: long ? "Play in Discord" : "Discord" })],
		),
		el(
			"button",
			{
				type: "button",
				class: "play-btn play-btn-browser",
				title: "Play in browser (Premium)",
				"aria-label": `Play ${song.title} in your browser (Premium)`,
				onclick: () => playInBrowser(song),
			},
			[icon(BROWSER_PATH), el("span", { text: long ? "Play in browser" : "Browser" })],
		),
	];
}

// ---------------------------------------------------------------- radio

async function radioSongs(source) {
	const query = source.videoId ? `v=${encodeURIComponent(source.videoId)}` : `list=${encodeURIComponent(source.playlistId)}`;
	return (await api(`/api/music/radio?${query}`)).songs;
}

/** A song from anywhere (queue, history, a playlist) → its YouTube video, finding one by name if needed. */
async function videoFor(song) {
	const id = song.videoId ?? videoIdOf(song.uri ?? "");
	if (id) return id;
	const query = [song.title, artistLine(song)].filter(Boolean).join(" ");
	const { songs } = await api(`/api/music/search?type=songs&q=${encodeURIComponent(query)}`);
	return songs[0]?.videoId ?? null;
}

export { artistLine, radioSongs, videoFor };

export async function startRadio(song) {
	try {
		const videoId = await videoFor(song);
		if (!videoId) throw new Error(`No radio found for ${song.title}.`);
		const songs = await radioSongs({ videoId });
		if (!songs.length) throw new Error(`No radio found for ${song.title}.`);
		const guildId = targetGuild();
		// Managers' radio replaces the queue; a member's radio joins the end of it.
		if (guildId && isManagerOf(guildId)) await playSongs(songs, "replace", `Radio started: ${plural(songs.length, "song")} like ${song.title}`);
		else await playSongs(songs, "add", `Radio added to the queue: ${plural(songs.length, "song")} like ${song.title}`);
	} catch (error) {
		reportError(error);
	}
}

// ---------------------------------------------------------------- the ⋮ menu

function menuItems(song, track) {
	const items = [];
	const guildId = targetGuild();
	if (guildId && song.uri) {
		items.push({ label: "Play in Discord", icon: DISCORD_PATH, run: () => playInDiscord(track) });
		if (isManagerOf(guildId)) items.push({ label: "Play next", icon: NEXT_PATH, run: () => playSongs([track], "next", `Playing next: ${song.title}`) });
		items.push({ label: "Start radio", icon: RADIO_PATH, run: () => startRadio(track) });
	}
	if (song.uri) items.push({ label: c.browserOk === false ? "Play in browser (Premium)" : "Play in browser", icon: BROWSER_PATH, run: () => playInBrowser(track) });
	const artist = track.artists?.find((a) => a.id);
	if (artist) items.push({ label: "Go to artist", icon: ARTIST_PATH, run: () => (location.hash = `#/artist/${artist.id}`) });
	else if (song.author) {
		const name = song.author.split(/,|&| feat\.? | ft\.? /i)[0].replace(/ - Topic$/, "").trim();
		if (name) items.push({ label: "Find the artist", icon: ARTIST_PATH, run: () => (location.hash = searchHash(name, "artists")) });
	}
	if (track.album?.id) items.push({ label: "Go to album", icon: ALBUM_PATH, run: () => (location.hash = `#/album/${track.album.id}`) });
	return items;
}

// ---------------------------------------------------------------- song rows and cards

export function songRow(song, { index, video = false } = {}) {
	const art = safeImage(song.artwork ?? song.artworkUrl);
	const sub = [];
	const linked = song.artists?.filter((a) => a.name) ?? [];
	if (linked.length) {
		linked.forEach((artist, i) => {
			if (i) sub.push(", ");
			sub.push(artist.id ? el("a", { href: `#/artist/${artist.id}`, text: artist.name }) : artist.name);
		});
	} else if (song.author) sub.push(song.author);
	if (song.album?.name) {
		sub.push(" • ");
		sub.push(song.album.id ? el("a", { href: `#/album/${song.album.id}`, text: song.album.name }) : song.album.name);
	}
	const duration = song.durationMs ?? song.duration;
	return el("li", { class: `track-row${index === undefined ? " no-num" : ""}` }, [
		index === undefined ? null : el("span", { class: "track-num", text: String(index + 1) }),
		art ? el("img", { class: `row-art${video ? " is-video" : ""}`, src: art, alt: "", loading: "lazy" }) : el("span", { class: "row-art" }),
		el("div", { class: "row-text" }, [el("span", { class: "row-title", text: song.title }), el("span", { class: "row-sub" }, sub)]),
		el("span", { class: "track-time", text: duration ? formatTime(duration) : "" }),
		el("div", { class: "row-actions" }, [...playButtons(song), songMenuButton(song)]),
	]);
}

function cardLink(card) {
	if (card.kind === "artist") return `#/artist/${card.id}`;
	if (card.kind === "video") return null;
	return `#/album/${card.id}`;
}

export function musicCard(card) {
	const art = safeImage(card.artwork);
	const round = card.kind === "artist";
	const picture = art
		? el("img", { class: `card-art${round ? " is-round" : ""}${card.kind === "video" ? " is-video" : ""}`, src: art, alt: "", loading: "lazy" })
		: el("span", { class: `card-art card-art-empty${round ? " is-round" : ""}`, "aria-hidden": "true", text: card.title.slice(0, 1).toUpperCase() });
	const href = cardLink(card);
	if (href) {
		return el("li", {}, [
			el("a", { class: `card${round ? " card-round" : ""}`, href }, [
				picture,
				el("span", { class: "card-title", text: card.title }),
				el("span", { class: "card-sub", text: card.subtitle }),
			]),
		]);
	}
	// A video: add it, or open its ⋮ menu.
	const song = { uri: `https://www.youtube.com/watch?v=${card.id}`, title: card.title, artists: card.artists, artwork: card.artwork, videoId: card.id };
	return songCard(song, { video: true, subtitle: card.subtitle });
}

/** A square (or wide, for videos) tile for one song: the picture plays it in Discord, ⋮ has the rest. */
export function songCard(song, { video = false, subtitle = null, onplay = null } = {}) {
	const art = safeImage(song.artwork ?? song.artworkUrl);
	const picture = art
		? el("img", { class: `card-art${video ? " is-video" : ""}`, src: art, alt: "", loading: "lazy" })
		: el("span", { class: "card-art card-art-empty", "aria-hidden": "true", text: song.title.slice(0, 1).toUpperCase() });
	const play = onplay ?? (() => playInDiscord(song));
	return el("li", {}, [
		el("div", { class: "card" }, [
			el("button", { type: "button", class: "card-play", "aria-label": onplay ? `Play ${song.title}` : `Play ${song.title} in Discord`, onclick: play }, [
				picture,
				el("span", { class: "card-play-icon", "aria-hidden": "true" }, icon(ICONS.play)),
			]),
			el("span", { class: "card-head" }, [el("span", { class: "card-title", text: song.title }), songMenuButton(song)]),
			el("span", { class: "card-sub", text: subtitle ?? artistLine(song) }),
		]),
	]);
}

// ---------------------------------------------------------------- shelves (Home, Explore, moods)

export function shelfSection(title, content) {
	return el("section", { class: "lib-section shelf-section" }, [title ? el("h2", { text: title }) : null, content]);
}

/** Songs in YouTube Music's "Quick picks" layout: columns of four rows that scroll sideways. */
export function quickGrid(songs) {
	return el("ul", { class: "quick-grid" }, songs.map((song) => songRow(song)));
}

export function moodGrid(moods) {
	return el(
		"div",
		{ class: "mood-grid" },
		moods.map((mood) => el("a", { class: "mood", href: `#/mood/${encodeURIComponent(mood.params)}`, vars: { "--mood": mood.color ?? "#8a7fa3" }, text: mood.title })),
	);
}

export function renderShelves(shelves) {
	return shelves.map((shelf) => {
		if (shelf.moods.length) return shelfSection(shelf.title, moodGrid(shelf.moods));
		if (shelf.songs.length) return shelfSection(shelf.title, quickGrid(shelf.songs));
		return shelfSection(shelf.title, el("ul", { class: "shelf" }, shelf.cards.map(musicCard)));
	});
}

export async function openExplore() {
	const seq = ++c.seq;
	$("br-title").textContent = "Explore";
	mountTarget($("browse-view"));
	const feed = $("br-feed");
	loading(feed);
	try {
		const { shelves } = await api("/api/music/explore");
		if (seq === c.seq) feed.replaceChildren(...renderShelves(shelves));
	} catch (error) {
		if (seq === c.seq) feed.replaceChildren(el("p", { class: "form-error", text: error.message }));
	}
}

export async function openMood(params) {
	const seq = ++c.seq;
	$("br-title").textContent = "Loading…";
	mountTarget($("browse-view"));
	const feed = $("br-feed");
	loading(feed);
	try {
		const page = await api(`/api/music/mood?params=${encodeURIComponent(params)}`);
		if (seq !== c.seq) return;
		$("br-title").textContent = page.title || "Mood";
		feed.replaceChildren(...renderShelves(page.shelves));
	} catch (error) {
		if (seq !== c.seq) return;
		$("br-title").textContent = "This page isn't available";
		feed.replaceChildren(el("p", { class: "form-error", text: error.message }));
	}
}

function loading(container, text = "Loading…") {
	container.replaceChildren(el("p", { class: "muted loading-line", text }));
}

// ---------------------------------------------------------------- search page

export const searchHash = (query, type = "songs") =>
	`#/search?${new URLSearchParams({ q: query, ...(type !== "songs" ? { type } : {}) })}`;

export const isLink = (text) => /^https?:\/\/\S+$/i.test(text.trim());

export async function openSearch(params) {
	const raw = (params.get("q") ?? "").trim();
	const link = isLink(raw);
	const query = raw.slice(0, link ? 500 : 200);
	const type = TYPES.includes(params.get("type")) ? params.get("type") : "songs";
	c.query = query;
	c.type = type;
	$("top-q").value = query;
	$("sr-chips").hidden = link;
	if (link) {
		openLink(query);
		return;
	}
	$("sr-title").textContent = query ? `Results for “${query}”` : "Search";
	for (const chip of $("sr-chips").querySelectorAll(".chip")) {
		const selected = chip.dataset.type === type;
		chip.setAttribute("aria-selected", String(selected));
		chip.tabIndex = selected ? 0 : -1;
	}
	mountTarget($("search-view"));
	const results = $("sr-results");
	if (!query) {
		results.replaceChildren(el("p", { class: "muted", text: "Search for songs, artists, albums and playlists from the bar above." }));
		return;
	}
	const seq = ++c.seq;
	loading(results, "Searching…");
	try {
		const data = await api(`/api/music/search?type=${type}&q=${encodeURIComponent(query)}`);
		if (seq !== c.seq) return;
		if (type === "songs" || type === "videos") {
			results.replaceChildren(
				data.songs.length
					? el("ol", { class: "track-list" }, data.songs.map((song) => songRow(song, { video: type === "videos" })))
					: el("p", { class: "muted", text: `No ${type} found for “${query}”. Try other words, or paste a link.` }),
			);
		} else {
			results.replaceChildren(
				data.cards.length
					? el("ul", { class: "card-grid" }, data.cards.map(musicCard))
					: el("p", { class: "muted", text: `No ${type} found for “${query}”.` }),
			);
		}
	} catch (error) {
		if (seq === c.seq) results.replaceChildren(el("p", { class: "form-error", text: error.message }));
	}
}

// ---------------------------------------------------------------- a pasted link

/** A pasted song link: its picture, title and artist first, then Play in Discord or in the browser. */
async function openLink(link) {
	$("sr-title").textContent = "Your link";
	mountTarget($("search-view"));
	const results = $("sr-results");
	const seq = ++c.seq;
	loading(results, "Reading the link…");
	try {
		const data = await api(`/api/music/link?u=${encodeURIComponent(link)}`);
		if (seq !== c.seq) return;
		results.replaceChildren(linkView(data, link));
	} catch (error) {
		if (seq !== c.seq) return;
		// Unreadable here, but Lavalink may still play it.
		results.replaceChildren(linkView({ kind: "other", source: hostOf(link), title: null, author: null, artwork: null, link }, link, error.message));
	}
}

function hostOf(link) {
	try {
		return new URL(link).hostname.replace(/^www\./, "");
	} catch {
		return "the web";
	}
}

function linkArt(url, round = false) {
	const art = safeImage(url);
	return art
		? el("img", { class: `link-art${round ? " is-round" : ""}`, src: art, alt: "", width: "220", height: "220" })
		: el("span", { class: "link-art link-art-empty", "aria-hidden": "true" }, icon(DISCORD_PATH));
}

function linkView(data, link, problem = null) {
	if (data.kind === "song") {
		const song = data.song;
		const duration = song.durationMs ? formatTime(song.durationMs) : null;
		const source = data.matchedFrom ? `From ${data.source}: the same song on YouTube Music` : `From ${data.source}`;
		return el("article", { class: "link-card" }, [
			linkArt(song.artwork),
			el("div", { class: "link-info" }, [
				el("p", { class: "link-source", text: source }),
				el("h2", { class: "link-title", text: song.title }),
				el("p", { class: "link-sub", text: [artistLine(song), song.album?.name, duration].filter(Boolean).join(" • ") }),
				el("div", { class: "link-actions" }, [...playButtons(song, undefined, { long: true }), songMenuButton(song)]),
			]),
		]);
	}
	if (data.kind === "list") {
		const songs = data.songs;
		return el("div", {}, [
			el("article", { class: "link-card" }, [
				linkArt(data.artwork),
				el("div", { class: "link-info" }, [
					el("p", { class: "link-source", text: `Playlist from ${data.source}` }),
					el("h2", { class: "link-title", text: data.title }),
					el("p", { class: "link-sub", text: data.subtitle }),
					el("div", { class: "link-actions" }, [
						el(
							"button",
							{ type: "button", class: "play-btn", disabled: songs.length ? null : true, onclick: () => playSongs(songs, "add", `${plural(songs.length, "song")} from ${data.title} added`) },
							[icon(DISCORD_PATH), el("span", { text: "Play all in Discord" })],
						),
						el(
							"button",
							{ type: "button", class: "play-btn play-btn-browser", disabled: songs.length ? null : true, onclick: () => openSolo(songs, 0) },
							[icon(BROWSER_PATH), el("span", { text: "Play all in browser" })],
						),
					]),
				]),
			]),
			el("ol", { class: "track-list" }, songs.map((song, index) => songRow(song, { index }))),
		]);
	}
	// Any other link: Lavalink opens it when it's played.
	const title = data.title ?? link;
	return el("article", { class: "link-card" }, [
		linkArt(data.artwork),
		el("div", { class: "link-info" }, [
			el("p", { class: "link-source", text: `From ${data.source}` }),
			el("h2", { class: "link-title", text: title }),
			el("p", { class: "link-sub", text: problem ?? data.author ?? "The bot opens this link when it plays." }),
			el("div", { class: "link-actions" }, [
				el("button", { type: "button", class: "play-btn", onclick: () => playLinkInDiscord(link, title) }, [icon(DISCORD_PATH), el("span", { text: "Play in Discord" })]),
				data.source === "SoundCloud"
					? el(
							"button",
							{ type: "button", class: "play-btn play-btn-browser", onclick: () => playInBrowser({ title, author: data.author ?? "", uri: link, artworkUrl: data.artwork }) },
							[icon(BROWSER_PATH), el("span", { text: "Play in browser" })],
						)
					: null,
			]),
		]),
	]);
}

/** Links YouTube Music doesn't know go to the bot as they are; Lavalink opens them. */
async function playLinkInDiscord(link, title) {
	const guildId = targetGuild();
	if (!guildId) {
		toast("Add the bot to a server first.", true);
		return;
	}
	try {
		const body = { query: link, next: false };
		const voiceChannelId = isManagerOf(guildId) ? chosenVoice() : undefined;
		if (voiceChannelId) body.voiceChannelId = voiceChannelId;
		const player = await api(`/api/guilds/${guildId}/play`, { method: "POST", body });
		barUpdate(player);
		c.deps.applyPlayer(player);
		toast(player.current?.uri === link ? `Now playing: ${player.current.title}` : `Added to the queue in ${guildName(guildId)}: ${title}`);
	} catch (error) {
		reportError(error);
	}
}

$("sr-chips").addEventListener("click", (event) => {
	const chip = event.target.closest(".chip");
	if (chip && c.query) location.hash = searchHash(c.query, chip.dataset.type);
});
$("sr-chips").addEventListener("keydown", (event) => {
	if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
	const index = TYPES.indexOf(c.type);
	const next = TYPES[(index + (event.key === "ArrowRight" ? 1 : TYPES.length - 1)) % TYPES.length];
	location.hash = searchHash(c.query, next);
	requestAnimationFrame(() => $("sr-chips").querySelector(`[data-type="${next}"]`)?.focus());
});

// ---------------------------------------------------------------- artist page

export async function openArtist(id) {
	const seq = ++c.seq;
	c.artist = null;
	$("ar-name").textContent = "Loading…";
	$("ar-meta").textContent = "";
	$("ar-backdrop").replaceChildren();
	$("ar-songs").replaceChildren();
	$("ar-shelves").replaceChildren();
	$("ar-about").hidden = true;
	mountTarget($("artist-view"));
	try {
		const artist = await api(`/api/music/artist?id=${encodeURIComponent(id)}`);
		if (seq !== c.seq) return;
		c.artist = artist;
		const art = safeImage(artist.artwork);
		if (art) $("ar-backdrop").append(el("img", { src: art, alt: "" }));
		$("ar-name").textContent = artist.name;
		$("ar-meta").textContent = [artist.audience, artist.subscribers].filter(Boolean).join(" • ");
		$("ar-shuffle").hidden = !artist.shuffleId;
		$("ar-radio").hidden = !artist.radioId;
		renderFollow(artist.following);
		$("ar-follow").hidden = !c.deps.session()?.user;
		$("ar-songs").replaceChildren(...artist.topSongs.map((song, index) => songRow(song, { index })));
		$("ar-shelves").replaceChildren(
			...artist.shelves.map((shelf) =>
				el("section", { class: "lib-section shelf-section" }, [
					el("h2", { text: shelf.title }),
					el("ul", { class: "shelf" }, shelf.cards.map(musicCard)),
				]),
			),
		);
		if (artist.description) {
			$("ar-desc").textContent = artist.description;
			$("ar-about").hidden = false;
		}
	} catch (error) {
		if (seq !== c.seq) return;
		$("ar-name").textContent = "This artist isn't available";
		$("ar-meta").textContent = error.message;
	}
}

function renderFollow(following) {
	$("ar-follow").setAttribute("aria-pressed", String(following));
	$("ar-follow").textContent = following ? "Following" : "Follow";
}

async function artistRadio(playlistId, label) {
	try {
		const songs = await radioSongs({ playlistId });
		if (!songs.length) throw new Error("No songs found for this artist.");
		await playSongs(songs, "replace", label(songs.length));
	} catch (error) {
		reportError(error);
	}
}

$("ar-shuffle").addEventListener("click", () => {
	const artist = c.artist;
	if (artist?.shuffleId) artistRadio(artist.shuffleId, (n) => `Shuffling ${artist.name}: ${plural(n, "song")}`);
});
$("ar-radio").addEventListener("click", () => {
	const artist = c.artist;
	if (artist?.radioId) artistRadio(artist.radioId, (n) => `${artist.name} radio: ${plural(n, "song")}`);
});
$("ar-follow").addEventListener("click", async () => {
	const artist = c.artist;
	if (!artist) return;
	const follow = $("ar-follow").getAttribute("aria-pressed") !== "true";
	try {
		await api("/api/music/follow", { method: "POST", body: { id: artist.id, follow } });
		artist.following = follow;
		renderFollow(follow);
		toast(follow ? `Following ${artist.name}.` : `Unfollowed ${artist.name}.`);
	} catch (error) {
		reportError(error);
	}
});

// ---------------------------------------------------------------- Library: artists you follow

export async function renderFollowed() {
	const grid = $("lib-artists");
	if (!c.deps.session()?.user) {
		grid.replaceChildren(el("li", { class: "empty", text: "Sign in with Discord to follow artists." }));
		return;
	}
	try {
		const { artists } = await api("/api/music/following");
		grid.replaceChildren(
			...(artists.length
				? artists.map((artist) =>
						musicCard({ kind: "artist", id: artist.id, title: artist.name, subtitle: "Artist", artwork: artist.artwork }),
					)
				: [el("li", { class: "empty", text: "Open an artist's page and pick Follow to see them here." })]),
		);
	} catch (error) {
		grid.replaceChildren(el("li", { class: "form-error", text: error.message }));
	}
}

// ---------------------------------------------------------------- Now playing → Related

export async function loadRelated(current) {
	const list = $("related-list");
	$("related-radio").disabled = !current;
	if (!current) {
		c.relatedFor = null;
		list.replaceChildren(el("li", { class: "empty", text: "Play a song to see songs like it." }));
		return;
	}
	if (c.relatedFor === current.uri && list.childElementCount > 1) return;
	c.relatedFor = current.uri;
	list.replaceChildren(el("li", { class: "muted", text: "Finding songs like this one…" }));
	try {
		const videoId = await videoFor(current);
		const songs = videoId ? (await radioSongs({ videoId })).filter((song) => song.videoId !== videoId) : [];
		if (c.relatedFor !== current.uri) return;
		list.replaceChildren(
			...(songs.length
				? songs.slice(0, 20).map((song) => songRow(song))
				: [el("li", { class: "empty", text: "No related songs found for this one." })]),
		);
	} catch (error) {
		if (c.relatedFor === current.uri) list.replaceChildren(el("li", { class: "form-error", text: error.message }));
		c.relatedFor = null;
	}
}

export function bindRelated(currentSong) {
	$("related-radio").addEventListener("click", () => {
		const current = currentSong();
		if (current) startRadio(current);
	});
}
