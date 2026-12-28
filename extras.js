// Destiny Music: player extras: vote to skip (listeners), the custom equalizer (Premium),
// importing a playlist link, and the "Share now playing" card.
import { $, el, formatTime, reportError, safeImage, toast } from "/common.js";

/** Lavalink's 15 equalizer bands. */
const BANDS = ["25", "40", "63", "100", "160", "250", "400", "630", "1k", "1.6k", "2.5k", "4k", "6.3k", "10k", "16k"];
const GAIN_MIN = -0.25;
const GAIN_MAX = 1;
const EQ_PRESETS = {
	Flat: new Array(15).fill(0),
	"Bass lift": [0.3, 0.25, 0.2, 0.1, 0.05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
	Vocal: [-0.1, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2, 0.2, 0.15, 0.1, 0.05, 0, 0, 0],
	Bright: [0, 0, 0, 0, 0, 0, 0, 0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.25, 0.2],
};

let ctx = null;

/**
 * deps: { guildApi, getPlayer, applyPlayer, renderPlaylists, isListener, getSession }
 */
export function initExtras(deps) {
	ctx = deps;
	buildEqualizer();
}

// ---------------------------------------------------------------- per-render updates

export function renderExtras(p) {
	renderVote(p);
	renderEq(p);
	$("share-btn").hidden = !p.current;
	$("np-more").hidden = !p.current;
}

// ---------------------------------------------------------------- vote to skip

function renderVote(p) {
	const button = $("vote-skip");
	const vote = p.voteSkip;
	button.hidden = !vote || !ctx.isListener();
	if (!vote) return;
	$("vote-count").textContent = `${vote.votes} of ${vote.needed}`;
}

$("vote-skip").addEventListener("click", async (event) => {
	const button = event.currentTarget;
	button.disabled = true;
	try {
		const result = await ctx.guildApi("voteskip", { method: "POST", body: {} });
		if (result.status === "skipped") toast("Enough votes: skipped.");
		else if (result.status === "voted") toast(`Vote counted: ${result.votes} of ${result.needed}.`);
		else if (result.status === "already") toast(`You already voted: ${result.votes} of ${result.needed}.`);
		else if (result.status === "not_listening") toast("Join the bot's voice channel in Discord to vote.", true);
	} catch (error) {
		reportError(error);
	} finally {
		button.disabled = false;
	}
});

// ---------------------------------------------------------------- custom equalizer (Premium)

function buildEqualizer() {
	const sliders = $("eq-sliders");
	sliders.replaceChildren(
		...BANDS.map((label, band) =>
			el("label", { class: "eq-band" }, [
				el("input", {
					type: "range",
					min: String(GAIN_MIN),
					max: String(GAIN_MAX),
					step: "0.05",
					value: "0",
					"data-band": String(band),
					"aria-label": `${label} Hz`,
					"aria-valuetext": "flat",
				}),
				el("span", { text: label, "aria-hidden": "true" }),
			]),
		),
	);
	$("eq-presets").replaceChildren(
		...Object.keys(EQ_PRESETS).map((name) =>
			el("button", { type: "button", class: "key key-small key-quiet", onclick: () => applyBands(EQ_PRESETS[name], name) }, name),
		),
	);
	sliders.addEventListener("input", (event) => describeBand(event.target));
	sliders.addEventListener("change", () => applyBands(readBands(), null));
}

function describeBand(input) {
	const gain = Number(input.value);
	input.setAttribute("aria-valuetext", gain === 0 ? "flat" : `${gain > 0 ? "plus" : "minus"} ${Math.abs(gain)}`);
}

function readBands() {
	return [...$("eq-sliders").querySelectorAll("input")].map((input) => Number(input.value));
}

let eqDirty = false;

function renderEq(p) {
	$("eq-custom").classList.toggle("is-locked", !p.premium);
	if (eqDirty || $("eq-sliders").contains(document.activeElement)) return;
	const inputs = $("eq-sliders").querySelectorAll("input");
	(p.eqBands ?? []).forEach((gain, band) => {
		if (inputs[band]) {
			inputs[band].value = String(gain);
			describeBand(inputs[band]);
		}
	});
}

async function applyBands(bands, name) {
	const p = ctx.getPlayer();
	if (!p?.premium) {
		toast("The custom equalizer is a Premium feature. Redeem a code in Server settings.", true);
		return;
	}
	if (!p.active) {
		toast("Start the music first, then shape the sound.", true);
		return;
	}
	eqDirty = true;
	try {
		ctx.applyPlayer(await ctx.guildApi("customeq", { method: "POST", body: { bands } }));
		if (name) toast(`Equalizer: ${name}.`);
	} catch (error) {
		reportError(error);
	} finally {
		eqDirty = false;
		renderEq(ctx.getPlayer());
	}
}

// ---------------------------------------------------------------- import a playlist link

$("import-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const url = $("import-url").value.trim();
	const name = $("import-name").value.trim();
	if (!url) return;
	const button = event.currentTarget.querySelector("button[type=submit]");
	button.disabled = true;
	button.textContent = "Importing…";
	try {
		const view = await ctx.guildApi("playlist", { method: "POST", body: { op: "import", name, url } });
		ctx.renderPlaylists(view);
		const info = view.imported;
		const skipped = info.total - info.songs;
		const cut = skipped > 0 ? ` ${skipped} skipped (repeats, live streams or over the ${info.cap}-song limit${info.cap < 1000 ? " on the free plan" : ""}).` : "";
		toast(info.addedTo ? `Added ${info.songs} songs to ${info.name}.${cut}` : `Made ${info.name} from the link (${info.songs} songs).${cut}`);
		$("import-url").value = "";
		$("import-name").value = "";
	} catch (error) {
		reportError(error);
	} finally {
		button.disabled = false;
		button.textContent = "Import";
	}
});

// ---------------------------------------------------------------- share now playing

$("share-btn").addEventListener("click", () => openShare().catch(reportError));
$("share-close").addEventListener("click", () => $("share-dialog").close());

let shareBlob = null;

async function openShare() {
	const p = ctx.getPlayer();
	if (!p?.current) return;
	const canvas = await drawCard(p);
	const dialog = $("share-dialog");
	const preview = $("share-preview");
	shareBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
	if (preview.dataset.url) URL.revokeObjectURL(preview.dataset.url);
	const url = URL.createObjectURL(shareBlob);
	preview.dataset.url = url;
	preview.src = url;
	const fileName = `${p.current.title.replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 60).trim() || "now-playing"}.png`;
	$("share-download").href = url;
	$("share-download").download = fileName;
	const file = new File([shareBlob], fileName, { type: "image/png" });
	const shareButton = $("share-native");
	shareButton.hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
	shareButton.onclick = () => navigator.share({ files: [file], title: p.current.title, text: shareText(p) }).catch(() => undefined);
	const link = safeLink(p.current.uri);
	$("share-copy").hidden = !link;
	$("share-copy").onclick = async () => {
		await navigator.clipboard.writeText(`${shareText(p)} ${link}`).catch(() => undefined);
		toast("Copied the song and its link.");
	};
	dialog.showModal();
}

const safeLink = (uri) => (typeof uri === "string" && /^https:\/\//.test(uri) ? uri : null);
const shareText = (p) => `Listening to ${p.current.title}${p.current.author ? ` by ${p.current.author}` : ""} in ${p.guild.name}`;

function loadArt(url) {
	return new Promise((resolve) => {
		if (!url) return resolve(null);
		const img = new Image();
		// Only CORS-enabled artwork can be drawn without blocking the export; others fall back to a plain tile.
		img.crossOrigin = "anonymous";
		img.referrerPolicy = "no-referrer";
		img.onload = () => resolve(img);
		img.onerror = () => resolve(null);
		img.src = url;
		setTimeout(() => resolve(null), 4000);
	});
}

function wrap(g, text, maxWidth, maxLines) {
	const words = text.split(/\s+/);
	const lines = [];
	let line = "";
	for (const word of words) {
		const test = line ? `${line} ${word}` : word;
		if (g.measureText(test).width <= maxWidth) line = test;
		else {
			if (line) lines.push(line);
			line = word;
			if (lines.length === maxLines) break;
		}
	}
	if (lines.length < maxLines && line) lines.push(line);
	if (lines.length === maxLines && words.join(" ") !== lines.join(" ")) {
		let last = lines[maxLines - 1];
		while (last.length && g.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
		lines[maxLines - 1] = `${last}…`;
	}
	return lines;
}

async function drawCard(p) {
	const W = 1200;
	const H = 630;
	const canvas = document.createElement("canvas");
	canvas.width = W;
	canvas.height = H;
	const g = canvas.getContext("2d");
	await document.fonts.ready;

	const bg = g.createLinearGradient(0, 0, W, H);
	bg.addColorStop(0, "#1a1030");
	bg.addColorStop(0.55, "#2a1f3d");
	bg.addColorStop(1, "#3b1f2b");
	g.fillStyle = bg;
	g.fillRect(0, 0, W, H);
	const glow = g.createRadialGradient(W * 0.85, H * 0.1, 10, W * 0.85, H * 0.1, 520);
	glow.addColorStop(0, "rgba(255, 181, 71, 0.35)");
	glow.addColorStop(1, "rgba(255, 181, 71, 0)");
	g.fillStyle = glow;
	g.fillRect(0, 0, W, H);

	const art = await loadArt(safeImage(p.current.artworkUrl));
	const size = 400;
	const x = 80;
	const y = (H - size) / 2;
	g.save();
	g.beginPath();
	g.roundRect(x, y, size, size, 28);
	g.clip();
	if (art) {
		const scale = Math.max(size / art.width, size / art.height);
		const w = art.width * scale;
		const h = art.height * scale;
		g.drawImage(art, x + (size - w) / 2, y + (size - h) / 2, w, h);
	} else {
		const tile = g.createLinearGradient(x, y, x + size, y + size);
		tile.addColorStop(0, "#ffb547");
		tile.addColorStop(1, "#c94f7c");
		g.fillStyle = tile;
		g.fillRect(x, y, size, size);
		g.fillStyle = "rgba(26, 16, 48, 0.85)";
		g.font = "700 150px 'Bricolage Grotesque', system-ui, sans-serif";
		g.textAlign = "center";
		g.textBaseline = "middle";
		g.fillText("♪", x + size / 2, y + size / 2);
	}
	g.restore();

	const tx = x + size + 64;
	const maxWidth = W - tx - 80;
	g.textAlign = "left";
	g.textBaseline = "alphabetic";
	g.fillStyle = "#ffb547";
	g.font = "700 28px 'Atkinson Hyperlegible', system-ui, sans-serif";
	g.fillText(p.paused ? "Paused in" : "Now playing in", tx, 170);
	g.fillStyle = "rgba(236, 226, 255, 0.75)";
	g.fillText(wrap(g, p.guild.name, maxWidth, 1)[0] ?? "", tx, 210);

	g.fillStyle = "#f6f0e6";
	g.font = "800 64px 'Bricolage Grotesque', system-ui, sans-serif";
	const titleLines = wrap(g, p.current.title, maxWidth, 3);
	titleLines.forEach((line, i) => g.fillText(line, tx, 300 + i * 72));
	const afterTitle = 300 + titleLines.length * 72;
	g.fillStyle = "rgba(236, 226, 255, 0.8)";
	g.font = "400 34px 'Atkinson Hyperlegible', system-ui, sans-serif";
	g.fillText(wrap(g, p.current.author ?? "", maxWidth, 1)[0] ?? "", tx, afterTitle + 10);

	if (!p.current.isStream && p.current.duration > 0) {
		const barY = H - 110;
		const fraction = Math.min(1, Math.max(0, p.position / p.current.duration));
		g.fillStyle = "rgba(255, 255, 255, 0.14)";
		g.beginPath();
		g.roundRect(tx, barY, maxWidth, 8, 4);
		g.fill();
		g.fillStyle = "#ffb547";
		g.beginPath();
		g.roundRect(tx, barY, Math.max(8, maxWidth * fraction), 8, 4);
		g.fill();
		g.fillStyle = "rgba(236, 226, 255, 0.7)";
		g.font = "400 24px 'Atkinson Hyperlegible', system-ui, sans-serif";
		g.fillText(formatTime(p.position), tx, barY + 44);
		g.textAlign = "right";
		g.fillText(formatTime(p.current.duration), tx + maxWidth, barY + 44);
	}

	g.textAlign = "right";
	g.fillStyle = "rgba(236, 226, 255, 0.55)";
	g.font = "700 22px 'Bricolage Grotesque', system-ui, sans-serif";
	g.fillText("Destiny Music", W - 40, 50);
	return canvas;
}
