// Server stats for managers (#/guild/<id>/stats): plays per day, busiest hours, top songs, artists and
// listeners, who picks the music and where it comes from. One amber series, hover tooltips, and a
// table view under every chart.
import { $, api, el, safeImage } from "/common.js";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const s = { guildId: null, days: 30, seq: 0 };

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const hourLabel = (hour) => new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric" });
const dayLabel = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const hours = (minutes) => (minutes >= 120 ? `${Math.round(minutes / 60).toLocaleString()} hours` : plural(minutes, "minute"));

// ---------------------------------------------------------------- tooltip

const tip = el("div", { class: "chart-tip", role: "tooltip", hidden: true });
document.body.append(tip);

function showTip(target, lines) {
	tip.replaceChildren(...lines.map((line, i) => el(i ? "span" : "strong", { text: line })));
	tip.hidden = false;
	const box = target.getBoundingClientRect();
	const left = Math.min(Math.max(8, box.left + box.width / 2 - tip.offsetWidth / 2), innerWidth - tip.offsetWidth - 8);
	tip.style.left = `${left}px`;
	tip.style.top = `${Math.max(8, box.top - tip.offsetHeight - 8)}px`;
}
const hideTip = () => {
	tip.hidden = true;
};

function withTip(node, lines) {
	node.setAttribute("aria-label", lines.join(", "));
	node.addEventListener("mouseenter", () => showTip(node, lines));
	node.addEventListener("focus", () => showTip(node, lines));
	node.addEventListener("mouseleave", hideTip);
	node.addEventListener("blur", hideTip);
	return node;
}

// ---------------------------------------------------------------- pieces

function tableToggle(caption, head, rows) {
	const table = el("table", { class: "data-table", hidden: true }, [
		el("caption", { class: "visually-hidden", text: caption }),
		el("thead", {}, el("tr", {}, head.map((cell) => el("th", { scope: "col", text: cell })))),
		el("tbody", {}, rows.map((row) => el("tr", {}, row.map((cell) => el("td", { text: String(cell) }))))),
	]);
	const button = el("button", { type: "button", class: "table-toggle", "aria-expanded": "false" }, "Show as a table");
	button.addEventListener("click", () => {
		table.hidden = !table.hidden;
		button.setAttribute("aria-expanded", String(!table.hidden));
		button.textContent = table.hidden ? "Show as a table" : "Hide the table";
	});
	return [button, table];
}

function change(now, before) {
	if (!before) return now ? "New this period" : "";
	const pct = Math.round(((now - before) / before) * 100);
	if (pct === 0) return "Same as the period before";
	return `${pct > 0 ? "Up" : "Down"} ${Math.abs(pct)}% on the period before`;
}

function tile(label, value, note = "") {
	return el("div", { class: "stat-tile" }, [
		el("p", { class: "stat-label", text: label }),
		el("p", { class: "stat-value", text: value }),
		note ? el("p", { class: "stat-note", text: note }) : null,
	]);
}

function card(title, body, wide = false) {
	return el("section", { class: wide ? "stats-card glass is-wide" : "stats-card glass" }, [el("h2", { text: title }), ...body]);
}

function perDayChart(view) {
	const max = Math.max(1, ...view.perDay.map((day) => day.plays));
	const bars = el(
		"div",
		{ class: "day-chart", role: "list", "aria-label": "Plays per day" },
		view.perDay.map((day) => {
			const bar = el("span", { class: "day-bar", role: "listitem", tabindex: view.perDay.length <= 31 ? "0" : "-1" }, el("span", { class: "day-fill" }));
			bar.firstChild.style.height = `${day.plays ? Math.max(3, (day.plays / max) * 100) : 0}%`;
			return withTip(bar, [dayLabel(day.date), plural(day.plays, "play"), hours(day.minutes)]);
		}),
	);
	bars.classList.toggle("is-dense", view.perDay.length > 40);
	return card(
		"Plays per day",
		[
			el("div", { class: "day-chart-wrap" }, [
				el("div", { class: "day-axis", "aria-hidden": "true" }, [el("span", { text: max.toLocaleString() }), el("span", { text: "0" })]),
				bars,
			]),
			el("div", { class: "day-scale", "aria-hidden": "true" }, [
				el("span", { text: dayLabel(view.perDay[0].date) }),
				el("span", { text: dayLabel(view.perDay[view.perDay.length - 1].date) }),
			]),
			...tableToggle(
				"Plays per day",
				["Day", "Plays", "Minutes"],
				[...view.perDay].reverse().map((day) => [dayLabel(day.date), day.plays, day.minutes]),
			),
		],
		true,
	);
}

function heatmap(view) {
	const max = Math.max(1, ...view.hours.flat());
	let best = { plays: 0, day: 0, hour: 0 };
	const grid = el("div", { class: "heat", role: "grid", "aria-label": "Plays by weekday and hour" });
	grid.append(el("span", { class: "heat-corner", "aria-hidden": "true" }));
	for (let hour = 0; hour < 24; hour++) {
		grid.append(el("span", { class: "heat-hour", "aria-hidden": "true", text: hour % 6 === 0 ? hourLabel(hour) : "" }));
	}
	view.hours.forEach((row, day) => {
		grid.append(el("span", { class: "heat-day", "aria-hidden": "true", text: WEEKDAYS[day] }));
		row.forEach((plays, hour) => {
			if (plays > best.plays) best = { plays, day, hour };
			// Sequential single hue: more plays, more amber. Zero stays the empty well.
			const cell = el("span", { class: "heat-cell", tabindex: "-1", "data-level": plays ? String(Math.min(5, Math.ceil((plays / max) * 5))) : "0" });
			grid.append(withTip(cell, [`${WEEKDAYS[day]} ${hourLabel(hour)}`, plural(plays, "play")]));
		});
	});
	return card("When people listen", [
		el("p", {
			class: "muted small",
			text: best.plays ? `Busiest: ${WEEKDAYS[best.day]}s around ${hourLabel(best.hour)}.` : "No plays yet.",
		}),
		grid,
		el("div", { class: "heat-legend", "aria-hidden": "true" }, [
			el("span", { text: "Fewer" }),
			...[1, 2, 3, 4, 5].map((level) => el("span", { class: "heat-cell", "data-level": String(level) })),
			el("span", { text: "More" }),
		]),
		...tableToggle(
			"Plays by weekday and hour",
			["Weekday", ...Array.from({ length: 24 }, (_, hour) => hourLabel(hour))],
			view.hours.map((row, day) => [WEEKDAYS[day], ...row]),
		),
	]);
}

function rankList(title, items, label, value, extra = () => null) {
	const max = Math.max(1, ...items.map(value));
	return card(title, [
		items.length
			? el(
					"ol",
					{ class: "rank-list" },
					items.map((item) => {
						const bar = el("span", { class: "rank-bar" });
						bar.style.width = `${(value(item) / max) * 100}%`;
						return el("li", {}, [
							extra(item),
							el("span", { class: "rank-text" }, [el("span", { class: "rank-name", text: label(item) }), bar]),
							el("span", { class: "rank-value", text: value(item).toLocaleString() }),
						]);
					}),
				)
			: el("p", { class: "muted", text: "Nothing yet." }),
	]);
}

function picks(view) {
	const total = view.picks.people + view.picks.autoplay;
	const people = total ? Math.round((view.picks.people / total) * 100) : 0;
	const split = el("div", { class: "split" }, [el("span", { class: "split-a" }), el("span", { class: "split-b" })]);
	split.children[0].style.flexGrow = String(view.picks.people);
	split.children[1].style.flexGrow = String(view.picks.autoplay);
	// An empty share gets no sliver.
	split.children[0].hidden = view.picks.people === 0;
	split.children[1].hidden = view.picks.autoplay === 0;
	return card("Who picks the music", [
		total
			? split
			: el("p", { class: "muted", text: "Nothing played yet." }),
		el("ul", { class: "split-legend" }, [
			el("li", {}, [el("span", { class: "swatch-a" }), `People: ${plural(view.picks.people, "song")} (${people}%)`]),
			el("li", {}, [el("span", { class: "swatch-b" }), `Autoplay: ${plural(view.picks.autoplay, "song")} (${total ? 100 - people : 0}%)`]),
		]),
	]);
}

function render(view) {
	const t = view.totals;
	$("stats-sub").textContent = `The last ${view.days} days, in your time zone.`;
	if (!t.plays) {
		$("stats-body").replaceChildren(
			el("p", { class: "empty", text: `Nothing was played in the last ${view.days} days. Stats fill in as people listen.` }),
		);
		return;
	}
	$("stats-body").replaceChildren(
		el("div", { class: "stat-tiles" }, [
			tile("Songs played", t.plays.toLocaleString(), change(t.plays, view.previous.plays)),
			tile("Time listened", hours(t.minutes), change(t.minutes, view.previous.minutes)),
			tile("Listeners", t.listeners.toLocaleString(), "People who added songs"),
			tile("Different songs", t.songs.toLocaleString(), `By ${plural(t.artists, "artist")}`),
		]),
		perDayChart(view),
		heatmap(view),
		picks(view),
		rankList(
			"Top songs",
			view.topSongs,
			(song) => `${song.title}, ${song.author}`,
			(song) => song.plays,
			(song) => {
				const art = safeImage(song.artworkUrl);
				return art ? el("img", { class: "rank-art", src: art, alt: "", loading: "lazy" }) : el("span", { class: "rank-art" });
			},
		),
		rankList("Top artists", view.topArtists, (artist) => artist.name, (artist) => artist.plays),
		rankList("Top listeners", view.topListeners, (person) => person.name, (person) => person.plays),
		rankList("Where songs come from", view.sources, (source) => source.source, (source) => source.plays),
	);
}

async function load() {
	const seq = ++s.seq;
	for (const chip of $("stats-range").children) chip.setAttribute("aria-pressed", String(Number(chip.dataset.days) === s.days));
	$("stats-body").replaceChildren(el("p", { class: "muted loading-line", text: "Adding it all up…" }));
	try {
		const view = await api(`/api/guilds/${s.guildId}/analytics?days=${s.days}&tz=${new Date().getTimezoneOffset()}`);
		if (seq === s.seq) render(view);
	} catch (error) {
		if (seq === s.seq) $("stats-body").replaceChildren(el("p", { class: "form-error", text: error.message }));
	}
}

export function openStats(guildId, guildName) {
	s.guildId = guildId;
	$("stats-title").textContent = guildName ? `${guildName} stats` : "Server stats";
	$("stats-back").href = `#/guild/${guildId}`;
	load();
}

for (const chip of $("stats-range").children) {
	chip.addEventListener("click", () => {
		s.days = Number(chip.dataset.days);
		load();
	});
}
