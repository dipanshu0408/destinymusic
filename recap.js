// Destiny Recap: a month of listening, for you (across your servers) or for one server, with a picture
// to share. #/recap is yours; #/recap/<server id> is a server's.
import { $, api, el, formatDuration, reportError, safeImage, toast } from "/common.js";
import { songMenuButton } from "/playlists.js";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

const r = { deps: null, guildId: null, view: null, seq: 0 };

/** deps: { session(), guilds() } */
export function initRecap(deps) {
	r.deps = deps;
}

const monthLabel = (month) => {
	const [year, mon] = month.split("-").map(Number);
	return `${MONTHS[mon - 1]} ${year}`;
};
const hourLabel = (hour) => new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric" });
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const minutes = (ms) => Math.round(ms / 60_000);

function scopeChips() {
	const user = r.deps.session()?.user;
	const guilds = r.deps.guilds() ?? [];
	const chips = [];
	if (user) chips.push({ href: "#/recap", label: "You", selected: !r.guildId });
	for (const guild of guilds) chips.push({ href: `#/recap/${guild.id}`, label: guild.name, selected: r.guildId === guild.id });
	$("rc-scope").replaceChildren(
		...chips.map((chip) => el("a", { class: "chip", href: chip.href, "aria-current": chip.selected ? "page" : null, text: chip.label })),
	);
}

export async function openRecap(guildId, month = null) {
	const user = r.deps.session()?.user;
	if (!guildId && !user) {
		const first = r.deps.guilds()?.[0]?.id;
		if (first) {
			location.hash = `#/recap/${first}`;
			return;
		}
	}
	r.guildId = guildId;
	const seq = ++r.seq;
	scopeChips();
	const guild = (r.deps.guilds() ?? []).find((g) => g.id === guildId);
	$("rc-title").textContent = guildId ? `${guild?.name ?? "Server"} Recap` : "Your Destiny Recap";
	$("rc-body").replaceChildren(el("p", { class: "muted loading-line", text: "Adding it all up…" }));
	try {
		const query = month ? `?month=${month}` : "";
		const view = await api(guildId ? `/api/guilds/${guildId}/recap${query}` : `/api/me/recap${query}`);
		if (seq !== r.seq) return;
		r.view = view;
		render(view, guild?.name ?? null);
	} catch (error) {
		if (seq !== r.seq) return;
		r.view = null;
		$("rc-body").replaceChildren(el("p", { class: "form-error", text: error.message }));
	}
}

function render(view, guildName) {
	const months = view.months.includes(view.month) ? view.months : [view.month, ...view.months];
	$("rc-month").replaceChildren(...months.map((month) => el("option", { value: month, selected: month === view.month || null, text: monthLabel(month) })));
	$("rc-sub").textContent = view.plays
		? `${monthLabel(view.month)}${guildName ? ` in ${guildName}` : ", across your servers"}`
		: `${monthLabel(view.month)}: nothing played yet.`;
	$("rc-share").disabled = !view.plays;
	if (!view.plays) {
		$("rc-body").replaceChildren(
			el("p", { class: "muted", text: view.scope === "user" ? "Songs you add or request show up in your Recap." : "Songs played in this server show up here." }),
		);
		return;
	}
	const cards = [];
	const change =
		view.change === null ? null : view.change >= 0 ? `${view.change}% more than the month before` : `${Math.abs(view.change)}% less than the month before`;
	cards.push(
		el("section", { class: "rc-card rc-hero" }, [
			el("p", { class: "rc-kicker", text: "Minutes of music" }),
			el("p", { class: "rc-big", text: minutes(view.listenedMs).toLocaleString() }),
			el("p", {
				class: "rc-line",
				text: `${plural(view.plays, "song")} played, ${plural(view.songs, "different song")} by ${plural(view.artists, "artist")} on ${plural(view.days, "day")}.`,
			}),
			change ? el("p", { class: "rc-change", text: change }) : null,
		]),
	);
	const topSong = view.topSongs[0];
	if (topSong) {
		const art = safeImage(topSong.artworkUrl);
		cards.push(
			el("section", { class: "rc-card rc-top-song" }, [
				art ? el("img", { class: "rc-art", src: art, alt: "" }) : null,
				el("div", {}, [
					el("p", { class: "rc-kicker", text: view.scope === "user" ? "Your song of the month" : "Song of the month" }),
					el("p", { class: "rc-song", text: topSong.title }),
					el("p", { class: "rc-line", text: `${topSong.author}, played ${plural(topSong.plays, "time")}` }),
				]),
			]),
		);
	}
	cards.push(
		el("section", { class: "rc-card" }, [
			el("h2", { text: "Top songs" }),
			el(
				"ol",
				{ class: "rc-list" },
				view.topSongs.map((song) => {
					const art = safeImage(song.artworkUrl);
					return el("li", {}, [
						art ? el("img", { class: "row-art", src: art, alt: "", loading: "lazy" }) : el("span", { class: "row-art" }),
						el("div", { class: "row-text" }, [el("span", { class: "row-title", text: song.title }), el("span", { class: "row-sub", text: `${song.author}, ${plural(song.plays, "play")}` })]),
						song.uri ? songMenuButton(song) : null,
					]);
				}),
			),
		]),
	);
	cards.push(
		el("section", { class: "rc-card" }, [
			el("h2", { text: "Top artists" }),
			el(
				"ol",
				{ class: "rc-list" },
				view.topArtists.map((artist) =>
					el("li", {}, [
						el("span", { class: "rc-rank" }),
						el("div", { class: "row-text" }, [el("span", { class: "row-title", text: artist.name }), el("span", { class: "row-sub", text: plural(artist.plays, "play") })]),
					]),
				),
			),
		]),
	);
	const people = view.scope === "guild" ? view.topListeners : view.topServers.map((server) => ({ name: server.name ?? "A server the bot left", plays: server.plays }));
	const facts = [];
	if (view.busiestWeekday !== null) facts.push(`Busiest on ${WEEKDAYS[view.busiestWeekday]}`);
	if (view.busiestHour !== null) facts.push(`Most music around ${hourLabel(view.busiestHour)}`);
	facts.push(`About ${formatDuration(view.listenedMs / Math.max(1, view.days))} a day on days with music`);
	cards.push(
		el("section", { class: "rc-card" }, [
			el("h2", { text: view.scope === "guild" ? "Top listeners" : "Where you listened" }),
			el(
				"ol",
				{ class: "rc-list" },
				people.map((person) =>
					el("li", {}, [
						el("span", { class: "rc-rank" }),
						el("div", { class: "row-text" }, [el("span", { class: "row-title", text: person.name }), el("span", { class: "row-sub", text: plural(person.plays, "song") })]),
					]),
				),
			),
			el("ul", { class: "rc-facts" }, facts.map((fact) => el("li", { text: fact }))),
		]),
	);
	$("rc-body").replaceChildren(...cards);
}

$("rc-month").addEventListener("change", (event) => openRecap(r.guildId, event.target.value));

// ---------------------------------------------------------------- share picture

function loadArt(url) {
	return new Promise((resolve) => {
		const src = safeImage(url);
		if (!src) return resolve(null);
		const img = new Image();
		img.crossOrigin = "anonymous";
		img.referrerPolicy = "no-referrer";
		img.onload = () => resolve(img);
		img.onerror = () => resolve(null);
		img.src = src;
	});
}

function fitText(ctx, text, maxWidth) {
	if (ctx.measureText(text).width <= maxWidth) return text;
	let cut = text;
	while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
	return `${cut.trimEnd()}…`;
}

async function shareImage() {
	const view = r.view;
	if (!view?.plays) return;
	const canvas = document.createElement("canvas");
	canvas.width = 1080;
	canvas.height = 1350;
	const ctx = canvas.getContext("2d");
	const gradient = ctx.createLinearGradient(0, 0, 1080, 1350);
	gradient.addColorStop(0, "#241238");
	gradient.addColorStop(1, "#110c18");
	ctx.fillStyle = gradient;
	ctx.fillRect(0, 0, 1080, 1350);
	ctx.fillStyle = "#f5a524";
	ctx.fillRect(80, 96, 120, 10);
	const display = getComputedStyle(document.body).getPropertyValue("--font-display").trim() || "sans-serif";
	const body = getComputedStyle(document.body).fontFamily || "sans-serif";
	ctx.fillStyle = "#ffffff";
	ctx.font = `800 64px ${display}`;
	ctx.fillText(fitText(ctx, $("rc-title").textContent, 920), 80, 200);
	ctx.fillStyle = "#c9bedb";
	ctx.font = `400 36px ${body}`;
	ctx.fillText(fitText(ctx, $("rc-sub").textContent, 920), 80, 256);

	ctx.fillStyle = "#f5a524";
	ctx.font = `800 170px ${display}`;
	ctx.fillText(minutes(view.listenedMs).toLocaleString(), 80, 470);
	ctx.fillStyle = "#ffffff";
	ctx.font = `700 40px ${body}`;
	ctx.fillText("minutes of music", 80, 530);
	ctx.fillStyle = "#c9bedb";
	ctx.font = `400 32px ${body}`;
	ctx.fillText(fitText(ctx, `${plural(view.plays, "song")} • ${plural(view.artists, "artist")} • ${plural(view.days, "day")}`, 920), 80, 582);

	const top = view.topSongs[0];
	const art = top ? await loadArt(top.artworkUrl) : null;
	let y = 680;
	if (top) {
		if (art) ctx.drawImage(art, 80, y, 220, 220);
		else {
			ctx.fillStyle = "#2f2244";
			ctx.fillRect(80, y, 220, 220);
		}
		ctx.fillStyle = "#c9bedb";
		ctx.font = `400 30px ${body}`;
		ctx.fillText("Song of the month", 340, y + 60);
		ctx.fillStyle = "#ffffff";
		ctx.font = `800 52px ${display}`;
		ctx.fillText(fitText(ctx, top.title, 660), 340, y + 130);
		ctx.fillStyle = "#c9bedb";
		ctx.font = `400 32px ${body}`;
		ctx.fillText(fitText(ctx, top.author, 660), 340, y + 180);
		y += 300;
	}
	ctx.fillStyle = "#ffffff";
	ctx.font = `700 36px ${body}`;
	ctx.fillText("Top artists", 80, y);
	ctx.font = `400 34px ${body}`;
	view.topArtists.slice(0, 4).forEach((artist, index) => {
		ctx.fillStyle = "#f5a524";
		ctx.fillText(String(index + 1), 80, y + 62 + index * 56);
		ctx.fillStyle = "#ffffff";
		ctx.fillText(fitText(ctx, artist.name, 860), 130, y + 62 + index * 56);
	});
	ctx.fillStyle = "#8f84a6";
	ctx.font = `400 28px ${body}`;
	ctx.fillText("Destiny Music", 80, 1290);

	const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
	if (!blob) throw new Error("The picture couldn't be made.");
	const file = new File([blob], `destiny-recap-${view.month}.png`, { type: "image/png" });
	if (navigator.canShare?.({ files: [file] })) {
		await navigator.share({ files: [file], title: $("rc-title").textContent }).catch(() => {});
		return;
	}
	const link = el("a", { href: URL.createObjectURL(blob), download: file.name });
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
	toast("Saved your Recap picture.");
}

$("rc-share").addEventListener("click", () => shareImage().catch(reportError));
