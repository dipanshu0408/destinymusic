// Destiny Music: the Home feed. Listen again and Mixed for you come from your own listening, Quick picks
// from a radio of your latest song, then artists you follow, your Recap, and YouTube Music's own
// shelves (song mixes, trending, new releases). Signed-out and password sessions get the catalog shelves.
import { $, api, el } from "/common.js";
import {
	mountTarget,
	musicCard,
	quickGrid,
	radioSongs,
	renderShelves,
	shelfSection,
	songCard,
	startRadio,
	videoIdOf,
} from "/catalog.js";

const h = { deps: null, seq: 0 };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** deps: { session() } */
export function initHome(deps) {
	h.deps = deps;
}

const mainArtist = (author) =>
	(author ?? "")
		.replace(/ - Topic$/i, "")
		.split(/,|&| feat\.? | ft\.? | x | and /i)[0]
		.trim();

/** Recent songs, newest first, each once. */
function listenAgain(history) {
	const seen = new Set();
	const songs = [];
	for (const row of history) {
		if (!row.uri || seen.has(row.uri)) continue;
		seen.add(row.uri);
		songs.push({ uri: row.uri, title: row.title, author: row.author, artworkUrl: row.artworkUrl, duration: row.duration });
		if (songs.length === 12) break;
	}
	return songs;
}

/** One mix per artist you play most, seeded by your most played song of theirs. */
function mixes(history) {
	const byArtist = new Map();
	for (const row of history) {
		const name = mainArtist(row.author);
		if (!name || !row.uri) continue;
		const entry = byArtist.get(name.toLowerCase()) ?? { name, plays: 0, songs: new Map() };
		entry.plays++;
		const song = entry.songs.get(row.uri) ?? { row, plays: 0 };
		song.plays++;
		entry.songs.set(row.uri, song);
		byArtist.set(name.toLowerCase(), entry);
	}
	return [...byArtist.values()]
		.sort((a, b) => b.plays - a.plays)
		.slice(0, 6)
		.map((entry) => {
			const seed = [...entry.songs.values()].sort((a, b) => b.plays - a.plays)[0].row;
			return { name: entry.name, seed: { uri: seed.uri, title: seed.title, author: seed.author, artworkUrl: seed.artworkUrl } };
		});
}

function recapCard(history) {
	const now = new Date();
	const thisMonth = history.filter((row) => {
		const played = new Date(row.playedAt);
		return played.getFullYear() === now.getFullYear() && played.getMonth() === now.getMonth();
	});
	if (!thisMonth.length) return null;
	return shelfSection(
		null,
		el("a", { class: "recap-banner", href: "#/recap" }, [
			el("span", { class: "recap-banner-kicker", text: "Destiny Recap" }),
			el("span", { class: "recap-banner-title", text: `Your ${MONTHS[now.getMonth()]} so far` }),
			el("span", { class: "recap-banner-sub", text: "Top songs, artists and how much you listened" }),
		]),
	);
}

export async function renderHome() {
	const seq = ++h.seq;
	const feed = $("home-feed");
	mountTarget($("home-view"));
	const user = h.deps.session()?.user;
	if (!feed.childElementCount) feed.replaceChildren(el("p", { class: "muted loading-line", text: "Loading your music…" }));

	const [history, following, catalog, explore] = await Promise.all([
		user ? api("/api/me/history").catch(() => []) : [],
		user ? api("/api/music/following").catch(() => ({ artists: [] })) : { artists: [] },
		api("/api/music/home").catch(() => ({ shelves: [] })),
		api("/api/music/explore").catch(() => ({ shelves: [] })),
	]);
	if (seq !== h.seq) return;

	const moods = explore.shelves.find((shelf) => shelf.moods.length)?.moods ?? [];
	$("home-chips").replaceChildren(
		...moods.slice(0, 10).map((mood) => el("a", { class: "chip", href: `#/mood/${encodeURIComponent(mood.params)}`, text: mood.title })),
	);

	const sections = [];
	const again = listenAgain(history);
	if (again.length) sections.push(shelfSection("Listen again", el("ul", { class: "shelf" }, again.map((song) => songCard(song)))));

	// Quick picks: a radio of what you played last; until then, YouTube Music's song mixes.
	let quick = [];
	const latest = history.find((row) => row.uri && videoIdOf(row.uri));
	if (latest) {
		quick = await radioSongs({ videoId: videoIdOf(latest.uri) }).catch(() => []);
		quick = quick.filter((song) => song.uri !== latest.uri).slice(0, 16);
	}
	if (seq !== h.seq) return;
	if (quick.length) sections.push(shelfSection("Quick picks", quickGrid(quick)));

	const mixList = mixes(history);
	if (mixList.length) {
		sections.push(
			shelfSection(
				"Mixed for you",
				el(
					"ul",
					{ class: "shelf" },
					mixList.map((mix) =>
						songCard(
							{ ...mix.seed, title: `${mix.name} Mix` },
							{ subtitle: `${mix.name} and more, from ${mix.seed.title}`, onplay: () => startRadio(mix.seed) },
						),
					),
				),
			),
		);
	}

	if (following.artists.length) {
		sections.push(
			shelfSection(
				"From artists you follow",
				el(
					"ul",
					{ class: "shelf" },
					following.artists.map((artist) => musicCard({ kind: "artist", id: artist.id, title: artist.name, subtitle: "Artist", artwork: artist.artwork })),
				),
			),
		);
	}

	const recap = recapCard(history);
	if (recap) sections.push(recap);

	const shelves = catalog.shelves.filter((shelf) => !(quick.length && shelf.title === "Song mixes"));
	sections.push(...renderShelves(shelves));

	if (!sections.length) {
		sections.push(el("p", { class: "muted", text: "Play some songs, or search for something above, and your music will show up here." }));
	}
	feed.replaceChildren(...sections);
}
