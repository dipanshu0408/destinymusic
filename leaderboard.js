// Public leaderboard: the people who play the most music with the bot, across every server.
import { $, el, getJson, plural } from "/site.js";

const state = { range: "7d", page: 1, pages: 1 };
const MEDALS = ["🥇", "🥈", "🥉"];

const hours = (ms) => {
	const h = ms / 3_600_000;
	return `${h >= 10 ? Math.round(h) : h.toFixed(1)} h`;
};

function initial(name) {
	return [...name.trim()][0]?.toUpperCase() ?? "?";
}

function row(entry) {
	return el("li", { class: "lb-row" }, [
		el("span", { class: "lb-rank", text: `#${entry.rank}` }),
		el("span", { class: "lb-face", text: initial(entry.name), "aria-hidden": "true" }),
		el("span", { class: "lb-name", text: entry.name }),
		el("span", { class: "lb-num" }, [el("strong", { text: plural(entry.plays, "song") }), el("span", { text: hours(entry.listenedMs) })]),
	]);
}

function podium(entry) {
	return el("li", { class: `lb-step lb-step-${entry.rank}` }, [
		el("span", { class: "lb-medal", text: MEDALS[entry.rank - 1], "aria-hidden": "true" }),
		el("span", { class: "lb-face lb-face-big", text: initial(entry.name), "aria-hidden": "true" }),
		el("span", { class: "lb-name", text: entry.name }),
		el("span", { class: "lb-num" }, [el("strong", { text: plural(entry.plays, "song") }), el("span", { text: hours(entry.listenedMs) })]),
		el("span", { class: "visually-hidden", text: `Rank ${entry.rank}` }),
	]);
}

async function load() {
	for (const button of document.querySelectorAll("[data-range]")) button.setAttribute("aria-pressed", String(button.dataset.range === state.range));
	let data;
	try {
		data = await getJson(`/api/leaderboard?range=${state.range}&page=${state.page}`);
	} catch {
		$("lb-empty").textContent = "Couldn't load the leaderboard. Try again in a moment.";
		$("lb-empty").hidden = false;
		return;
	}
	state.pages = data.pages;
	state.page = data.page;
	const onFirst = data.page === 1;
	const top = onFirst ? data.rows.slice(0, 3) : [];
	const rest = onFirst ? data.rows.slice(3) : data.rows;
	// Second, first, third: the podium order.
	$("lb-podium").replaceChildren(...[top[1], top[0], top[2]].filter(Boolean).map(podium));
	$("lb-podium").hidden = !top.length;
	$("lb-list").start = rest[0]?.rank ?? 1;
	$("lb-list").replaceChildren(...rest.map(row));
	$("lb-empty").textContent = "Nobody has played music in this period yet.";
	$("lb-empty").hidden = data.rows.length > 0;
	$("lb-page").textContent = data.total ? `Page ${data.page} of ${data.pages} · ${plural(data.total, "listener")}` : "";
	$("lb-prev").disabled = data.page <= 1;
	$("lb-next").disabled = data.page >= data.pages;
}

for (const button of document.querySelectorAll("[data-range]")) {
	button.addEventListener("click", () => {
		state.range = button.dataset.range;
		state.page = 1;
		load();
	});
}
$("lb-prev").addEventListener("click", () => {
	state.page = Math.max(1, state.page - 1);
	load();
});
$("lb-next").addEventListener("click", () => {
	state.page = Math.min(state.pages, state.page + 1);
	load();
});
load();
