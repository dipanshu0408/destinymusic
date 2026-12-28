// Destiny Music: the player bar. Like YouTube Music's, it sits at the bottom of every page and follows
// the last server you opened: song, progress, previous/play/next, mute and volume, repeat, shuffle,
// autoplay, like, Up next and Lyrics. Every member of the server can use it (when the server votes on
// skips, Next casts a vote for members).
// "Pop out" (Chrome and Edge) moves it into a small window that stays on top of other apps.
import { autoplayShort, openAutoplayMenu } from "/autoplay.js";
import { $, api, formatTime, ICONS, icon, reportError, safeImage, setFill, toast } from "/common.js";

const POLL_MS = 4000;
const PAUSE_PATH = "M6 4.5h4v15H6zm8 0h4v15h-4z";
const LOOP_ORDER = ["off", "queue", "track"];
const LOOP_TEXT = { off: "Repeat: off", queue: "Repeat: whole queue", track: "Repeat: this song" };
const VOLUME_PATH = "M4 9h4l5-4v14l-5-4H4zm12.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z";
const MUTED_PATH = "M4 9h4l5-4v14l-5-4H4zm12.6.4 1.4-1.4 2 2 2-2 1.4 1.4-2 2 2 2-1.4 1.4-2-2-2 2-1.4-1.4 2-2z";

const bar = $("bar");
// Kept as references: the bar can move into the pop-out window, where getElementById can't see it.
const E = {
	seek: $("bar-seek"),
	controls: $("bar-controls"),
	prev: $("bar-prev"),
	play: $("bar-play"),
	next: $("bar-next"),
	time: $("bar-time"),
	artLink: $("bar-art-link"),
	art: $("bar-art"),
	open: $("bar-open"),
	title: $("bar-title"),
	sub: $("bar-sub"),
	like: $("bar-like"),
	tools: $("bar-tools"),
	volume: $("bar-volume"),
	mute: $("bar-mute"),
	mutePath: $("bar-mute-path"),
	autoplay: $("bar-autoplay"),
	queue: $("bar-queue"),
	lyrics: $("bar-lyrics"),
	loop: $("bar-loop"),
	loopOne: $("bar-loop-one"),
	shuffle: $("bar-shuffle"),
	pop: $("bar-pop"),
	expand: $("bar-expand"),
};

const b = {
	guildId: null,
	player: null,
	fetchedAt: 0,
	routeGuildId: null,
	seeking: false,
	volumeTimer: null,
	unmuteVolume: 100,
	pip: null,
	pollTimer: null,
	tickTimer: null,
	deps: null,
};

/**
 * deps: { roleOf(guildId), canLike(), isLiked(track), toggleLike(track), onPlayer(player, fetchedAt), openPanel(guildId, tab) }
 */
export function initBar(deps) {
	b.deps = deps;
	E.pop.hidden = !("documentPictureInPicture" in window);
}

/** Every player view the dashboard gets (polling, live push, or our own controls) comes through here. */
export function barUpdate(player, fetchedAt = Date.now()) {
	if (!player?.guild?.id) return;
	b.guildId = player.guild.id;
	b.player = player;
	b.fetchedAt = fetchedAt;
	refresh();
}

/** Called on every route change with the server the page now shows (or null). */
export function barRoute(guildId) {
	b.routeGuildId = guildId;
	refresh();
}

/** The server the bar follows, and its current song. */
export const barGuild = () => b.guildId;
export const barCurrent = () => b.player?.current ?? null;

/** Re-draws the like button after the liked songs change elsewhere on the page. */
export function barLikesChanged() {
	renderLike();
}

/** Managers and members alike; null when this person can't open the server. */
const isMember = () => (b.guildId ? b.deps.roleOf(b.guildId) !== null : false);
const isManager = () => (b.guildId ? b.deps.roleOf(b.guildId) === "manager" : false);

function refresh() {
	const show = Boolean(b.player?.current) || Boolean(b.pip && b.player);
	bar.hidden = !show;
	document.body.classList.toggle("has-bar", show && !b.pip);
	render();
	// Poll by ourselves only when the page isn't already following this server.
	const ownPolling = Boolean(b.player) && b.routeGuildId !== b.guildId;
	if (ownPolling && !b.pollTimer) b.pollTimer = setInterval(poll, POLL_MS);
	if (!ownPolling && b.pollTimer) {
		clearInterval(b.pollTimer);
		b.pollTimer = null;
	}
	if (show && !b.tickTimer) b.tickTimer = setInterval(tick, 500);
	if (!show && b.tickTimer) {
		clearInterval(b.tickTimer);
		b.tickTimer = null;
	}
}

async function poll() {
	if (!b.guildId || (document.hidden && !b.pip)) return;
	try {
		const fetchedAt = Date.now();
		barUpdate(await api(`/api/guilds/${b.guildId}/player`), fetchedAt);
	} catch (error) {
		if (error.status === 403 || error.status === 404) {
			b.player = null;
			refresh();
		}
	}
}

function position() {
	const p = b.player;
	if (!p?.current) return 0;
	const elapsed = p.playing && !p.paused ? Date.now() - b.fetchedAt : 0;
	return Math.min(p.position + elapsed, p.current.duration || Number.POSITIVE_INFINITY);
}

function tick() {
	const p = b.player;
	const current = p?.current;
	if (!current || current.isStream || !current.duration) {
		E.seek.value = "0";
		setFill(E.seek);
		E.time.textContent = current?.isStream ? "Live" : "";
		return;
	}
	if (b.seeking) return;
	const pos = position();
	E.seek.value = String(Math.round((pos / current.duration) * 1000));
	setFill(E.seek);
	E.time.textContent = `${formatTime(pos)} / ${formatTime(current.duration)}`;
}

function render() {
	const p = b.player;
	const current = p?.current;
	E.title.textContent = current ? current.title : "Nothing playing";
	E.sub.textContent = p ? [current?.author, p.guild.name].filter(Boolean).join(" • ") : "";
	const nowPlayingHref = b.guildId ? `#/guild/${b.guildId}` : "#/";
	const onNowPlaying = b.routeGuildId !== null && b.routeGuildId === b.guildId;
	E.open.href = nowPlayingHref;
	E.artLink.href = nowPlayingHref;
	E.expand.href = onNowPlaying ? "#/" : nowPlayingHref;
	E.expand.classList.toggle("is-open", onNowPlaying);
	E.expand.setAttribute("aria-label", onNowPlaying ? "Close Now playing" : "Open Now playing");

	const art = safeImage(current?.artworkUrl);
	E.art.hidden = !art;
	if (art && E.art.dataset.want !== art) {
		E.art.dataset.want = art;
		E.art.classList.remove("img-failed");
		E.art.src = art;
	}

	const member = isMember() && Boolean(p?.active);
	E.controls.hidden = !member;
	E.tools.hidden = !member;
	E.seek.disabled = !member || !current || current.isStream || !current.isSeekable;
	const voting = !isManager() && Boolean(p?.voteSkip);
	E.next.setAttribute("aria-label", voting ? `Vote to skip${p.voteSkip ? ` (${p.voteSkip.votes} of ${p.voteSkip.needed})` : ""}` : "Next song");
	E.next.title = voting ? "Vote to skip" : "Next";
	E.queue.hidden = !b.guildId;
	E.lyrics.hidden = !b.guildId;
	const autoplayOn = Boolean(p?.autoplayMode && p.autoplayMode !== "off");
	E.autoplay.classList.toggle("is-on", autoplayOn);
	E.autoplay.setAttribute("aria-label", `Autoplay: ${autoplayShort(p)}`);
	E.autoplay.title = autoplayOn ? `Autoplay: ${autoplayShort(p)}` : "Autoplay when the queue ends";
	const playing = Boolean(p?.playing && !p.paused);
	E.play.replaceChildren(icon(playing ? PAUSE_PATH : ICONS.play));
	E.play.setAttribute("aria-label", playing ? "Pause" : "Play");
	E.prev.disabled = !p?.hasPrevious;

	const mode = p?.repeatMode ?? "off";
	E.loop.setAttribute("aria-label", LOOP_TEXT[mode] ?? LOOP_TEXT.off);
	E.loop.title = LOOP_TEXT[mode] ?? LOOP_TEXT.off;
	E.loop.classList.toggle("is-on", mode !== "off");
	E.loopOne.hidden = mode !== "track";
	if (!b.volumeTimer && typeof p?.volume === "number") {
		E.volume.max = String(p.limits?.volume ?? 100);
		E.volume.value = String(Math.min(p.volume, Number(E.volume.max)));
		setFill(E.volume);
	}
	const muted = (p?.volume ?? 1) === 0;
	E.mutePath.setAttribute("d", muted ? MUTED_PATH : VOLUME_PATH);
	E.mute.setAttribute("aria-label", muted ? "Unmute the bot" : "Mute the bot");
	renderLike();
	tick();
}

function renderLike() {
	const track = b.player?.current;
	const likeable = Boolean(b.deps?.canLike() && track?.uri && /^https?:\/\//.test(track.uri));
	E.like.hidden = !likeable;
	if (!likeable) return;
	const liked = b.deps.isLiked(track);
	E.like.setAttribute("aria-pressed", String(liked));
	E.like.setAttribute("aria-label", liked ? `Unlike ${track.title}` : `Like ${track.title}`);
}

async function control(op, value) {
	if (!b.guildId) return false;
	try {
		const fetchedAt = Date.now();
		const player = await api(`/api/guilds/${b.guildId}/control`, { method: "POST", body: { op, value } });
		barUpdate(player, fetchedAt);
		b.deps.onPlayer(player, fetchedAt);
		return true;
	} catch (error) {
		reportError(error);
		return false;
	}
}

E.play.addEventListener("click", () => control(b.player?.paused ? "resume" : "pause"));
E.next.addEventListener("click", async () => {
	// Members vote when the server votes on skips.
	if (!isManager() && b.player?.voteSkip) {
		try {
			const result = await api(`/api/guilds/${b.guildId}/voteskip`, { method: "POST", body: {} });
			if (result.status === "skipped") toast("Enough votes: skipped.");
			else if (result.status === "voted") toast(`Vote counted: ${result.votes} of ${result.needed}.`);
			else if (result.status === "already") toast(`You already voted: ${result.votes} of ${result.needed}.`);
			else if (result.status === "not_listening") toast("Join the bot's voice channel in Discord to vote.", true);
		} catch (error) {
			reportError(error);
		}
		return;
	}
	control("skip");
});
E.queue.addEventListener("click", () => b.deps.openPanel(b.guildId, "queue"));
E.lyrics.addEventListener("click", () => b.deps.openPanel(b.guildId, "lyrics"));
E.mute.addEventListener("click", () => {
	const volume = b.player?.volume ?? 0;
	if (volume > 0) b.unmuteVolume = volume;
	control("volume", volume > 0 ? 0 : b.unmuteVolume || 100);
});
E.autoplay.addEventListener("click", (event) =>
	openAutoplayMenu(event, b.guildId, b.player, (player) => {
		barUpdate(player);
		b.deps.onPlayer(player, Date.now());
	}),
);
E.prev.addEventListener("click", () => control("previous"));
E.like.addEventListener("click", async () => {
	if (b.player?.current) await b.deps.toggleLike(b.player.current);
	renderLike();
});
E.loop.addEventListener("click", () => {
	const current = b.player?.repeatMode ?? "off";
	control("loop", LOOP_ORDER[(LOOP_ORDER.indexOf(current) + 1) % LOOP_ORDER.length]);
});
E.shuffle.addEventListener("click", async () => {
	if (await control("shuffle")) toast("Queue shuffled.");
});

E.seek.addEventListener("input", () => {
	b.seeking = true;
	setFill(E.seek);
	const duration = b.player?.current?.duration ?? 0;
	E.time.textContent = `${formatTime((Number(E.seek.value) / 1000) * duration)} / ${formatTime(duration)}`;
});
E.seek.addEventListener("change", async () => {
	const duration = b.player?.current?.duration ?? 0;
	await control("seek", Math.round((Number(E.seek.value) / 1000) * duration));
	b.seeking = false;
});

E.volume.addEventListener("input", () => {
	setFill(E.volume);
	clearTimeout(b.volumeTimer);
	b.volumeTimer = setTimeout(async () => {
		await control("volume", Number(E.volume.value));
		b.volumeTimer = null;
	}, 250);
});

// ---------------------------------------------------------------- pop-out window (Document Picture-in-Picture)

E.pop.addEventListener("click", async () => {
	if (b.pip) {
		b.pip.close();
		return;
	}
	try {
		const pip = await window.documentPictureInPicture.requestWindow({ width: 420, height: 132 });
		for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
			const copy = pip.document.createElement("link");
			copy.rel = "stylesheet";
			copy.href = link.href;
			pip.document.head.append(copy);
		}
		pip.document.title = "Destiny Music";
		pip.document.body.classList.add("pip-body");
		const home = bar.parentElement;
		const next = bar.nextSibling;
		bar.classList.add("in-pip");
		pip.document.body.append(bar);
		b.pip = pip;
		E.pop.setAttribute("aria-label", "Put the player back");
		pip.addEventListener("pagehide", () => {
			bar.classList.remove("in-pip");
			home.insertBefore(bar, next);
			b.pip = null;
			E.pop.setAttribute("aria-label", "Pop out the player");
			refresh();
		});
		refresh();
	} catch (error) {
		reportError(error);
	}
});
