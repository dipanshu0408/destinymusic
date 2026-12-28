// Destiny Music: owner Control Center. Talks only to /api/owner/* (owners signed in with Discord).
import {
	$,
	api,
	copyText,
	el,
	formatClock,
	formatDate,
	formatDuration,
	ICONS,
	icon,
	initials,
	reportError,
	safeImage,
	setUnauthorizedHandler,
	timeAgo,
	toast,
} from "/common.js";
import { blockWithDialog, initBlocked, loadBlocked } from "/owner-blocks.js";
import { initLive, loadLive, openPanel } from "/owner-live.js";
import { noteEditor, premiumEditor } from "/owner-server.js";

const LIVE_MS = 5000;
const LOG_MS = 2000;
const RANGE_LABELS = { "24h": "24 hours", "7d": "7 days", "30d": "30 days", all: "All time" };
const SVG_NS = "http://www.w3.org/2000/svg";
const number = new Intl.NumberFormat();

const state = {
	session: null,
	view: "live",
	range: "7d",
	timer: null,
	codesFilter: "unused",
	premium: null,
	bot: null,
	disabled: new Set(),
	logs: [],
	lastLogId: 0,
	logsPaused: false,
	servers: [],
	tables: new Set(),
	healthRange: "24h",
};

// ---------------------------------------------------------------- small helpers

const fmtBytes = (bytes) => {
	if (!bytes) return "0 MB";
	const mb = bytes / 1024 / 1024;
	return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
};

const fmtUptime = (ms) => {
	if (!ms) return "starting";
	const minutes = Math.floor(ms / 60000);
	const days = Math.floor(minutes / 1440);
	const hours = Math.floor((minutes % 1440) / 60);
	if (days) return `${days} d ${hours} h`;
	if (hours) return `${hours} h ${minutes % 60} min`;
	return `${minutes} min`;
};

const fmtHours = (ms) => {
	const hours = ms / 3_600_000;
	if (hours < 1) return formatDuration(ms);
	return hours >= 10 ? `${number.format(Math.round(hours))} h` : `${hours.toFixed(1)} h`;
};

const expiry = (expiresAt) => (expiresAt === null ? "Forever" : expiresAt > Date.now() ? `Until ${formatDate(expiresAt)}` : `Ended ${formatDate(expiresAt)}`);

function avatar(url, name, size = 36) {
	const safe = safeImage(url);
	return safe
		? el("img", { src: safe, alt: "", width: size, height: size, class: "avatar", loading: "lazy" })
		: el("span", { class: "avatar avatar-fallback", "aria-hidden": "true", text: initials(name || "?") });
}

function tile(label, value, sub) {
	return el("div", { class: "stat glass" }, [
		el("div", { class: "stat-value", text: value }),
		el("div", { class: "stat-label", text: label }),
		sub ? el("div", { class: "stat-sub muted small", text: sub }) : null,
	]);
}

function emptyRow(text, cols) {
	return el("tr", {}, el("td", { colspan: cols, class: "empty", text }));
}

function emptyItem(text) {
	return el("li", { class: "empty", text });
}

async function confirmAction(message) {
	return window.confirm(message);
}

async function run(button, task) {
	if (button) button.disabled = true;
	try {
		return await task();
	} catch (error) {
		reportError(error);
		return undefined;
	} finally {
		if (button) button.disabled = false;
	}
}

// ---------------------------------------------------------------- charts
// Single-series bar charts: one hue (validated against the dark glass), 2px gaps, 4px rounded tops
// anchored to the baseline, recessive grid. Each bar has a column-wide hover/focus target with a
// tooltip, and every chart has a table view, so no value depends on hover.

/** Top of the y scale: four equal, whole-number steps of 1, 2, 2.5 (only above 10), 5 or 10 × 10ⁿ. */
function niceMax(value) {
	const raw = Math.max(1, value / 4);
	const power = 10 ** Math.floor(Math.log10(raw));
	for (const step of [1, 2, 2.5, 5, 10]) {
		const size = step * power;
		if (size >= raw && Number.isInteger(size)) return size * 4;
	}
	return 40 * power;
}

function svg(tag, attrs = {}) {
	const node = document.createElementNS(SVG_NS, tag);
	for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
	return node;
}

function topRoundedBar(x, y, w, h, r) {
	const radius = Math.min(r, w / 2, h);
	return `M${x},${y + h}V${y + radius}Q${x},${y} ${x + radius},${y}H${x + w - radius}Q${x + w},${y} ${x + w},${y + radius}V${y + h}Z`;
}

const tip = () => $("chart-tip");

function showTip(target, title, value) {
	const node = tip();
	node.replaceChildren(el("strong", { text: value }), el("span", { text: title }));
	node.hidden = false;
	const box = target.getBoundingClientRect();
	const width = node.offsetWidth;
	const left = Math.min(window.innerWidth - width - 8, Math.max(8, box.left + box.width / 2 - width / 2));
	node.style.setProperty("--tip-x", `${left}px`);
	node.style.setProperty("--tip-y", `${Math.max(8, box.top - node.offsetHeight - 8)}px`);
}

function hideTip() {
	tip().hidden = true;
}

/**
 * @param {HTMLElement} container
 * @param {{ label: string, tick: string, value: number }[]} data
 * @param {{ unit: string, tickEvery?: number, caption: string }} options
 */
function barChart(container, data, options) {
	container.classList.toggle("is-table", state.tables.has(container.id));
	if (state.tables.has(container.id)) {
		container.replaceChildren(dataTable(data, options));
		return;
	}
	const total = data.reduce((sum, d) => sum + d.value, 0);
	if (!data.length || total === 0) {
		container.replaceChildren(el("p", { class: "empty", text: "Nothing played in this range yet." }));
		return;
	}
	const width = Math.max(280, container.clientWidth || 600);
	const height = 220;
	const pad = { top: 12, right: 8, bottom: 28, left: 40 };
	const plotW = width - pad.left - pad.right;
	const plotH = height - pad.top - pad.bottom;
	const max = niceMax(Math.max(...data.map((d) => d.value)));
	const slot = plotW / data.length;
	const gap = 2;
	const barW = Math.max(2, Math.min(28, slot - gap));
	const chart = svg("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "img", "aria-label": options.caption, class: "bars" });

	for (let i = 0; i <= 4; i++) {
		const value = (max / 4) * i;
		const y = pad.top + plotH - (value / max) * plotH;
		chart.append(svg("line", { x1: pad.left, x2: width - pad.right, y1: y, y2: y, class: i === 0 ? "axis" : "grid" }));
		const label = svg("text", { x: pad.left - 8, y: y + 4, class: "tick", "text-anchor": "end" });
		label.textContent = number.format(Math.round(value));
		chart.append(label);
	}

	const every = options.tickEvery ?? Math.ceil(data.length / Math.max(2, Math.floor(plotW / 64)));
	data.forEach((d, i) => {
		const x = pad.left + i * slot + (slot - barW) / 2;
		const h = (d.value / max) * plotH;
		const y = pad.top + plotH - h;
		const group = svg("g", { class: "bar", tabindex: "0", role: "img", "aria-label": `${d.label}: ${number.format(d.value)} ${options.unit}` });
		group.append(svg("rect", { x: pad.left + i * slot, y: pad.top, width: slot, height: plotH, class: "hit" }));
		if (h > 0) group.append(svg("path", { d: topRoundedBar(x, y, barW, h, 4), class: "fill" }));
		const show = () => showTip(group, d.label, `${number.format(d.value)} ${options.unit}`);
		group.addEventListener("pointerenter", show);
		group.addEventListener("focus", show);
		group.addEventListener("pointerleave", hideTip);
		group.addEventListener("blur", hideTip);
		chart.append(group);
		if (i % every === 0) {
			const label = svg("text", { x: x + barW / 2, y: height - 8, class: "tick", "text-anchor": "middle" });
			label.textContent = d.tick;
			chart.append(label);
		}
	});
	container.replaceChildren(chart);
}

// ---------------------------------------------------------------- health: one small line chart per measure

const HEALTH_MEASURES = [
	{ key: "memoryMb", title: "Memory", unit: "MB", format: (v) => `${number.format(v)} MB` },
	{ key: "playing", title: "Players playing", unit: "players", format: (v) => number.format(v) },
	{ key: "listeners", title: "Listeners", unit: "listeners", format: (v) => number.format(v) },
	{ key: "pingMs", title: "Discord ping", unit: "ms", format: (v) => `${number.format(v)} ms` },
	{ key: "nodeLoad", title: "Music server load", unit: "%", format: (v) => `${v}%` },
	{ key: "errors", title: "Errors logged", unit: "errors", format: (v) => number.format(v) },
];

const HEALTH_RANGE_NAMES = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
/** Table rows: one per hour (24 hours), every 2 hours (7 days), every 12 hours (30 days). */
const HEALTH_TABLE_EVERY = { "24h": 12, "7d": 4, "30d": 6 };
let healthEvery = 5 * 60_000;

const sampleTime = (at) => `${new Date(at).toLocaleDateString(undefined, { weekday: "short" })} ${formatClock(at)}`;

/** A small line chart of one measure: 2px line, two gridlines, a crosshair and readout on hover or arrow keys. */
function healthChart(samples, measure) {
	const points = samples.filter((s) => typeof s[measure.key] === "number");
	const latest = points.at(-1);
	const card = el("figure", { class: "health-card" }, [
		el("figcaption", {}, [el("span", { class: "health-title", text: measure.title }), el("span", { class: "health-now", text: latest ? measure.format(latest[measure.key]) : "No data" })]),
	]);
	if (points.length < 2) {
		card.append(el("p", { class: "empty small", text: "Not enough readings yet: one comes every 5 minutes." }));
		return card;
	}
	const width = 320;
	const height = 110;
	const pad = { top: 8, right: 6, bottom: 20, left: 36 };
	const plotW = width - pad.left - pad.right;
	const plotH = height - pad.top - pad.bottom;
	const start = points[0].at;
	const span = Math.max(1, points.at(-1).at - start);
	const max = niceMax(Math.max(...points.map((p) => p[measure.key])));
	const x = (at) => pad.left + ((at - start) / span) * plotW;
	const y = (value) => pad.top + plotH - (value / max) * plotH;
	const chart = svg("svg", {
		viewBox: `0 0 ${width} ${height}`,
		class: "lines",
		role: "img",
		tabindex: "0",
		"aria-label": `${measure.title} over the last ${fmtUptime(span)}: now ${measure.format(latest[measure.key])}, highest ${measure.format(Math.max(...points.map((p) => p[measure.key])))}. Arrow keys step through the readings.`,
	});
	for (const value of [0, max / 2, max]) {
		chart.append(svg("line", { x1: pad.left, x2: width - pad.right, y1: y(value), y2: y(value), class: value === 0 ? "axis" : "grid" }));
		const label = svg("text", { x: pad.left - 6, y: y(value) + 4, class: "tick", "text-anchor": "end" });
		label.textContent = number.format(Math.round(value));
		chart.append(label);
	}
	for (const [at, anchor] of [
		[start, "start"],
		[points.at(-1).at, "end"],
	]) {
		const label = svg("text", { x: x(at), y: height - 4, class: "tick", "text-anchor": anchor });
		label.textContent = at === points.at(-1).at ? "now" : state.healthRange === "24h" ? formatClock(at) : new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
		chart.append(label);
	}
	// Break the line where readings are missing (more than two intervals apart), instead of bridging the gap.
	let d = "";
	points.forEach((p, i) => {
		const gap = i > 0 && p.at - points[i - 1].at > 2.5 * healthEvery;
		d += `${i === 0 || gap ? "M" : "L"}${x(p.at).toFixed(1)},${y(p[measure.key]).toFixed(1)}`;
	});
	chart.append(svg("path", { d, class: "line" }));
	const cross = svg("line", { y1: pad.top, y2: pad.top + plotH, class: "cross", visibility: "hidden" });
	const dot = svg("circle", { r: 4, class: "dot", visibility: "hidden" });
	chart.append(cross, dot);
	const hit = svg("rect", { x: pad.left, y: pad.top, width: plotW, height: plotH, class: "hit" });
	chart.append(hit);

	let shown = points.length - 1;
	const show = (index) => {
		shown = Math.max(0, Math.min(points.length - 1, index));
		const p = points[shown];
		cross.setAttribute("x1", x(p.at));
		cross.setAttribute("x2", x(p.at));
		dot.setAttribute("cx", x(p.at));
		dot.setAttribute("cy", y(p[measure.key]));
		cross.setAttribute("visibility", "visible");
		dot.setAttribute("visibility", "visible");
		showTip(dot, sampleTime(p.at), measure.format(p[measure.key]));
	};
	const hide = () => {
		cross.setAttribute("visibility", "hidden");
		dot.setAttribute("visibility", "hidden");
		hideTip();
	};
	hit.addEventListener("pointermove", (event) => {
		const box = chart.getBoundingClientRect();
		const at = start + (((event.clientX - box.left) / box.width) * width - pad.left) / plotW * span;
		let best = 0;
		for (let i = 1; i < points.length; i++) if (Math.abs(points[i].at - at) < Math.abs(points[best].at - at)) best = i;
		show(best);
	});
	hit.addEventListener("pointerleave", hide);
	chart.addEventListener("focus", () => show(shown));
	chart.addEventListener("blur", hide);
	chart.addEventListener("keydown", (event) => {
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			event.preventDefault();
			show(shown + (event.key === "ArrowLeft" ? -1 : 1));
		}
	});
	card.append(chart);
	return card;
}

/** The health readings as a table: one row per hour (every 12th reading), newest first. */
function healthTable(samples) {
	const every = HEALTH_TABLE_EVERY[state.healthRange] ?? 12;
	const rows = samples.filter((_, i) => (samples.length - 1 - i) % every === 0).reverse();
	return el("table", { class: "data-table compact" }, [
		el("caption", { class: "visually-hidden", text: `Health readings over ${HEALTH_RANGE_NAMES[state.healthRange]}, newest first` }),
		el("thead", {}, el("tr", {}, [el("th", { scope: "col", text: "When" }), ...HEALTH_MEASURES.map((m) => el("th", { scope: "col", class: "num", text: m.title }))])),
		el(
			"tbody",
			{},
			rows.map((s) => el("tr", {}, [el("td", { text: sampleTime(s.at) }), ...HEALTH_MEASURES.map((m) => el("td", { class: "num", text: typeof s[m.key] === "number" ? m.format(s[m.key]) : "–" }))])),
		),
	]);
}

async function loadHealth() {
	const { samples, every } = await api(`/api/owner/health?range=${state.healthRange}`);
	healthEvery = every;
	const box = $("ov-health");
	$("ov-health-h").textContent = `Health, last ${HEALTH_RANGE_NAMES[state.healthRange]}`;
	$("ov-health-note").textContent = !samples.length
		? "The first reading comes 30 seconds after the bot starts, then one every 5 minutes. Readings are kept 30 days."
		: state.healthRange === "24h"
			? "One reading every 5 minutes. Errors: how many were logged since the reading before."
			: `Averaged into ${every >= 3_600_000 ? `${every / 3_600_000}-hour` : `${every / 60_000}-minute`} steps; errors are added up.`;
	box.classList.toggle("is-table", state.tables.has("ov-health"));
	box.replaceChildren(...(state.tables.has("ov-health") ? [healthTable(samples)] : HEALTH_MEASURES.map((measure) => healthChart(samples, measure))));
}

function dataTable(data, options) {
	return el("table", { class: "data-table compact" }, [
		el("caption", { class: "visually-hidden", text: options.caption }),
		el("thead", {}, el("tr", {}, [el("th", { scope: "col", text: "When" }), el("th", { scope: "col", class: "num", text: options.unit[0].toUpperCase() + options.unit.slice(1) })])),
		el(
			"tbody",
			{},
			data.map((d) => el("tr", {}, [el("td", { text: d.label }), el("td", { class: "num", text: number.format(d.value) })])),
		),
	]);
}

function timelineData(analytics) {
	const hourly = analytics.bucketMs <= 3_600_000;
	return analytics.timeline.map((bucket) => {
		const date = new Date(bucket.start);
		return {
			value: bucket.plays,
			label: hourly
				? `${date.toLocaleDateString(undefined, { weekday: "short" })} ${formatClock(bucket.start)}`
				: date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }),
			tick: hourly ? date.toLocaleTimeString(undefined, { hour: "numeric" }) : date.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
		};
	});
}

function hourData(byHour) {
	return byHour.map((plays, hour) => {
		const date = new Date(2000, 0, 1, hour);
		const label = date.toLocaleTimeString(undefined, { hour: "numeric" });
		return { value: plays, label: `${label} to ${new Date(2000, 0, 1, hour + 1).toLocaleTimeString(undefined, { hour: "numeric" })}`, tick: label };
	});
}

function rankList(list, rows, empty) {
	if (!rows.length) {
		list.replaceChildren(emptyItem(empty));
		return;
	}
	const top = Math.max(...rows.map((r) => r.value));
	list.replaceChildren(
		...rows.map((row) =>
			el("li", { vars: { "--share": `${Math.max(2, (row.value / top) * 100)}%` } }, [
				el("span", { text: row.label }),
				el("span", { class: "rank-value", text: number.format(row.value) }),
			]),
		),
	);
}

// ---------------------------------------------------------------- range filter (one row, above the content)

function renderRangeGroups() {
	for (const group of document.querySelectorAll("[data-range-group]")) {
		group.replaceChildren(
			...Object.entries(RANGE_LABELS).map(([value, label]) =>
				el("button", {
					type: "button",
					class: "chip",
					"aria-pressed": String(state.range === value),
					text: label,
					onclick: () => {
						state.range = value;
						renderRangeGroups();
						loadView();
					},
				}),
			),
		);
	}
}

for (const button of document.querySelectorAll("[data-health-range]")) {
	button.addEventListener("click", () => {
		state.healthRange = button.dataset.healthRange;
		for (const other of document.querySelectorAll("[data-health-range]")) other.setAttribute("aria-pressed", String(other === button));
		loadHealth().catch(() => undefined);
	});
}

for (const button of document.querySelectorAll("[data-table-toggle]")) {
	button.addEventListener("click", () => {
		const id = button.dataset.tableToggle;
		if (state.tables.has(id)) state.tables.delete(id);
		else state.tables.add(id);
		button.textContent = state.tables.has(id) ? "Show chart" : "Show table";
		loadView();
	});
}

// ---------------------------------------------------------------- overview

async function loadOverview() {
	const live = await api("/api/owner/live");
	const t = live.totals;
	$("maintenance-banner").hidden = !live.maintenance;
	$("ov-lede").textContent = live.shards.length
		? `${live.shards.length} shard${live.shards.length === 1 ? "" : "s"} online · up ${fmtUptime(t.uptime)} · ${t.ping} ms to Discord`
		: "No shard is answering. The bot may be starting or restarting.";
	$("ov-tiles").replaceChildren(
		tile("Listening now", number.format(t.listeners), `${number.format(t.playing)} of ${number.format(t.players)} players playing`),
		tile("Servers", number.format(t.guilds), `${number.format(t.members)} members`),
		tile("Songs today", number.format(live.today.plays), `${fmtHours(live.today.listenedMs)} of music`),
		tile("Listeners today", number.format(live.today.listeners), `${number.format(live.today.commands)} commands`),
		tile("Memory", fmtBytes(t.memoryRss), "Manager and shards"),
	);
	barChart($("ov-chart"), timelineData({ timeline: live.today.timeline, bucketMs: 3_600_000 }), { unit: "songs", caption: "Songs played per hour, last 24 hours" });
	await loadHealth().catch(() => undefined);
	renderNodes($("ov-nodes"), live.nodes, false);
	const now = $("ov-now");
	$("ov-np-meta").textContent = live.nowPlaying.length ? "Busiest first" : "";
	if (!live.nowPlaying.length) {
		now.replaceChildren(emptyItem("Nothing is playing right now."));
		return;
	}
	now.replaceChildren(
		...live.nowPlaying.map((guild) =>
			el("li", { class: "np-card glass" }, [
				safeImage(guild.player.artworkUrl)
					? el("img", { src: guild.player.artworkUrl, alt: "", width: 56, height: 56, loading: "lazy" })
					: el("span", { class: "np-art-empty", "aria-hidden": "true" }),
				el("div", { class: "np-card-text" }, [
					el("span", { class: "row-title", text: guild.player.title }),
					el("span", { class: "row-sub", text: `${guild.name} · ${guild.listeners} listening${guild.player.paused ? " · paused" : ""}` }),
				]),
				el("a", { class: "key key-quiet key-small", href: "#/live", text: "Manage", onclick: () => setTimeout(() => openPanel(guild.id), 0) }),
			]),
		),
	);
}

function renderNodes(list, nodes, withActions) {
	if (!nodes.length) {
		list.replaceChildren(emptyItem("No Lavalink nodes."));
		return;
	}
	list.replaceChildren(
		...nodes.map((node) => {
			const status = node.connected ? "Connected" : "Disconnected";
			const item = el("li", { class: "node-card" }, [
				el("div", { class: "node-card-head" }, [
					el("span", { class: `status-dot ${node.connected ? "is-ok" : "is-bad"}`, "aria-hidden": "true" }),
					el("strong", { text: node.id }),
					el("span", { class: "muted small", text: node.connected ? `${status} · ${node.ping} ms` : status }),
				]),
				el("dl", { class: "node-facts" }, [
					el("dt", { text: "Players" }),
					el("dd", { text: `${node.playingPlayers} playing of ${node.players}` }),
					el("dt", { text: "CPU" }),
					el("dd", { text: `${Math.round(node.lavalinkLoad * 100)}% Lavalink, ${Math.round(node.systemLoad * 100)}% system (${node.cpuCores} cores)` }),
					el("dt", { text: "Memory" }),
					el("dd", { text: `${fmtBytes(node.memoryUsed)} of ${fmtBytes(node.memoryReservable)}` }),
					el("dt", { text: "Up" }),
					el("dd", { text: fmtUptime(node.uptime) }),
				]),
			]);
			if (withActions) {
				item.append(
					el("div", { class: "row-actions" }, [
						el("button", { type: "button", class: "key key-small", text: "Reconnect", onclick: (e) => nodeAction(e.currentTarget, node.id, "reconnect") }),
						el("button", { type: "button", class: "key key-quiet key-small", text: "Disconnect", onclick: (e) => nodeAction(e.currentTarget, node.id, "disconnect") }),
						el("button", { type: "button", class: "key key-quiet key-small", text: "Remove", onclick: (e) => nodeAction(e.currentTarget, node.id, "remove") }),
					]),
				);
			}
			return item;
		}),
	);
}

// ---------------------------------------------------------------- analytics + leaderboards

async function loadAnalytics() {
	const a = await api(`/api/owner/analytics?range=${state.range}`);
	$("an-tiles").replaceChildren(
		tile("Songs played", number.format(a.plays)),
		tile("Music played", fmtHours(a.listenedMs)),
		tile("Listeners", number.format(a.listeners)),
		tile("Servers playing", number.format(a.servers)),
		tile("Commands", number.format(a.commands)),
	);
	$("an-time-h").textContent = a.bucketMs <= 3_600_000 ? "Songs played per hour" : "Songs played per day";
	barChart($("an-time"), timelineData(a), { unit: "songs", caption: `Songs played, ${RANGE_LABELS[state.range]}` });
	barChart($("an-hour"), hourData(a.byHour), { unit: "songs", tickEvery: 3, caption: "Songs played by hour of day" });
	rankList(
		$("an-sources"),
		a.sources.map((s) => ({ label: s.source || "Unknown", value: s.plays })),
		"No songs yet.",
	);
}

async function loadLeaderboards() {
	const b = await api(`/api/owner/leaderboards?range=${state.range}`);
	const board = (list, rows, empty) => {
		if (!rows.length) {
			list.replaceChildren(emptyItem(empty));
			return;
		}
		list.replaceChildren(
			...rows.map((row, i) =>
				el("li", { class: row.art === undefined ? "board-row no-art" : "board-row" }, [
					el("span", { class: "board-place", text: String(i + 1) }),
					row.art !== undefined
						? safeImage(row.art)
							? el("img", { src: row.art, alt: "", width: 40, height: 40, loading: "lazy", class: "board-art" })
							: el("span", { class: "board-art avatar-fallback", "aria-hidden": "true", text: initials(row.title) })
						: null,
					el("span", { class: "board-text" }, [el("span", { class: "row-title", text: row.title }), row.sub ? el("span", { class: "row-sub", text: row.sub }) : null]),
					el("span", { class: "board-value", text: row.value }),
				]),
			),
		);
	};
	board(
		$("lb-tracks"),
		b.tracks.map((t) => ({ title: t.title, sub: t.author, art: t.artworkUrl, value: `${number.format(t.plays)} plays` })),
		"No songs played yet.",
	);
	board($("lb-artists"), b.artists.map((a) => ({ title: a.name, value: `${number.format(a.plays)} plays` })), "No artists yet.");
	board(
		$("lb-servers"),
		b.servers.map((s) => ({ title: s.name ?? `Server ${s.guildId}`, sub: s.name ? fmtHours(s.listenedMs) : "The bot has left this server", art: s.iconUrl, value: `${number.format(s.plays)} plays` })),
		"No servers yet.",
	);
	board(
		$("lb-users"),
		b.users.map((u) => ({ title: u.name ?? u.userId, sub: fmtHours(u.listenedMs), value: `${number.format(u.plays)} songs` })),
		"No listeners yet.",
	);
	board($("lb-commands"), b.commands.map((c) => ({ title: `/${c.command}`, value: `${number.format(c.uses)} uses` })), "No commands used yet.");
}

// ---------------------------------------------------------------- servers

async function loadServers() {
	state.servers = await api(`/api/owner/guilds?range=${state.range}`);
	const listening = state.servers.reduce((sum, g) => sum + g.listeners, 0);
	$("sv-lede").textContent = `${number.format(state.servers.length)} servers · ${number.format(listening)} people listening now`;
	renderServers();
}

function renderServers() {
	const query = $("sv-search").value.trim().toLowerCase();
	const rows = state.servers.filter((g) => !query || g.name.toLowerCase().includes(query) || g.id.includes(query));
	const body = $("sv-rows");
	if (!rows.length) {
		body.replaceChildren(emptyRow(query ? "No server matches that search." : "The bot isn't in any server yet.", 7));
		return;
	}
	body.replaceChildren(
		...rows.slice(0, 300).map((g) =>
			el("tr", {}, [
				el("th", { scope: "row" }, el("span", { class: "cell-guild" }, [
					avatar(g.iconUrl, g.name, 32),
					el("span", { class: "cell-text" }, [
						el("span", { class: "row-title", text: g.name }),
						el("span", { class: "row-sub", text: g.player?.title ? `Playing: ${g.player.title}` : `ID ${g.id} · shard ${g.shardId}` }),
					]),
				])),
				el("td", { class: "num", text: number.format(g.memberCount) }),
				el("td", { class: "num", text: g.listeners ? number.format(g.listeners) : "–" }),
				el("td", { class: "num", text: number.format(g.plays) }),
				el("td", {}, el("span", { class: `pill ${g.premium ? "pill-premium" : ""}`, text: g.premium ? "Premium" : "Free" })),
				el("td", { text: g.joinedAt ? formatDate(g.joinedAt) : "–" }),
				el("td", { class: "cell-actions" }, [
					el("a", { class: "key key-small", href: `/#/guild/${g.id}`, text: "Manage" }),
					el("details", { class: "menu" }, [
						el("summary", { class: "key key-quiet key-small", "aria-label": `More for ${g.name}`, text: "More" }),
						el("div", { class: "menu-pop glass" }, [
							g.player ? el("button", { type: "button", text: "Stop the music", onclick: (e) => serverStop(e.currentTarget, g) }) : null,
							el("button", { type: "button", text: g.premium ? "Remove Premium" : "Give Premium (30 days)", onclick: (e) => serverPremium(e.currentTarget, g) }),
							el("button", { type: "button", text: "Copy server ID", onclick: () => copyText(g.id).then((ok) => toast(ok ? "Server ID copied." : "Couldn't copy.")) }),
							el("button", { type: "button", class: "is-danger", text: "Leave server", onclick: (e) => serverLeave(e.currentTarget, g, false) }),
							el("button", { type: "button", class: "is-danger", text: "Leave and block", onclick: (e) => serverLeave(e.currentTarget, g, true) }),
						]),
					]),
				]),
			]),
		),
	);
}

$("sv-search").addEventListener("input", renderServers);

async function serverStop(button, guild) {
	await run(button, async () => {
		await api("/api/owner/guilds/stop", { method: "POST", body: { guildId: guild.id } });
		toast(`Stopped the music in ${guild.name}.`);
		await loadServers();
	});
}

async function serverPremium(button, guild) {
	await run(button, async () => {
		if (guild.premium) {
			if (!(await confirmAction(`Remove Premium from ${guild.name}?`))) return;
			await api("/api/owner/premium/revoke", { method: "POST", body: { kind: "guild", id: guild.id } });
			toast(`Removed Premium from ${guild.name}.`);
		} else {
			await api("/api/owner/premium/grant", { method: "POST", body: { kind: "guild", id: guild.id, days: 30 } });
			toast(`Gave ${guild.name} Premium for 30 days.`);
		}
		await loadServers();
	});
}

async function serverLeave(button, guild, block) {
	const question = block
		? `Leave ${guild.name} and block it? The bot will leave again if someone re-adds it.`
		: `Leave ${guild.name}? Someone with Manage Server can add the bot again.`;
	if (!(await confirmAction(question))) return;
	await run(button, async () => {
		await api("/api/owner/guilds/leave", { method: "POST", body: { guildId: guild.id, block } });
		toast(block ? `Left and blocked ${guild.name}.` : `Left ${guild.name}.`);
		await loadServers();
	});
}

// ---------------------------------------------------------------- users + blocks

$("user-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const id = $("user-id").value.trim();
	if (!/^\d{17,20}$/.test(id)) {
		toast("A Discord user ID is 17–20 digits. Turn on Developer Mode in Discord, then right-click a name and Copy User ID.", true);
		return;
	}
	await run(event.submitter, () => lookupUser(id));
});

async function lookupUser(id) {
	const user = await api(`/api/owner/users/${id}`);
	const card = $("user-card");
	const name = user.profile?.globalName || user.profile?.username || user.stats.lastName || id;
	const s = user.stats;
	const premiumText = user.premium.active ? `Personal Premium · ${expiry(user.premium.expiresAt)}` : "No personal Premium";

	const playlistList = el(
		"ul",
		{ class: "code-list" },
		user.playlists.length
			? user.playlists.map((p) =>
					el("li", { class: "pl-row" }, [
						el("span", {}, [el("span", { class: "row-title", text: p.name }), el("span", { class: "row-sub", text: `${p.songs} songs` })]),
						el("span", { class: "pl-keys" }, [
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Songs",
							"aria-expanded": "false",
							onclick: (e) => togglePlaylistSongs(e.currentTarget, id, p.name),
						}),
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Delete",
							onclick: async (e) => {
								if (!(await confirmAction(`Delete the playlist "${p.name}" from ${name}? This can't be undone.`))) return;
								await run(e.currentTarget, async () => {
									await api("/api/owner/users/playlists/delete", { method: "POST", body: { userId: id, name: p.name } });
									toast(`Deleted "${p.name}".`);
									await lookupUser(id);
								});
							},
						}),
						]),
					]),
				)
			: [emptyItem("No saved playlists.")],
	);

	const x = user.extras;
	card.replaceChildren(
		el("section", { class: "well glass user-card" }, [
			el("div", { class: "user-head" }, [
				avatar(user.profile?.avatarUrl, name, 72),
				el("div", {}, [
					el("h2", { text: name }),
					el("p", { class: "muted small", text: [user.profile ? `@${user.profile.username}` : "Not found on Discord", `ID ${id}`, user.profile ? `Account made ${formatDate(user.profile.createdAt)}` : null].filter(Boolean).join(" · ") }),
					el("div", { class: "pill-row" }, [
						el("span", { class: `pill ${user.premium.active ? "pill-premium" : ""}`, text: premiumText }),
						user.blocked ? el("span", { class: "pill pill-danger", text: "Blocked" }) : null,
						user.profile?.bot ? el("span", { class: "pill", text: "Bot account" }) : null,
					]),
				]),
				el("div", { class: "user-actions" }, [
					premiumEditor("user", id, user.premium, run, () => lookupUser(id), false),
					user.blocked
						? el("button", { type: "button", class: "key key-small", text: "Unblock", onclick: (e) => unblock(e.currentTarget, "user", id).then(() => lookupUser(id)) })
						: el("button", { type: "button", class: "key key-quiet key-small", text: "Block", onclick: async (e) => (await blockWithDialog(e.currentTarget, { kind: "user", id, name: user.profile?.globalName ?? user.profile?.username ?? null }, run)) && lookupUser(id) }),
				]),
			]),
			el("div", { class: "tiles tiles-4" }, [
				tile("Songs played", number.format(s.plays)),
				tile("Music played", fmtHours(s.listenedMs)),
				tile("Servers", number.format(s.servers)),
				tile("Commands", number.format(s.commands)),
			]),
			el("div", { class: "admin-grid" }, [
				el("div", {}, [
					el("h3", { text: "Most played" }),
					s.topTracks.length
						? el("ol", { class: "rank" }, s.topTracks.map((t) => el("li", { vars: { "--share": `${(t.plays / s.topTracks[0].plays) * 100}%` } }, [el("span", { text: `${t.title} · ${t.author}` }), el("span", { class: "rank-value", text: number.format(t.plays) })])))
						: el("p", { class: "empty", text: "No songs yet." }),
					el("h3", { text: "Playlists" }),
					playlistList,
				]),
				el("div", {}, [
					el("h3", { text: "Recently played" }),
					s.recent.length
						? el("ul", { class: "code-list" }, s.recent.map((r) => el("li", {}, [el("span", {}, [el("span", { class: "row-title", text: r.title }), el("span", { class: "row-sub", text: `${r.author} · ${r.guildName ?? "Left server"}` })]), el("span", { class: "muted small", text: timeAgo(r.playedAt) })])))
						: el("p", { class: "empty", text: "Nothing yet." }),
				]),
			]),
			el("div", { class: "admin-grid" }, [
				el("div", {}, [
					el("h3", { text: "Top artists" }),
					x.topArtists.length
						? el("ol", { class: "rank" }, x.topArtists.map((a) => el("li", { vars: { "--share": `${(a.plays / x.topArtists[0].plays) * 100}%` } }, [el("span", { text: a.author }), el("span", { class: "rank-value", text: number.format(a.plays) })])))
						: el("p", { class: "empty", text: "No songs yet." }),
					el("h3", { text: `Liked songs (${x.likeCount})` }),
					x.likes.length
						? el("ul", { class: "code-list" }, x.likes.map((like) => el("li", {}, [el("span", {}, [el("span", { class: "row-title", text: like.title }), el("span", { class: "row-sub", text: `${like.author} · ${timeAgo(like.likedAt)}` })]), el("button", { type: "button", class: "key key-quiet key-small", text: "Remove", onclick: (e) => userEdit(e.currentTarget, id, "unlike", like.uri, `Removed "${like.title}" from their likes.`) })])))
						: el("p", { class: "empty", text: "No liked songs." }),
					x.likeCount > x.likes.length ? el("p", { class: "muted small", text: `Showing the newest ${x.likes.length}.` }) : null,
					el("h3", { text: "Followed artists" }),
					x.followed.length
						? el("ul", { class: "code-list" }, x.followed.map((a) => el("li", {}, [el("span", { class: "row-title", text: a.name }), el("button", { type: "button", class: "key key-quiet key-small", text: "Unfollow", onclick: (e) => userEdit(e.currentTarget, id, "unfollow", a.id, `Unfollowed ${a.name}.`) })])))
						: el("p", { class: "empty", text: "Follows no artists." }),
				]),
				el("div", {}, [
					el("h3", { text: "Settings" }),
					el("ul", { class: "code-list" }, [
						el("li", {}, [
							el("span", {}, [el("span", { class: "row-title", text: "Spotify profile" }), el("span", { class: "row-sub", text: x.spotify ? `${x.spotify.displayName} · linked ${timeAgo(x.spotify.linkedAt)}` : "Not linked" })]),
							x.spotify ? el("button", { type: "button", class: "key key-quiet key-small", text: "Unlink", onclick: (e) => userEdit(e.currentTarget, id, "unlinkSpotify", "", "Unlinked their Spotify profile.") }) : null,
						]),
						...x.welcome.map((w) =>
							el("li", {}, [
								el("span", {}, [el("span", { class: "row-title", text: `Welcome song in ${w.guildName ?? "a server the bot left"}` }), el("span", { class: "row-sub", text: w.title })]),
								el("button", { type: "button", class: "key key-quiet key-small", text: "Clear", onclick: (e) => userEdit(e.currentTarget, id, "clearWelcome", w.guildId, "Cleared their welcome song.") }),
							]),
						),
						x.welcome.length ? null : el("li", { class: "muted small", text: "No welcome songs." }),
					]),
					el("h3", { text: "Guess the song" }),
					x.guess.length
						? el("ul", { class: "code-list" }, x.guess.map((g) => el("li", {}, [el("span", { class: "row-title", text: g.guildName ?? "A server the bot left" }), el("span", { class: "muted small", text: `${g.points} points · ${g.wins} wins · ${g.games} games` })])))
						: el("p", { class: "empty", text: "Hasn't played." }),
					el("h3", { text: "Owner note" }),
					...noteEditor("user", id, x.note, run),
					el("h3", { text: "Reset" }),
					el("p", { class: "muted small", text: "Deletes their history, likes, follows, playlists, Spotify link, welcome songs and game scores. Premium and blocks stay." }),
					el("button", { type: "button", class: "key key-danger key-small", text: "Reset their data", onclick: (e) => resetUser(e.currentTarget, id, name) }),
				]),
			]),
		]),
	);
}

async function togglePlaylistSongs(button, userId, name) {
	const row = button.closest("li");
	const open = row.nextElementSibling?.classList.contains("pl-songs");
	if (open) {
		row.nextElementSibling.remove();
		button.setAttribute("aria-expanded", "false");
		return;
	}
	await run(button, async () => {
		const playlist = await api(`/api/owner/users/${userId}/playlist?name=${encodeURIComponent(name)}`);
		const songs = el(
			"li",
			{ class: "pl-songs" },
			playlist.songs.length
				? el("ol", {}, playlist.songs.slice(0, 200).map((song) => el("li", {}, [el("span", { class: "row-title", text: song.title }), el("span", { class: "row-sub", text: ` · ${song.author}` })])))
				: el("p", { class: "empty", text: "This playlist is empty." }),
		);
		row.after(songs);
		button.setAttribute("aria-expanded", "true");
	});
}

async function userEdit(button, userId, op, target, done) {
	await run(button, async () => {
		await api("/api/owner/users/edit", { method: "POST", body: { userId, op, target } });
		toast(done);
		await lookupUser(userId);
	});
}

async function resetUser(button, userId, name) {
	if (!(await confirmAction(`Reset ${name}'s data? Their history, likes, follows, playlists, Spotify link, welcome songs and game scores are deleted. This can't be undone.`))) return;
	await run(button, async () => {
		const counts = await api("/api/owner/users/reset", { method: "POST", body: { userId } });
		toast(`Reset: ${counts.plays} plays, ${counts.likes} likes, ${counts.playlists} playlists removed.`);
		await lookupUser(userId);
	});
}

// Live servers asks to open someone's profile.
window.addEventListener("owner:user", (event) => {
	const id = String(event.detail ?? "");
	if (!/^\d{17,20}$/.test(id)) return;
	location.hash = "#/users";
	$("user-id").value = id;
	lookupUser(id).catch(reportError);
});

async function unblock(button, kind, id) {
	await run(button, async () => {
		await api("/api/owner/blocks/remove", { method: "POST", body: { kind, id } });
		toast("Unblocked.");
	});
}

// ---------------------------------------------------------------- premium

async function loadPremium() {
	state.premium = await api("/api/owner/premium");
	renderPremium();
}

function renderPremium() {
	const p = state.premium;
	const codes = p.codes.filter((c) => (state.codesFilter === "used" ? c.redeemedAt : !c.redeemedAt));
	for (const chip of document.querySelectorAll("[data-codes]")) chip.setAttribute("aria-pressed", String(chip.dataset.codes === state.codesFilter));
	$("code-list").replaceChildren(
		...(codes.length
			? codes.map((c) =>
					el("li", {}, [
						el("span", {}, [
							el("span", { class: "code-value", text: c.code }),
							el("span", {
								class: "row-sub",
								text: [
									c.kind === "user" ? "Personal" : "Server",
									c.days ? `${c.days} days` : "Forever",
									c.redeemedAt ? `used ${timeAgo(c.redeemedAt)}${c.kind === "guild" && c.redeemedGuildName ? ` in ${c.redeemedGuildName}` : ""}${c.redeemedBy ? ` by ${c.redeemedBy}` : ""}` : `made ${timeAgo(c.createdAt)}`,
								].join(" · "),
							}),
						]),
						c.redeemedAt
							? null
							: el("span", { class: "row-actions" }, [
									el("button", { type: "button", class: "icon-btn", "aria-label": `Copy ${c.code}`, onclick: () => copyText(c.code).then((ok) => toast(ok ? "Code copied." : "Couldn't copy.")) }, icon(ICONS.copy)),
									el("button", {
										type: "button",
										class: "icon-btn",
										"aria-label": `Delete ${c.code}`,
										onclick: async (e) => {
											await run(e.currentTarget, async () => {
												await api("/api/owner/premium/codes/delete", { method: "POST", body: { code: c.code } });
												toast("Code deleted.");
												await loadPremium();
											});
										},
									}, icon(ICONS.remove)),
								]),
					]),
				)
			: [emptyItem(state.codesFilter === "used" ? "No code has been used yet." : "No unused codes. Make some above.")]),
	);
	const soon = Date.now() + 7 * 86_400_000;
	const premiumRow = (title, sub, entry, kind, id) =>
		el("li", { class: entry.active ? "" : "is-ended" }, [
			el("span", {}, [
				el("span", { class: "row-title", text: title }),
				el("span", { class: "row-sub", text: [sub, expiry(entry.expiresAt), entry.active && entry.expiresAt && entry.expiresAt < soon ? "ends this week" : null].filter(Boolean).join(" · ") }),
			]),
			entry.active
				? el("button", {
						type: "button",
						class: "key key-quiet key-small",
						text: "Remove",
						onclick: async (e) => {
							if (!(await confirmAction(`Remove Premium from ${title}?`))) return;
							await run(e.currentTarget, async () => {
								await api("/api/owner/premium/revoke", { method: "POST", body: { kind, id } });
								toast("Premium removed.");
								await loadPremium();
							});
						},
					})
				: null,
		]);
	$("pg-list").replaceChildren(
		...(p.guilds.length ? p.guilds.map((g) => premiumRow(g.name ?? `Server ${g.guildId}`, g.name ? g.guildId : "Bot not in this server", g, "guild", g.guildId)) : [emptyItem("No server has Premium yet.")]),
	);
	$("pu-list").replaceChildren(...(p.users.length ? p.users.map((u) => premiumRow(u.userId, null, u, "user", u.userId)) : [emptyItem("Nobody has personal Premium yet.")]));
}

for (const chip of document.querySelectorAll("[data-codes]")) {
	chip.addEventListener("click", () => {
		state.codesFilter = chip.dataset.codes;
		renderPremium();
	});
}

$("codes-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	await run(event.submitter, async () => {
		const created = await api("/api/owner/premium/codes", {
			method: "POST",
			body: { count: Number($("codes-count").value), days: $("codes-days").value, kind: $("codes-kind").value },
		});
		const copied = await copyText(created.map((c) => c.code).join("\n"));
		toast(`Made ${created.length} code${created.length === 1 ? "" : "s"}${copied ? " and copied them" : ""}.`);
		state.codesFilter = "unused";
		await loadPremium();
	});
});

$("grant-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const id = $("grant-id").value.trim();
	if (!/^\d{17,20}$/.test(id)) {
		toast("IDs are 17–20 digits.", true);
		return;
	}
	await run(event.submitter, async () => {
		await api("/api/owner/premium/grant", { method: "POST", body: { kind: $("grant-kind").value, id, days: $("grant-days").value } });
		toast("Premium given.");
		$("grant-id").value = "";
		await loadPremium();
	});
});

// ---------------------------------------------------------------- bot control

async function loadBot() {
	state.bot = await api("/api/owner/bot");
	const b = state.bot;
	$("maintenance-banner").hidden = !b.maintenance.enabled;
	$("maint-on").checked = b.maintenance.enabled;
	$("maint-message").value = b.maintenance.message;
	$("presence-status").value = b.presence?.status ?? "online";
	$("presence-type").value = String(b.presence?.type ?? 2);
	$("presence-text").value = b.presence?.activity ?? "";
	state.disabled = new Set(b.disabledCommands);
	renderCommands();
}

function renderCommands() {
	const groups = new Map();
	for (const command of state.bot.commands) {
		if (!groups.has(command.category)) groups.set(command.category, []);
		groups.get(command.category).push(command);
	}
	$("cmd-meta").textContent = `${state.bot.commands.length} commands · ${state.disabled.size} turned off`;
	$("cmd-groups").replaceChildren(
		...[...groups].map(([category, commands]) =>
			el("fieldset", { class: "cmd-group" }, [
				el("legend", { text: category[0].toUpperCase() + category.slice(1) }),
				...commands.map((command) =>
					el("label", { class: "switch cmd-switch", title: command.description }, [
						el("input", {
							type: "checkbox",
							checked: !state.disabled.has(command.name),
							disabled: command.name === "premium",
							onchange: (e) => {
								if (e.currentTarget.checked) state.disabled.delete(command.name);
								else state.disabled.add(command.name);
								$("cmd-meta").textContent = `${state.bot.commands.length} commands · ${state.disabled.size} turned off · not saved`;
							},
						}),
						el("span", { text: command.name }),
					]),
				),
			]),
		),
	);
}

async function patchBot(button, body, message) {
	await run(button, async () => {
		await api("/api/owner/bot", { method: "PATCH", body });
		toast(message);
		await loadBot();
	});
}

$("cmd-save").addEventListener("click", (e) => patchBot(e.currentTarget, { disabledCommands: [...state.disabled] }, "Command changes saved."));

$("presence-form").addEventListener("submit", (event) => {
	event.preventDefault();
	patchBot(event.submitter, { presence: { status: $("presence-status").value, type: Number($("presence-type").value), activity: $("presence-text").value.trim() } }, "Status updated on every shard.");
});

$("presence-reset").addEventListener("click", (e) => patchBot(e.currentTarget, { presence: null }, "Status goes back to the .env default after the next restart."));

$("maint-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const on = $("maint-on").checked;
	patchBot(event.submitter, { maintenance: { enabled: on, message: $("maint-message").value.trim() } }, on ? "Maintenance mode is on." : "Maintenance mode is off.");
});

$("announce-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	if (!(await confirmAction("Send this announcement to every server? It goes to each server's music channel, or its first channel the bot can write in."))) return;
	await run(event.submitter, async () => {
		const result = await api("/api/owner/announce", { method: "POST", body: { title: $("announce-title").value.trim(), message: $("announce-message").value.trim() } });
		toast(`Sent to ${result.sent} server${result.sent === 1 ? "" : "s"}${result.skipped ? `; ${result.skipped} skipped (no channel the bot can write in)` : ""}.`);
		if (result.sent) $("announce-message").value = "";
	});
});

$("stop-all").addEventListener("click", async (event) => {
	if (!(await confirmAction("Stop the music and leave voice in every server? Queues are cleared."))) return;
	await run(event.currentTarget, async () => {
		const result = await api("/api/owner/players/stop-all", { method: "POST", body: {} });
		toast(`Stopped ${result.stopped} player${result.stopped === 1 ? "" : "s"}.`);
	});
});

// ---------------------------------------------------------------- system

async function loadSystem() {
	const s = await api("/api/owner/system");
	$("sys-lede").textContent = s.canRestart
		? `${s.shards.length} shard${s.shards.length === 1 ? "" : "s"} · manager uses ${fmtBytes(s.managerMemory)}`
		: "Running without the sharding manager (bun run dev), so shards can't be restarted from here.";
	$("restart-all").hidden = !s.canRestart;
	const status = new Map((s.shardStatus ?? []).map((x) => [x.id, x]));
	const ids = new Set([...s.shards.map((x) => x.shardId), ...status.keys()]);
	const rows = [...ids].sort((a, b) => a - b).map((id) => {
		const shard = s.shards.find((x) => x.shardId === id);
		const proc = status.get(id);
		const label = shard?.ready ? "Ready" : proc?.alive ? "Starting" : "Offline";
		return el("tr", {}, [
			el("th", { scope: "row", text: `Shard ${id}` }),
			el("td", {}, el("span", { class: "state" }, [el("span", { class: `status-dot ${label === "Ready" ? "is-ok" : label === "Starting" ? "is-wait" : "is-bad"}`, "aria-hidden": "true" }), label])),
			el("td", { class: "num", text: shard ? `${shard.ping} ms` : "–" }),
			el("td", { class: "num", text: shard ? number.format(shard.guilds) : "–" }),
			el("td", { class: "num", text: shard ? `${shard.playing} / ${shard.players}` : "–" }),
			el("td", { class: "num", text: shard ? fmtBytes(shard.memoryRss) : "–" }),
			el("td", { class: "cell-actions" }, s.canRestart ? el("button", { type: "button", class: "key key-quiet key-small", text: "Restart", onclick: (e) => restartShard(e.currentTarget, id) }) : null),
		]);
	});
	$("shard-rows").replaceChildren(...(rows.length ? rows : [emptyRow("No shard is answering.", 7)]));
	renderNodes($("node-cards"), s.nodes, true);
}

async function restartShard(button, shardId) {
	const all = shardId === null;
	if (!(await confirmAction(all ? "Restart every shard? Music stops everywhere for a minute." : `Restart shard ${shardId}? Music stops in its servers for a minute.`))) return;
	await run(button, async () => {
		await api("/api/owner/shards/restart", { method: "POST", body: { shardId } });
		toast(all ? "Restarting all shards. This page keeps working." : `Restarting shard ${shardId}.`);
		setTimeout(() => state.view === "system" && loadSystem().catch(() => {}), 4000);
	});
}

$("restart-all").addEventListener("click", (e) => restartShard(e.currentTarget, null));

async function nodeAction(button, nodeId, op) {
	if (op !== "reconnect" && !(await confirmAction(op === "remove" ? `Remove the node ${nodeId}? Its players move to another node.` : `Disconnect ${nodeId}? Its players move to another node.`))) return;
	await run(button, async () => {
		await api("/api/owner/nodes/action", { method: "POST", body: { nodeId, op } });
		toast(op === "reconnect" ? `Reconnecting ${nodeId}.` : op === "remove" ? `Removed ${nodeId}.` : `Disconnected ${nodeId}.`);
		setTimeout(() => state.view === "system" && loadSystem().catch(() => {}), 1500);
	});
}

$("node-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	await run(event.submitter, async () => {
		await api("/api/owner/nodes/add", {
			method: "POST",
			body: { id: $("node-id").value.trim(), host: $("node-host").value.trim(), port: Number($("node-port").value), authorization: $("node-pass").value, secure: $("node-secure").checked },
		});
		toast("Node added. It connects on every shard.");
		event.target.reset();
		setTimeout(() => loadSystem().catch(() => {}), 1500);
	});
});

// ---------------------------------------------------------------- logs

function logLine(entry) {
	return el("div", { class: `log-line log-${entry.level.toLowerCase()}` }, [
		el("time", { datetime: new Date(entry.at).toISOString(), text: new Date(entry.at).toLocaleTimeString() }),
		el("span", { class: "log-level", text: entry.level }),
		el("span", { class: "log-source", text: entry.source }),
		el("span", { class: "log-msg", text: entry.message }),
	]);
}

async function loadLogs(initial) {
	if (state.logsPaused && !initial) return;
	const level = $("log-level").value;
	const box = $("log-box");
	if (initial) {
		state.lastLogId = 0;
		box.replaceChildren();
	}
	const rows = await api(`/api/owner/logs?level=${encodeURIComponent(level)}${state.lastLogId ? `&after=${state.lastLogId}` : ""}`);
	if (!rows.length) {
		if (initial) box.append(el("p", { class: "empty", text: "No log lines yet." }));
		return;
	}
	const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
	box.querySelector(".empty")?.remove();
	const ordered = [...rows].sort((a, b) => a.id - b.id);
	box.append(...ordered.map(logLine));
	state.lastLogId = ordered.at(-1).id;
	while (box.childElementCount > 1500) box.firstElementChild.remove();
	if (stick || initial) box.scrollTop = box.scrollHeight;
}

$("log-level").addEventListener("change", () => loadLogs(true).catch(reportError));
$("log-pause").addEventListener("click", (e) => {
	state.logsPaused = !state.logsPaused;
	e.currentTarget.setAttribute("aria-pressed", String(state.logsPaused));
	e.currentTarget.textContent = state.logsPaused ? "Resume" : "Pause";
});
$("log-copy").addEventListener("click", async () => {
	const text = [...$("log-box").querySelectorAll(".log-line")].map((line) => line.textContent && [...line.children].map((c) => c.textContent).join("  ")).join("\n");
	toast((await copyText(text)) ? "Log lines copied." : "Couldn't copy.");
});

// ---------------------------------------------------------------- audit + sessions

async function loadAudit() {
	const rows = await api("/api/owner/audit");
	$("audit-rows").replaceChildren(
		...(rows.length
			? rows.map((r) =>
					el("tr", {}, [
						el("td", {}, el("time", { datetime: new Date(r.at).toISOString(), title: new Date(r.at).toLocaleString(), text: timeAgo(r.at) })),
						el("td", { text: r.actorName ?? r.actorId ?? "Unknown" }),
						el("td", {}, el("code", { text: r.action })),
						el("td", { text: r.target ?? "–" }),
						el("td", { class: "cell-detail", text: r.detail ?? "" }),
					]),
				)
			: [emptyRow("No changes yet. Everything done from the dashboard shows up here.", 5)]),
	);
}

function describeAgent(agent) {
	if (!agent) return "Unknown browser";
	const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : /curl|bun|node/i.test(agent) ? "Script" : "Browser";
	const os = /Windows/.test(agent) ? "Windows" : /Android/.test(agent) ? "Android" : /iPhone|iPad/.test(agent) ? "iOS" : /Mac OS/.test(agent) ? "macOS" : /Linux/.test(agent) ? "Linux" : "";
	return os ? `${browser} on ${os}` : browser;
}

async function loadSessions() {
	const sessions = await api("/api/owner/sessions");
	$("session-list").replaceChildren(
		...sessions.map((s) =>
			el("li", { class: "session glass" }, [
				avatar(s.avatarUrl, s.name, 40),
				el("div", { class: "session-text" }, [
					el("span", { class: "row-title", text: s.current ? `${s.name} (you, this browser)` : s.name }),
					el("span", { class: "row-sub", text: [s.kind === "password" ? "Password" : "Discord", describeAgent(s.userAgent), s.ip, `signed in ${timeAgo(s.createdAt)}`, `active ${timeAgo(s.lastSeen)}`].join(" · ") }),
				]),
				s.current
					? null
					: el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Sign out",
							onclick: async (e) => {
								if (!(await confirmAction(`Sign ${s.name} out of the dashboard?`))) return;
								await run(e.currentTarget, async () => {
									await api("/api/owner/sessions/revoke", { method: "POST", body: { id: s.id } });
									toast(`Signed ${s.name} out.`);
									await loadSessions();
								});
							},
						}),
			]),
		),
	);
}

// ---------------------------------------------------------------- status notices

const NOTICE_KIND = { maintenance: "Planned maintenance", incident: "Known issue", info: "News" };
const NOTICE_IMPACT = { down: "Bot down", partial: "Some features affected", none: "No downtime" };
const NOTICE_STATE = { upcoming: "Upcoming", active: "Happening now", over: "Ended" };
const NOTICE_PART = { bot: "Bot commands", music: "Music playback", dashboard: "Dashboard", website: "Website" };

/** A timestamp as the value a datetime-local input wants (local time, minutes). */
const toLocalInput = (ms) => {
	const d = new Date(ms);
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const noticeWhen = (n) => {
	const start = `${formatDate(n.startsAt)}, ${formatClock(n.startsAt)}`;
	if (n.endedAt) return `${start} · ended ${formatDate(n.endedAt)}, ${formatClock(n.endedAt)}`;
	if (!n.endsAt) return `From ${start}, until ended`;
	const sameDay = new Date(n.startsAt).toDateString() === new Date(n.endsAt).toDateString();
	return `${start} to ${sameDay ? formatClock(n.endsAt) : `${formatDate(n.endsAt)}, ${formatClock(n.endsAt)}`}`;
};

function resetNoticeForm() {
	state.editingNotice = null;
	$("notice-form").reset();
	const start = new Date(Date.now() + 3_600_000);
	start.setMinutes(0, 0, 0);
	$("notice-start").value = toLocalInput(start.getTime());
	$("notice-end").value = toLocalInput(start.getTime() + 3_600_000);
	$("notice-form-h").textContent = "New notice";
	$("notice-submit").textContent = "Post notice";
	$("notice-cancel").hidden = true;
}

const updateTime = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** The small "Add update" form under a notice. */
function updateForm(n) {
	const id = `nu-${n.id}`;
	const message = el("textarea", { id, rows: "2", maxlength: "600", required: "", placeholder: n.state === "over" ? "Anything to add?" : "We're moving the data now. About 30 minutes left." });
	const resolve = el("input", { type: "checkbox" });
	const alert = el("input", { type: "checkbox" });
	const submit = el("button", { type: "submit", class: "key key-small key-primary", text: "Post update" });
	const form = el("form", { class: "notice-update-form", hidden: "" }, [
		el("label", { for: id, text: "Update" }),
		message,
		n.state === "over" ? null : el("label", { class: "check" }, [resolve, " This ends the notice (resolved)"]),
		el("label", { class: "check" }, [alert, " Send it to servers playing now"]),
		el("div", { class: "form-actions" }, [submit]),
	]);
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		run(submit, async () => {
			const result = await api("/api/owner/notices/updates", {
				method: "POST",
				body: { id: n.id, message: message.value.trim(), resolve: resolve.checked, alert: alert.checked },
			});
			toast(`${resolve.checked ? "Resolved" : "Update posted"}${result.sent !== null ? `. Sent to ${result.sent} ${result.sent === 1 ? "server" : "servers"}` : ""}.`);
			await loadNotices();
		});
	});
	return form;
}

function editNotice(n) {
	state.editingNotice = n.id;
	$("notice-kind").value = n.kind;
	$("notice-impact").value = n.impact;
	$("notice-title").value = n.title;
	$("notice-message").value = n.message;
	$("notice-start").value = toLocalInput(n.startsAt);
	$("notice-end").value = n.endsAt ? toLocalInput(n.endsAt) : "";
	for (const box of document.querySelectorAll("[name=notice-part]")) box.checked = n.parts.includes(box.value);
	$("notice-form-h").textContent = "Edit notice";
	$("notice-submit").textContent = "Save changes";
	$("notice-cancel").hidden = false;
	$("notice-title").focus();
}

async function loadNotices() {
	const notices = await api("/api/owner/notices");
	const list = $("notice-list");
	if (!notices.length) {
		list.replaceChildren(emptyItem("No notices yet. Post one when you plan downtime."));
		return;
	}
	list.replaceChildren(
		...notices.map((n) =>
			el("li", { class: `notice-item is-${n.state}` }, [
				el("div", { class: "notice-item-head" }, [
					el("span", { class: `pill notice-state is-${n.state}`, text: NOTICE_STATE[n.state] }),
					el("span", { class: "muted small", text: `${NOTICE_KIND[n.kind]} · ${NOTICE_IMPACT[n.impact]}` }),
				]),
				el("span", { class: "row-title", text: n.title }),
				el("p", { class: "notice-item-msg", text: n.message }),
				el("span", { class: "row-sub", text: `${noticeWhen(n)} · ${n.parts.map((p) => NOTICE_PART[p]).join(", ")}` }),
				n.updates.length
					? el(
							"ol",
							{ class: "notice-timeline", "aria-label": "Updates" },
							n.updates.map((u) =>
								el("li", { "data-kind": u.kind }, [
									el("span", { class: "notice-timeline-when", text: `${u.kind === "resolved" ? "Resolved" : "Update"} · ${updateTime.format(u.at)}` }),
									el("span", { text: u.message }),
								]),
							),
						)
					: null,
				updateForm(n),
				el("div", { class: "notice-item-actions" }, [
					el("button", {
						type: "button",
						class: "key key-quiet key-small",
						text: "Add update",
						onclick: (e) => {
							const form = e.currentTarget.closest(".notice-item").querySelector(".notice-update-form");
							form.hidden = !form.hidden;
							if (!form.hidden) form.querySelector("textarea").focus();
						},
					}),
					el("button", {
						type: "button",
						class: "key key-quiet key-small",
						text: "Send to Discord",
						onclick: (e) =>
							run(e.currentTarget, async () => {
								if (!(await confirmAction(`Send "${n.title}" to the music channel of every server playing now?`))) return;
								const result = await api("/api/owner/notices/alert", { method: "POST", body: { id: n.id } });
								toast(`Sent to ${result.sent} ${result.sent === 1 ? "server" : "servers"}.`);
							}),
					}),
					el("button", { type: "button", class: "key key-quiet key-small", text: "Edit", onclick: () => editNotice(n) }),
					n.state === "over"
						? null
						: el("button", {
								type: "button",
								class: "key key-quiet key-small",
								text: n.state === "upcoming" ? "Call off" : "End now",
								onclick: (e) =>
									run(e.currentTarget, async () => {
										await api("/api/owner/notices/end", { method: "POST", body: { id: n.id } });
										toast(n.state === "upcoming" ? "Called off." : "Ended. The status page shows it as over.");
										await loadNotices();
									}),
							}),
					el("button", {
						type: "button",
						class: "key key-small key-danger",
						text: "Delete",
						onclick: (e) =>
							run(e.currentTarget, async () => {
								if (!(await confirmAction(`Delete "${n.title}"? It disappears from the status page history too.`))) return;
								await api("/api/owner/notices/delete", { method: "POST", body: { id: n.id } });
								if (state.editingNotice === n.id) resetNoticeForm();
								toast("Deleted.");
								await loadNotices();
							}),
					}),
				]),
			]),
		),
	);
}

$("notice-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const startsAt = new Date($("notice-start").value).getTime();
	const endValue = $("notice-end").value;
	const body = {
		kind: $("notice-kind").value,
		impact: $("notice-impact").value,
		title: $("notice-title").value.trim(),
		message: $("notice-message").value.trim(),
		startsAt,
		endsAt: endValue ? new Date(endValue).getTime() : null,
		parts: [...document.querySelectorAll("[name=notice-part]:checked")].map((box) => box.value),
		alert: $("notice-alert").checked,
	};
	const editing = state.editingNotice;
	run($("notice-submit"), async () => {
		const result = await api("/api/owner/notices", { method: editing ? "PATCH" : "POST", body: editing ? { ...body, id: editing } : body });
		const sent = typeof result.sent === "number" ? ` Sent to ${result.sent} ${result.sent === 1 ? "server" : "servers"} playing now.` : "";
		toast(editing ? "Saved." : `Posted. It's on the status page now.${sent}`);
		resetNoticeForm();
		await loadNotices();
	});
});
$("notice-cancel").addEventListener("click", resetNoticeForm);
$("notice-tz").textContent = Intl.DateTimeFormat().resolvedOptions().timeZone;
resetNoticeForm();

// ---------------------------------------------------------------- routing

const LOADERS = {
	live: { load: loadLive, every: LIVE_MS },
	overview: { load: loadOverview, every: LIVE_MS },
	analytics: { load: loadAnalytics },
	leaderboards: { load: loadLeaderboards },
	servers: { load: loadServers },
	users: { load: async () => {} },
	blocked: { load: loadBlocked },
	premium: { load: loadPremium },
	bot: { load: loadBot },
	notices: { load: loadNotices, every: 30_000 },
	system: { load: loadSystem, every: 10_000 },
	logs: { load: () => loadLogs(false), first: () => loadLogs(true), every: LOG_MS },
	audit: { load: loadAudit },
	sessions: { load: loadSessions },
};

function loadView() {
	const loader = LOADERS[state.view];
	const view = $(`view-${state.view}`);
	view.classList.add("is-loading");
	return (loader.first ?? loader.load)()
		.catch(reportError)
		.finally(() => view.classList.remove("is-loading"));
}

function route() {
	const name = location.hash.replace(/^#\//, "") || "live";
	state.view = LOADERS[name] ? name : "live";
	hideTip();
	for (const section of document.querySelectorAll(".view")) section.hidden = section.id !== `view-${state.view}`;
	for (const link of document.querySelectorAll("#owner-nav a")) link.setAttribute("aria-current", link.dataset.view === state.view ? "page" : "false");
	clearInterval(state.timer);
	loadView();
	const every = LOADERS[state.view].every;
	if (every) {
		state.timer = setInterval(() => {
			if (document.hidden) return;
			LOADERS[state.view].load().catch(() => {});
		}, every);
	}
	$(`view-${state.view}`).querySelector("h1")?.focus({ preventScroll: true });
}

let resizeTimer;
window.addEventListener("resize", () => {
	clearTimeout(resizeTimer);
	resizeTimer = setTimeout(() => {
		if (state.view === "overview" || state.view === "analytics") loadView();
	}, 200);
});

// ---------------------------------------------------------------- start

function deny(text) {
	$("app").hidden = true;
	$("denied").hidden = false;
	if (text) $("denied-text").textContent = text;
}

async function start() {
	setUnauthorizedHandler(() => deny("Your session ended. Sign in again from the dashboard."));
	try {
		state.session = await api("/api/session");
	} catch {
		deny("Can't reach the bot. Is it running?");
		return;
	}
	if (!state.session.authenticated) {
		deny("Sign in with Discord on the dashboard first.");
		return;
	}
	if (!state.session.ownerPanel) {
		deny(state.session.isOwner ? "The Control Center needs a Discord sign-in by an account in OWNER_IDS. The dashboard password doesn't open it." : "Only bot owners can open the Control Center.");
		return;
	}
	const user = state.session.user;
	$("user-name").textContent = user.name;
	if (safeImage(user.avatarUrl)) $("user-avatar").src = user.avatarUrl;
	for (const h1 of document.querySelectorAll(".view h1")) h1.tabIndex = -1;
	api("/api/overview")
		.then((overview) => {
			if (overview.bot?.name) $("bot-name").textContent = overview.bot.name;
			if (safeImage(overview.bot?.avatarUrl)) $("bot-avatar").src = overview.bot.avatarUrl;
		})
		.catch(() => {});
	$("app").hidden = false;
	renderRangeGroups();
	initLive({ run, confirm: confirmAction });
	initBlocked({ run, confirm: confirmAction });
	window.addEventListener("hashchange", route);
	route();
}

start();
