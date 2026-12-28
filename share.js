// A shared playlist's public page (/p/<share code>): its songs, Play in my server, and the /import command.
import { $, el, getJson, initSite, plural } from "/site.js";

const code = decodeURIComponent(location.pathname.split("/")[2] ?? "").toUpperCase();

const clock = (ms) => {
	const total = Math.round(ms / 1000);
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = String(total % 60).padStart(2, "0");
	return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};

/** Only pictures from https addresses: the page never loads anything else. */
const safeImage = (url) => (typeof url === "string" && url.startsWith("https://") ? url : null);

async function post(path, body) {
	const response = await fetch(path, {
		method: "POST",
		credentials: "same-origin",
		headers: { "content-type": "application/json", "x-destiny-dashboard": "1" },
		body: JSON.stringify(body),
	});
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`);
	return data;
}

function renderSongs(playlist) {
	$("share-songs").replaceChildren(
		...playlist.songs.map((song) => {
			const art = safeImage(song.artworkUrl);
			return el("li", { class: "share-song" }, [
				art ? el("img", { src: art, alt: "", loading: "lazy", width: "48", height: "48", referrerpolicy: "no-referrer" }) : el("span", { class: "share-art-empty" }),
				el("span", { class: "share-song-text" }, [el("span", { class: "share-song-title", text: song.title }), el("span", { class: "share-song-by", text: song.author })]),
				el("span", { class: "share-song-time", text: song.isStream ? "live" : clock(song.duration) }),
			]);
		}),
	);
	const more = playlist.total - playlist.songs.length;
	$("share-more").hidden = more <= 0;
	$("share-more").textContent = more > 0 ? `And ${plural(more, "more song")}.` : "";
	$("share-list").hidden = false;

	const covers = [...new Set(playlist.songs.map((song) => safeImage(song.artworkUrl)).filter(Boolean))].slice(0, 4);
	$("share-covers").replaceChildren(...covers.map((src) => el("img", { src, alt: "", referrerpolicy: "no-referrer" })));
}

async function renderPlay(signedIn) {
	$("share-signed-out").hidden = signedIn;
	$("share-signed-in").hidden = !signedIn;
	if (!signedIn) return;
	const guilds = await getJson("/api/guilds").catch(() => []);
	const select = $("share-guild");
	if (!guilds.length) {
		$("share-signed-in").replaceChildren(el("p", { text: "Destiny Music isn't in any of your servers yet." }));
		return;
	}
	select.replaceChildren(...guilds.map((guild) => el("option", { value: guild.id, text: guild.name })));
	$("share-go").addEventListener("click", async () => {
		const button = $("share-go");
		button.disabled = true;
		$("share-result").textContent = "Starting the music…";
		try {
			await post(`/api/guilds/${encodeURIComponent(select.value)}/playlist`, { op: "playShared", name: code });
			$("share-result").textContent = `Playing in ${select.selectedOptions[0]?.textContent ?? "your server"}.`;
		} catch (error) {
			$("share-result").textContent = error.message;
		} finally {
			button.disabled = false;
		}
	});
}

async function start() {
	const site = await initSite().catch(() => ({ signedIn: false }));
	let playlist;
	try {
		playlist = await getJson(`/api/public/playlist?code=${encodeURIComponent(code)}`);
	} catch (error) {
		$("share-title").textContent = "This share link doesn't work";
		$("share-sub").textContent = error.message;
		return;
	}
	document.title = `${playlist.name} · Destiny Music`;
	$("share-title").textContent = playlist.name;
	$("share-sub").textContent = [playlist.by && `By ${playlist.by}`, plural(playlist.total, "song"), clock(playlist.songs.reduce((sum, song) => sum + (song.isStream ? 0 : song.duration), 0))]
		.filter(Boolean)
		.join(" · ");
	$("share-command").value = `/import ${playlist.code}`;
	$("share-copy").addEventListener("click", async () => {
		await navigator.clipboard?.writeText($("share-command").value).catch(() => undefined);
		$("share-copy").textContent = "Copied";
		setTimeout(() => {
			$("share-copy").textContent = "Copy";
		}, 2000);
	});
	$("share-actions").hidden = false;
	renderSongs(playlist);
	await renderPlay(site.signedIn);
}

start();
