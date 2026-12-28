// Destiny Music landing page: sign-in, the invite link, live numbers and the sneak-peek demos.

import { $, el, getJson, initSite, plural } from "/site.js";

/** Where someone was headed before signing in; the dashboard opens it afterwards. */
const AFTER_LOGIN_KEY = "destiny-after-login";
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const LOGIN_ERRORS = {
	denied: "Discord sign-in was cancelled.",
	state: "That sign-in link expired. Try again.",
	token: "Discord didn't accept the sign-in. The bot owner should check DISCORD_CLIENT_SECRET and the redirect URL.",
	profile: "Discord didn't send your profile. Try again in a moment.",
	network: "Couldn't reach Discord. Try again in a moment.",
	no_access: "Your Discord account isn't in a server that has the bot. Add the bot to a server first.",
	disabled: "Discord sign-in isn't set up on this bot yet.",
};

function rememberDestination() {
	if (/^#\/[\w/?=&%.-]*$/.test(location.hash)) sessionStorage.setItem(AFTER_LOGIN_KEY, location.hash);
}

function showLoginError() {
	const reason = new URLSearchParams(location.search).get("login_error");
	if (!reason) return;
	$("login-error").textContent = LOGIN_ERRORS[reason] ?? "Sign-in didn't work. Try again.";
	$("login-error").hidden = false;
	history.replaceState(null, "", location.pathname + location.hash);
}

function setLoginLinks(info, signedIn) {
	const links = document.querySelectorAll("main .js-login");
	if (signedIn) {
		for (const link of links) {
			link.href = "/";
			const label = link.querySelector(".js-login-label");
			if (label) label.textContent = "Open the dashboard";
			else link.textContent = "open the dashboard";
		}
		return;
	}
	if (!info.login.discord) {
		// No Discord sign-in on this bot: the owner password is the only way in.
		for (const link of links) {
			if (link.classList.contains("btn")) link.hidden = true;
			else link.replaceWith(document.createTextNode("log in on this page"));
		}
		$("password-form").hidden = !info.login.password;
	}
}

function showNumbers(info) {
	$("invite-missing").hidden = Boolean(info.invite);
	if (info.servers <= 0) return;
	$("live-text").textContent =
		info.playing > 0 ? `In ${plural(info.servers, "server")}, playing in ${info.playing.toLocaleString()} right now.` : `In ${plural(info.servers, "server")}.`;
	$("live").hidden = false;
	$("num-servers").textContent = info.servers.toLocaleString();
	$("num-songs").textContent = info.songsPlayed.toLocaleString();
	$("num-playing").textContent = info.playing.toLocaleString();
	$("numbers").hidden = false;
}

$("password-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = event.submitter;
	button.disabled = true;
	$("login-error").hidden = true;
	try {
		const response = await fetch("/api/login", {
			method: "POST",
			credentials: "same-origin",
			headers: { "content-type": "application/json", "x-destiny-dashboard": "1" },
			body: JSON.stringify({ password: $("password").value }),
		});
		const data = await response.json().catch(() => ({}));
		if (!response.ok) throw new Error(data.error ?? "Sign-in didn't work. Try again.");
		$("password").value = "";
		location.replace("/");
	} catch (error) {
		$("login-error").textContent = error.message;
		$("login-error").hidden = false;
		$("password").focus();
	} finally {
		button.disabled = false;
	}
});

// ---------------------------------------------------------------- sneak-peek tabs

const tabs = [...document.querySelectorAll(".peek-tabs [role=tab]")];

function selectTab(tab, focus = false) {
	for (const other of tabs) {
		const selected = other === tab;
		other.setAttribute("aria-selected", String(selected));
		other.tabIndex = selected ? 0 : -1;
		$(other.getAttribute("aria-controls")).hidden = !selected;
	}
	if (focus) tab.focus();
	if (tab.id !== "tab-lyrics") stopLyrics();
}

for (const tab of tabs) {
	tab.addEventListener("click", () => selectTab(tab));
	tab.addEventListener("keydown", (event) => {
		const index = tabs.indexOf(tab);
		const moves = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: tabs.length - 1 - index };
		if (!(event.key in moves)) return;
		event.preventDefault();
		selectTab(tabs[(index + moves[event.key] + tabs.length) % tabs.length], true);
	});
}

// ---------------------------------------------------------------- demo: paste a link

const formatTime = (ms) => {
	const total = Math.round(ms / 1000);
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const artistsOf = (song) => (song.artists ?? []).map((artist) => artist.name).join(", ");

function demoArt(url) {
	return url?.startsWith("https://")
		? el("img", { class: "demo-art", src: url, alt: "", width: "120", height: "120", referrerpolicy: "no-referrer" })
		: el("span", { class: "demo-art demo-art-empty", "aria-hidden": "true" });
}

function renderLink(data) {
	if (data.kind === "song") {
		const song = data.song;
		return el("article", { class: "demo-card" }, [
			demoArt(song.artwork),
			el("div", { class: "demo-info" }, [
				el("p", { class: "demo-source", text: data.matchedFrom ? `From ${data.source}, found on YouTube Music` : `From ${data.source}` }),
				el("p", { class: "demo-title", text: song.title }),
				el("p", { class: "demo-sub", text: [artistsOf(song), song.album?.name, song.durationMs ? formatTime(song.durationMs) : null].filter(Boolean).join(", ") }),
				el("p", { class: "hint", text: "In the dashboard: Play in Discord, or Play in browser with Premium." }),
			]),
		]);
	}
	if (data.kind === "list") {
		return el("article", { class: "demo-card demo-card-list" }, [
			demoArt(data.artwork),
			el("div", { class: "demo-info" }, [
				el("p", { class: "demo-source", text: `Playlist from ${data.source}` }),
				el("p", { class: "demo-title", text: data.title }),
				el("p", { class: "demo-sub", text: data.subtitle }),
				el(
					"ol",
					{ class: "demo-songs" },
					data.songs.map((song) => el("li", {}, [el("span", { text: song.title }), el("span", { class: "q-by", text: artistsOf(song) })])),
				),
			]),
		]);
	}
	return el("article", { class: "demo-card" }, [
		demoArt(data.artwork),
		el("div", { class: "demo-info" }, [
			el("p", { class: "demo-source", text: `From ${data.source}` }),
			el("p", { class: "demo-title", text: data.title ?? data.link }),
			el("p", { class: "demo-sub", text: data.author ?? "Destiny opens this link when it plays." }),
		]),
	]);
}

async function readDemoLink(link) {
	const result = $("demo-link-result");
	const button = $("demo-link-form").querySelector("[type=submit]");
	button.disabled = true;
	result.replaceChildren(el("p", { class: "hint", text: "Reading the link…" }));
	try {
		const data = await getJson(`/api/public/link?u=${encodeURIComponent(link)}`);
		result.replaceChildren(renderLink(data));
	} catch (error) {
		result.replaceChildren(el("p", { class: "notice", text: error.message }));
	} finally {
		button.disabled = false;
	}
}

$("demo-link-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const link = $("demo-link").value.trim();
	if (link) readDemoLink(link);
});
$("demo-link").addEventListener("paste", () => setTimeout(() => $("demo-link-form").requestSubmit()));
for (const chip of document.querySelectorAll("#demo-link-form [data-link]")) {
	chip.addEventListener("click", () => {
		$("demo-link").value = chip.dataset.link;
		readDemoLink(chip.dataset.link);
	});
}

// ---------------------------------------------------------------- demo: autoplay modes

const MODES = [
	{
		id: "similar",
		label: "Similar songs",
		explain: "Songs like the last one. Every few picks it starts from a song someone in the voice channel liked.",
		songs: [
			["Glass Harbor", "Aurora Vale"],
			["Low Tide Radio", "Mira Sol"],
			["Static Bloom", "Neon Fields"],
			["Afterglow Avenue", "Kite Club"],
		],
	},
	{
		id: "artist",
		label: "Same artist",
		explain: "More from Aurora Vale: top songs first, then a mix of the rest.",
		songs: [
			["Glass Harbor", "Aurora Vale"],
			["Paper Moons", "Aurora Vale"],
			["Northern Wire", "Aurora Vale"],
			["Velvet Hours", "Aurora Vale"],
		],
	},
	{
		id: "discover",
		label: "Discover new",
		explain: "Like Similar songs, but only songs and artists this server has never played.",
		songs: [
			["Coastline Memory", "Juniper Ray"],
			["Satellite Hearts", "Odd Weather"],
			["Lanterns", "Polar Bloom"],
			["Quiet Engines", "Marlow Lane"],
		],
	},
	{
		id: "chill",
		label: "Mood: Chill",
		explain: "A Chill playlist from YouTube Music. Pick from 11 moods, from Focus to Workout.",
		songs: [
			["Slow Orbit", "Nova Lights"],
			["Sunday Window", "Pale Harbor"],
			["Drift", "Cloud Atlas Kids"],
			["Soft Focus", "Lumen"],
		],
	},
	{
		id: "workout",
		label: "Mood: Workout",
		explain: "A Workout playlist: faster, louder, and still skipping what people skipped.",
		songs: [
			["Run The Grid", "Voltline"],
			["Heartbeat Sprint", "Red Arcade"],
			["Overdrive", "Kinetic"],
			["Final Lap", "Pulsewave"],
		],
	},
];

const MINI_COLORS = ["mini-a", "mini-b", "mini-c", "mini-d"];

function showMode(mode) {
	for (const button of $("mode-row").children) {
		const on = button.dataset.mode === mode.id;
		button.setAttribute("aria-checked", String(on));
		button.tabIndex = on ? 0 : -1;
	}
	$("mode-explain").textContent = mode.explain;
	const queue = $("mode-queue");
	queue.replaceChildren(
		...mode.songs.map(([title, artist], index) =>
			el("li", { class: reducedMotion ? null : "demo-in" }, [
				el("span", { class: `mini ${MINI_COLORS[index % MINI_COLORS.length]}` }),
				el("span", { class: "q-text" }, [el("span", { class: "q-title", text: title }), el("span", { class: "q-by", text: artist })]),
				el("span", { class: "pill pill-auto", text: "Autoplay" }),
			]),
		),
	);
}

for (const mode of MODES) {
	$("mode-row").append(
		el("button", { type: "button", role: "radio", class: "chip", "data-mode": mode.id, "aria-checked": "false", onclick: () => showMode(mode) }, mode.label),
	);
}
$("mode-row").addEventListener("keydown", (event) => {
	if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
	event.preventDefault();
	const buttons = [...$("mode-row").children];
	const index = buttons.findIndex((button) => button.getAttribute("aria-checked") === "true");
	const next = (index + (event.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length;
	showMode(MODES[next]);
	buttons[next].focus();
});
showMode(MODES[0]);

// ---------------------------------------------------------------- demo: synced lyrics

let lyricsTimer = null;

function stopLyrics() {
	clearInterval(lyricsTimer);
	lyricsTimer = null;
	$("lyrics-play").textContent = "Play the sample";
}

$("lyrics-play").addEventListener("click", () => {
	if (lyricsTimer) {
		stopLyrics();
		return;
	}
	const lines = [...$("lyrics-lines").children];
	let index = 0;
	const step = () => {
		lines.forEach((line, at) => {
			line.classList.toggle("is-now", at === index);
			line.classList.toggle("is-past", at < index);
		});
		index++;
		if (index > lines.length) {
			stopLyrics();
			for (const line of lines) line.classList.remove("is-now", "is-past");
		}
	};
	step();
	lyricsTimer = setInterval(step, 1800);
	$("lyrics-play").textContent = "Stop";
});

// ---------------------------------------------------------------- start

rememberDestination();
showLoginError();
initSite().then(({ info, signedIn }) => {
	setLoginLinks(info, signedIn);
	showNumbers(info);
});
