// Destiny Music: the Premium web player. Plays in the browser through the official YouTube (privacy-enhanced,
// youtube-nocookie.com) and SoundCloud embeds; the bot never downloads or re-streams anything.
//
// Modes:
//   sync: follows a server's bot: same song, same position, pauses and skips with it.
//         "Listen in browser" has sound; "Watch video" starts muted for people also in the voice channel.
//   solo: the person's own queue, only in this browser (for when they're not in Discord).
import { $, api, el, formatTime, icon, reportError, safeImage, toast } from "/common.js";

const DRIFT_MS = 2500;
const POLL_MS = 2500;
const STORE_KEY = "destiny.webplayer.v1";
const BLOCKED_CODES = new Set([101, 150, 152, 153]);
const PATHS = {
	play: "M7 4.5v15L19.5 12z",
	pause: "M6 4.5h4v15H6zm8 0h4v15h-4z",
	prev: "M6 5h2v14H6zm3.5 7L19 5v14z",
	next: "M16 5h2v14h-2zM5 5l9.5 7L5 19z",
};

// ---------------------------------------------------------------- official player scripts (loaded on first use)

let youtubeApi = null;
function loadYouTubeApi() {
	if (window.YT?.Player) return Promise.resolve(window.YT);
	if (!youtubeApi) {
		youtubeApi = new Promise((resolve, reject) => {
			const previous = window.onYouTubeIframeAPIReady;
			window.onYouTubeIframeAPIReady = () => {
				previous?.();
				resolve(window.YT);
			};
			const script = el("script", { src: "https://www.youtube.com/iframe_api", async: true });
			script.addEventListener("error", () => {
				youtubeApi = null;
				reject(new Error("Couldn't load the YouTube player. A browser extension may be blocking it."));
			});
			document.head.append(script);
		});
	}
	return youtubeApi;
}

let soundcloudApi = null;
function loadSoundCloudApi() {
	if (window.SC?.Widget) return Promise.resolve(window.SC);
	if (!soundcloudApi) {
		soundcloudApi = new Promise((resolve, reject) => {
			const script = el("script", { src: "https://w.soundcloud.com/player/api.js", async: true });
			script.addEventListener("load", () => resolve(window.SC));
			script.addEventListener("error", () => {
				soundcloudApi = null;
				reject(new Error("Couldn't load the SoundCloud player."));
			});
			document.head.append(script);
		});
	}
	return soundcloudApi;
}

// ---------------------------------------------------------------- engines: one small interface for both embeds

class YouTubeEngine {
	constructor(host, events) {
		this.host = host;
		this.events = events;
		this.player = null;
		this.ready = null;
	}

	async load(media, startMs, autoplay, muted, volume) {
		const YT = await loadYouTubeApi();
		const startSeconds = Math.max(0, Math.floor(startMs / 1000));
		if (!this.player) {
			const mount = el("div");
			this.host.replaceChildren(mount);
			this.ready = new Promise((resolve) => {
				this.player = new YT.Player(mount, {
					host: "https://www.youtube-nocookie.com",
					videoId: media.videoId,
					width: "100%",
					height: "100%",
					playerVars: { autoplay: autoplay ? 1 : 0, start: startSeconds, playsinline: 1, rel: 0, origin: location.origin },
					events: {
						onReady: () => resolve(),
						onStateChange: (event) => {
							if (event.data === YT.PlayerState.ENDED) this.events.ended();
							this.events.state(event.data === YT.PlayerState.PLAYING);
						},
						onError: (event) => this.events.error(BLOCKED_CODES.has(event.data) ? "blocked" : event.data === 100 ? "gone" : "failed"),
					},
				});
			});
			await this.ready;
		} else {
			await this.ready;
			if (autoplay) this.player.loadVideoById({ videoId: media.videoId, startSeconds });
			else this.player.cueVideoById({ videoId: media.videoId, startSeconds });
		}
		this.setVolume(volume);
		this.setMuted(muted);
		if (autoplay) this.player.playVideo();
	}

	play() {
		this.player?.playVideo?.();
	}
	pause() {
		this.player?.pauseVideo?.();
	}
	seek(ms) {
		this.player?.seekTo?.(ms / 1000, true);
	}
	position() {
		return (this.player?.getCurrentTime?.() ?? 0) * 1000;
	}
	isPlaying() {
		return this.player?.getPlayerState?.() === 1;
	}
	setMuted(muted) {
		if (!this.player?.mute) return;
		if (muted) this.player.mute();
		else this.player.unMute();
	}
	setVolume(volume) {
		this.player?.setVolume?.(volume);
	}
	destroy() {
		this.player?.destroy?.();
		this.player = null;
		this.host.replaceChildren();
	}
}

class SoundCloudEngine {
	constructor(host, events) {
		this.host = host;
		this.events = events;
		this.widget = null;
		this.pos = 0;
		this.playing = false;
		this.muted = false;
		this.volume = 80;
	}

	async load(media, startMs, autoplay, muted, volume) {
		const SC = await loadSoundCloudApi();
		this.muted = muted;
		this.volume = volume;
		this.pos = startMs;
		const src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(media.url)}&auto_play=${autoplay}&visual=true&show_comments=false&hide_related=true&show_teaser=false`;
		const frame = el("iframe", { src, title: "SoundCloud player", allow: "autoplay; encrypted-media" });
		this.host.replaceChildren(frame);
		this.widget = SC.Widget(frame);
		const E = SC.Widget.Events;
		await new Promise((resolve) => {
			this.widget.bind(E.READY, () => {
				this.widget.setVolume(this.muted ? 0 : this.volume);
				if (startMs > 1000) this.widget.seekTo(startMs);
				if (autoplay) this.widget.play();
				resolve();
			});
		});
		this.widget.bind(E.PLAY_PROGRESS, (event) => {
			this.pos = event.currentPosition;
		});
		this.widget.bind(E.PLAY, () => {
			this.playing = true;
			this.events.state(true);
		});
		this.widget.bind(E.PAUSE, () => {
			this.playing = false;
			this.events.state(false);
		});
		this.widget.bind(E.FINISH, () => this.events.ended());
		this.widget.bind(E.ERROR, () => this.events.error("failed"));
	}

	play() {
		this.widget?.play();
	}
	pause() {
		this.widget?.pause();
	}
	seek(ms) {
		this.widget?.seekTo(ms);
		this.pos = ms;
	}
	position() {
		return this.pos;
	}
	isPlaying() {
		return this.playing;
	}
	setMuted(muted) {
		this.muted = muted;
		this.widget?.setVolume(muted ? 0 : this.volume);
	}
	setVolume(volume) {
		this.volume = volume;
		if (!this.muted) this.widget?.setVolume(volume);
	}
	destroy() {
		this.widget = null;
		this.host.replaceChildren();
	}
}

// ---------------------------------------------------------------- the dock

const wp = {
	mode: null,
	guildId: null,
	guildName: "",
	muted: false,
	volume: 80,
	engine: null,
	engineKind: null,
	mediaKey: null,
	loadToken: 0,
	loading: false,
	note: null,
	follow: null,
	pollTimer: null,
	solo: { queue: [], index: -1 },
	playing: false,
	accessCache: new Map(),
};

const dock = $("wp");
const frameHost = $("wp-frame");

function saveSolo() {
	try {
		localStorage.setItem(STORE_KEY, JSON.stringify({ queue: wp.solo.queue.slice(0, 300), index: wp.solo.index, volume: wp.volume }));
	} catch {
		// Private mode or storage full: the queue just isn't remembered.
	}
}

function restoreSolo() {
	try {
		const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null");
		if (!saved) return;
		wp.solo.queue = Array.isArray(saved.queue) ? saved.queue.filter((s) => s && typeof s.title === "string") : [];
		wp.solo.index = Number.isInteger(saved.index) ? saved.index : -1;
		if (Number.isFinite(saved.volume)) wp.volume = Math.min(100, Math.max(0, saved.volume));
	} catch {
		wp.solo.queue = [];
	}
}

const engineEvents = {
	ended: () => {
		if (wp.mode === "solo") next();
	},
	state: (playing) => {
		wp.playing = playing;
		renderControls();
		updateMediaSession();
	},
	error: (kind) => {
		const song = currentSong();
		const query = song ? `${song.title} ${song.author ?? ""}` : "";
		const link =
			wp.engineKind === "youtube" && wp.currentVideoId
				? `https://www.youtube.com/watch?v=${wp.currentVideoId}`
				: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
		showNote(
			kind === "blocked"
				? "The uploader doesn't allow this video to play outside YouTube."
				: kind === "gone"
					? "This video was removed or is private."
					: "This song can't play here.",
			link,
		);
		if (wp.mode === "solo") {
			clearTimeout(wp.skipTimer);
			wp.skipTimer = setTimeout(() => wp.mode === "solo" && next(), 6000);
		}
	},
};

function showNote(text, link = null) {
	$("wp-note").hidden = false;
	$("wp-note-text").textContent = text;
	const anchor = $("wp-note-link");
	anchor.hidden = !link;
	if (link) anchor.href = link;
}

function hideNote() {
	$("wp-note").hidden = true;
}

function currentSong() {
	if (wp.mode === "solo") return wp.solo.queue[wp.solo.index] ?? null;
	return wp.follow?.current ?? null;
}

function engineFor(kind) {
	if (wp.engine && wp.engineKind === kind) return wp.engine;
	wp.engine?.destroy();
	wp.engine = kind === "youtube" ? new YouTubeEngine(frameHost, engineEvents) : new SoundCloudEngine(frameHost, engineEvents);
	wp.engineKind = kind;
	return wp.engine;
}

async function resolveMedia(song, guildId) {
	if (song.videoId) return { kind: "youtube", videoId: song.videoId };
	return api("/api/web/resolve", { method: "POST", body: { uri: song.uri ?? "", title: song.title, author: song.author ?? "", guildId: guildId ?? undefined } });
}

/** Loads a song into the right engine. startAt is a function so a slow lookup still starts in sync. */
async function loadSong(song, startAt, autoplay) {
	const token = ++wp.loadToken;
	wp.loading = true;
	hideNote();
	renderNow();
	try {
		const media = await resolveMedia(song, wp.mode === "sync" ? wp.guildId : null);
		if (token !== wp.loadToken) return;
		wp.currentVideoId = media.kind === "youtube" ? media.videoId : null;
		await engineFor(media.kind).load(media, startAt(), autoplay, wp.muted, wp.volume);
		if (token !== wp.loadToken) return;
	} catch (error) {
		if (token !== wp.loadToken) return;
		if (error.status === 402) {
			toast(error.message, true);
			close();
			return;
		}
		wp.engine?.destroy();
		wp.engine = null;
		wp.engineKind = null;
		showNote(error.status === 404 ? "No video found for this song." : error.message, `https://www.youtube.com/results?search_query=${encodeURIComponent(`${song.title} ${song.author ?? ""}`)}`);
		if (wp.mode === "solo") {
			clearTimeout(wp.skipTimer);
			wp.skipTimer = setTimeout(() => wp.mode === "solo" && next(), 4000);
		}
	} finally {
		if (token === wp.loadToken) {
			wp.loading = false;
			renderNow();
			updateMediaSession();
		}
	}
}

// ---------------------------------------------------------------- sync: follow a server's bot

function expectedPosition() {
	const f = wp.follow;
	if (!f?.current) return 0;
	const elapsed = f.playing && !f.paused ? Date.now() - f.fetchedAt : 0;
	return Math.min(f.position + elapsed, f.current.duration || Number.POSITIVE_INFINITY);
}

/** Called with every player view of the followed server (live pushes from app.js and our own polling). */
export function syncUpdate(player, fetchedAt = Date.now()) {
	if (wp.mode !== "sync" || player?.guild?.id !== wp.guildId) return;
	wp.follow = { current: player.current, paused: player.paused, playing: player.playing, position: player.position, fetchedAt };
	const track = player.current;
	const key = track ? `${track.uri ?? ""}|${track.title}` : null;
	if (!key) {
		wp.mediaKey = null;
		wp.loadToken++;
		wp.engine?.pause();
		showNote(`Nothing is playing in ${wp.guildName} right now. This follows along when the music starts.`);
		renderNow();
		return;
	}
	if (key !== wp.mediaKey) {
		wp.mediaKey = key;
		if (track.isStream) {
			wp.engine?.pause();
			showNote("Live streams can't be followed in the browser.");
			renderNow();
			return;
		}
		loadSong(track, expectedPosition, !player.paused);
		return;
	}
	if (wp.loading || !wp.engine || !$("wp-note").hidden) return;
	if (player.paused) {
		if (wp.engine.isPlaying()) wp.engine.pause();
		return;
	}
	if (!wp.engine.isPlaying()) wp.engine.play();
	const drift = wp.engine.position() - expectedPosition();
	if (Math.abs(drift) > DRIFT_MS) wp.engine.seek(expectedPosition());
}

async function pollFollowed() {
	if (wp.mode !== "sync" || document.hidden) return;
	try {
		const fetchedAt = Date.now();
		syncUpdate(await api(`/api/guilds/${wp.guildId}/player`), fetchedAt);
	} catch (error) {
		if (error.status === 403 || error.status === 404) {
			toast(error.message, true);
			close();
		}
	}
}

export async function access(guildId) {
	const key = guildId ?? "-";
	const cached = wp.accessCache.get(key);
	if (cached && Date.now() - cached.at < 30_000) return cached.value;
	const value = await api(`/api/web/access${guildId ? `?guildId=${guildId}` : ""}`);
	wp.accessCache.set(key, { value, at: Date.now() });
	return value;
}

export async function openSync(guildId, guildName, { muted }) {
	try {
		const allowed = await access(guildId);
		if (!allowed.guild) {
			toast(allowed.reason, true);
			return;
		}
	} catch (error) {
		reportError(error);
		return;
	}
	stopEngine();
	wp.mode = "sync";
	wp.guildId = guildId;
	wp.guildName = guildName;
	wp.muted = muted;
	wp.mediaKey = null;
	show();
	clearInterval(wp.pollTimer);
	wp.pollTimer = setInterval(pollFollowed, POLL_MS);
	await pollFollowed();
	toast(muted ? "Video follows the bot, muted. Turn on sound if you're not in the voice channel." : `Listening along with ${guildName} in your browser.`);
}

// ---------------------------------------------------------------- solo: the person's own queue

const PREMIUM_NOTE = "Playing in your browser is a Premium feature. Bot owners hand out Premium codes.";

/** True when this person may use their own browser queue; says why not otherwise. */
async function personalAccess() {
	try {
		if ((await access(null)).personal) return true;
		toast(PREMIUM_NOTE, true);
	} catch (error) {
		reportError(error);
	}
	return false;
}

/** Whether "Play in browser" works for this person (for showing a Premium mark). Never throws. */
export async function canPlayInBrowser() {
	try {
		return Boolean((await access(null)).personal);
	} catch {
		return false;
	}
}

function enterSolo() {
	if (wp.mode === "solo") return;
	stopEngine();
	wp.mode = "solo";
	wp.guildId = null;
	wp.muted = false;
	clearInterval(wp.pollTimer);
}

/** "Play in browser": plays this song now in the browser, keeping the rest of the browser queue after it. */
export async function playInBrowser(song) {
	if (!(await personalAccess())) return false;
	enterSolo();
	show();
	const at = wp.solo.index >= 0 ? wp.solo.index + 1 : wp.solo.queue.length;
	wp.solo.queue.splice(at, 0, cleanSong(song));
	saveSolo();
	playIndex(at);
	return true;
}

export async function openSolo(songs = null, startIndex = 0) {
	if (!(await personalAccess())) return;
	enterSolo();
	show();
	if (songs?.length) {
		wp.solo.queue = songs.map(cleanSong);
		saveSolo();
		playIndex(Math.min(Math.max(0, startIndex), songs.length - 1));
	} else if (wp.solo.queue.length && !wp.engine) {
		renderQueue();
		renderNow();
		showNote("Press play to continue your queue.");
	} else {
		renderQueue();
		renderNow();
		if (!wp.solo.queue.length) {
			showNote("Search below or press Play in browser on your liked songs.");
			$("wp-more").open = true;
		}
	}
}

export function addToSolo(song) {
	wp.solo.queue.push(cleanSong(song));
	saveSolo();
	renderQueue();
	toast(`Added to your browser queue: ${song.title}`);
	if (wp.mode === "solo" && wp.solo.index < 0) playIndex(wp.solo.queue.length - 1);
}

function cleanSong(song) {
	return {
		title: String(song.title ?? "Untitled").slice(0, 200),
		author: String(song.author ?? (song.artists ?? []).map((artist) => artist.name).join(", ")).slice(0, 200),
		uri: typeof song.uri === "string" ? song.uri : null,
		artworkUrl: safeImage(song.artworkUrl ?? song.artwork),
		duration: Number(song.duration ?? song.durationMs) || 0,
		videoId: typeof song.videoId === "string" && /^[\w-]{11}$/.test(song.videoId) ? song.videoId : null,
	};
}

function playIndex(index) {
	clearTimeout(wp.skipTimer);
	if (index < 0 || index >= wp.solo.queue.length) {
		wp.solo.index = -1;
		wp.engine?.pause();
		showNote("That's the end of your queue.");
		renderNow();
		renderQueue();
		saveSolo();
		return;
	}
	wp.solo.index = index;
	saveSolo();
	renderQueue();
	loadSong(wp.solo.queue[index], () => 0, true);
}

function next() {
	if (wp.mode === "solo") playIndex(wp.solo.index + 1);
}

function previous() {
	if (wp.mode !== "solo") return;
	if (wp.engine && wp.engine.position() > 3000) {
		wp.engine.seek(0);
		return;
	}
	playIndex(Math.max(0, wp.solo.index - 1));
}

function togglePlay() {
	if (wp.mode !== "solo") return;
	if (!wp.engine) {
		playIndex(wp.solo.index >= 0 ? wp.solo.index : 0);
		return;
	}
	if (wp.engine.isPlaying()) wp.engine.pause();
	else wp.engine.play();
}

// ---------------------------------------------------------------- rendering

function show() {
	dock.hidden = false;
	dock.dataset.mode = wp.mode;
	document.body.classList.add("has-webplayer");
	$("wp-mode").textContent = wp.mode === "sync" ? `Following ${wp.guildName}` : "Your queue, in this browser";
	renderControls();
	renderNow();
	renderQueue();
}

function renderNow() {
	const song = currentSong();
	$("wp-title").textContent = song ? song.title : "Nothing playing";
	$("wp-sub").textContent = song
		? [song.author, wp.loading ? "finding the video…" : null].filter(Boolean).join(", ")
		: wp.mode === "sync"
			? `Waiting for ${wp.guildName}`
			: "";
}

function renderControls() {
	const playButton = $("wp-play");
	playButton.replaceChildren(icon(wp.playing ? PATHS.pause : PATHS.play));
	playButton.setAttribute("aria-label", wp.playing ? "Pause" : "Play");
	const sound = $("wp-sound");
	sound.setAttribute("aria-pressed", String(!wp.muted));
	sound.textContent = wp.muted ? "Sound off" : "Sound on";
	$("wp-volume").value = String(wp.volume);
}

function renderQueue() {
	const list = $("wp-queue");
	if (wp.mode !== "solo") return;
	$("wp-queue-count").textContent = wp.solo.queue.length ? `${wp.solo.queue.length} songs` : "empty";
	$("wp-queue-label").hidden = !wp.solo.queue.length;
	list.replaceChildren(
		...wp.solo.queue.map((song, index) =>
			el("li", { class: index === wp.solo.index ? "wp-item is-current" : "wp-item" }, [
				el("button", { type: "button", class: "wp-item-main", "aria-current": index === wp.solo.index ? "true" : null, onclick: () => playIndex(index) }, [
					el("span", { class: "row-title", text: song.title }),
					el("span", { class: "row-sub", text: [song.author, song.duration ? formatTime(song.duration) : null].filter(Boolean).join(", ") }),
				]),
				el(
					"button",
					{
						type: "button",
						class: "icon-btn",
						"aria-label": `Remove ${song.title}`,
						onclick: () => {
							wp.solo.queue.splice(index, 1);
							if (index < wp.solo.index) wp.solo.index--;
							else if (index === wp.solo.index) {
								playIndex(index);
								return;
							}
							saveSolo();
							renderQueue();
						},
					},
					icon("M6 7h12l-1 13H7zm3-3h6l1 2H8z"),
				),
			]),
		),
	);
}

function stopEngine() {
	wp.loadToken++;
	clearTimeout(wp.skipTimer);
	wp.engine?.destroy();
	wp.engine = null;
	wp.engineKind = null;
	wp.mediaKey = null;
	wp.playing = false;
	hideNote();
}

const closeListeners = new Set();

/** Runs fn whenever the web player closes. */
export function onClose(fn) {
	closeListeners.add(fn);
}

export const isMuted = () => wp.muted;

export function close() {
	stopEngine();
	clearInterval(wp.pollTimer);
	wp.mode = null;
	dock.hidden = true;
	dock.classList.remove("is-big");
	document.body.classList.remove("has-webplayer");
	if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
	for (const fn of closeListeners) fn();
}

export const followedGuild = () => (wp.mode === "sync" ? wp.guildId : null);

// ---------------------------------------------------------------- media keys (Media Session API)

function updateMediaSession() {
	if (!("mediaSession" in navigator) || !wp.mode) return;
	const song = currentSong();
	if (!song) return;
	const art = safeImage(song.artworkUrl);
	navigator.mediaSession.metadata = new MediaMetadata({
		title: song.title,
		artist: song.author ?? "",
		album: wp.mode === "sync" ? wp.guildName : "Destiny Music",
		artwork: art ? [{ src: art, sizes: "512x512" }] : [],
	});
	navigator.mediaSession.playbackState = wp.playing ? "playing" : "paused";
}

if ("mediaSession" in navigator) {
	const handlers = {
		play: () => wp.mode === "solo" && togglePlay(),
		pause: () => wp.mode === "solo" && togglePlay(),
		nexttrack: () => next(),
		previoustrack: () => previous(),
	};
	for (const [action, handler] of Object.entries(handlers)) {
		try {
			navigator.mediaSession.setActionHandler(action, handler);
		} catch {
			// Not every browser supports every action.
		}
	}
}

// ---------------------------------------------------------------- dock controls

$("wp-play").addEventListener("click", togglePlay);
$("wp-next").addEventListener("click", next);
$("wp-prev").addEventListener("click", previous);
$("wp-close").addEventListener("click", close);
$("wp-size").addEventListener("click", () => {
	const big = dock.classList.toggle("is-big");
	$("wp-size").setAttribute("aria-pressed", String(big));
	$("wp-size").setAttribute("aria-label", big ? "Smaller video" : "Bigger video");
});
$("wp-sound").addEventListener("click", () => {
	wp.muted = !wp.muted;
	wp.engine?.setMuted(wp.muted);
	renderControls();
});
$("wp-volume").addEventListener("input", (event) => {
	wp.volume = Number(event.currentTarget.value);
	if (wp.volume > 0 && wp.muted) {
		wp.muted = false;
		wp.engine?.setMuted(false);
	}
	wp.engine?.setVolume(wp.volume);
	renderControls();
	saveSolo();
});

$("wp-search").addEventListener("submit", async (event) => {
	event.preventDefault();
	const query = $("wp-q").value.trim();
	if (!query) return;
	const results = $("wp-results");
	results.replaceChildren(el("li", { class: "muted small", text: "Searching…" }));
	try {
		const videos = await api(`/api/web/search?q=${encodeURIComponent(query)}`);
		results.replaceChildren(
			...(videos.length
				? videos.map((video) =>
						el("li", { class: "wp-item" }, [
							el("span", { class: "wp-item-main" }, [
								el("span", { class: "row-title", text: video.title }),
								el("span", { class: "row-sub", text: [video.author, video.duration ? formatTime(video.duration) : null].filter(Boolean).join(", ") }),
							]),
							el("button", { type: "button", class: "text-btn", onclick: () => addToSolo(video) }, "Add"),
						]),
					)
				: [el("li", { class: "muted small", text: "No videos found." })]),
		);
	} catch (error) {
		results.replaceChildren(el("li", { class: "form-error", text: error.message }));
	}
});

restoreSolo();
