// Status page: live state of the bot and its music nodes, 90 days of uptime bars and recent incidents.
// Refreshes every 60 seconds while the page is open.

import { $, el, getJson, initSite, svg } from "/site.js";

const CHECK = "M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6 11-11-1.4-1.4z";
const CROSS = "M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z";
const WARN = "M11 7h2v7h-2zm0 9h2v2h-2z";

const BANNER = {
	up: { text: "All systems normal", icon: CHECK },
	degraded: { text: "Some parts are slow or down", icon: WARN },
	down: { text: "Music is down right now", icon: CROSS },
	maintenance: { text: "Down for maintenance", icon: WARN },
};

const NOTICE_KIND = { maintenance: "Planned maintenance", incident: "Known issue", info: "News" };
const NOTICE_IMPACT = { down: "The bot will be down", partial: "Some features won't work", none: "No downtime" };
const NOTICE_PART = { bot: "bot commands", music: "music playback", dashboard: "the dashboard", website: "the website" };
const when = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });

/** "1 server", "2,048 servers". */
const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

function untilText(ms) {
	const minutes = Math.max(1, Math.round(ms / 60_000));
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} h`;
	return `${Math.round(hours / 24)} days`;
}

function noticeTimes(n) {
	const sameDay = n.endsAt && new Date(n.startsAt).toDateString() === new Date(n.endsAt).toDateString();
	const start = when.format(n.startsAt);
	if (n.state === "over") {
		const end = n.endedAt ?? n.endsAt;
		return `${start} to ${end ? (sameDay ? clock.format(end) : when.format(end)) : "?"}`;
	}
	if (!n.endsAt) return `From ${start} (${clock.formatToParts(n.startsAt).find((p) => p.type === "timeZoneName")?.value ?? ""}) until we post an update`;
	return `${start} to ${sameDay ? clock.format(n.endsAt) : when.format(n.endsAt)}`;
}

function noticeCard(n) {
	const now = Date.now();
	const tag =
		n.state === "active"
			? n.endsAt
				? `Happening now · back in about ${untilText(n.endsAt - now)}`
				: "Happening now"
			: n.state === "upcoming"
				? `Starts in ${untilText(n.startsAt - now)}`
				: n.endedAt
					? "Ended"
					: "Over";
	return el("li", { class: "notice-card", "data-state": n.state, "data-impact": n.impact }, [
		el("p", { class: "notice-tag" }, [el("strong", { text: NOTICE_KIND[n.kind] ?? "Notice" }), ` · ${tag}`]),
		el("h3", { text: n.title }),
		el("p", { class: "notice-msg", text: n.message }),
		el("p", { class: "notice-meta", text: `${noticeTimes(n)}. ${NOTICE_IMPACT[n.impact]}${n.parts.length ? `: ${n.parts.map((p) => NOTICE_PART[p]).join(", ")}` : ""}.` }),
		n.updates?.length
			? el(
					"ol",
					{ class: "notice-updates", "aria-label": "Updates, newest first" },
					n.updates.map((u) =>
						el("li", { "data-kind": u.kind }, [
							el("time", { datetime: new Date(u.at).toISOString(), text: `${u.kind === "resolved" ? "Resolved" : "Update"}, ${updateTime.format(u.at)}` }),
							el("span", { text: u.message }),
						]),
					),
				)
			: null,
	]);
}

const updateTime = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function renderNotices(notices) {
	const current = [...notices.active, ...notices.upcoming];
	$("notices-section").hidden = current.length === 0;
	$("notices").replaceChildren(...current.map(noticeCard));
	$("past-notices").hidden = notices.past.length === 0;
	$("past-notice-list").replaceChildren(...notices.past.map(noticeCard));
}

const percent = (value) => (value === null || value === undefined ? "Not tracked yet" : `${(Math.floor(value * 10000) / 100).toFixed(2)}%`);
const levelOf = (value) => (value === null ? "none" : value >= 0.995 ? "good" : value >= 0.95 ? "warn" : "bad");
const LEVEL_TEXT = { good: "Up", warn: "Some downtime", bad: "Major downtime", none: "Not tracked" };

function duration(ms) {
	const minutes = Math.round(ms / 60_000);
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	if (hours < 48) return `${hours} h ${minutes % 60} min`;
	return `${Math.floor(hours / 24)} days`;
}

const formatDay = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const formatTime = (timestamp) => new Date(timestamp).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function component(name, meta, up) {
	return el("li", {}, [
		el("span", { class: "component-name", text: name }),
		el("span", { class: "component-state", "data-state": up ? "up" : "down" }, [svg(up ? CHECK : CROSS, 18), up ? "Working" : "Down"]),
		el("span", { class: "component-meta", text: meta }),
	]);
}

// ---------------------------------------------------------------- uptime bars, with a tooltip and a table view

const tip = el("div", { class: "tip", role: "tooltip", hidden: true });
document.body.append(tip);

function showTip(target, text) {
	tip.textContent = text;
	tip.hidden = false;
	const box = target.getBoundingClientRect();
	const width = tip.offsetWidth;
	const left = Math.min(Math.max(8, box.left + box.width / 2 - width / 2), innerWidth - width - 8);
	tip.style.left = `${left}px`;
	tip.style.top = `${Math.max(8, box.top - tip.offsetHeight - 8)}px`;
}

const hideTip = () => {
	tip.hidden = true;
};

function uptimeRow(container, title, key, days, uptime) {
	const bars = el("div", { class: "uptime-bars", role: "list", "aria-label": `${title}, one bar per day` });
	for (const day of days) {
		const value = day[key];
		const level = levelOf(value);
		const label = `${formatDay(day.date)}: ${value === null ? "not tracked yet" : `${percent(value)} up, ${LEVEL_TEXT[level].toLowerCase()}`}`;
		const bar = el("button", { type: "button", role: "listitem", "data-level": level === "none" ? null : level, "aria-label": label });
		bar.addEventListener("mouseenter", () => showTip(bar, label));
		bar.addEventListener("focus", () => showTip(bar, label));
		bar.addEventListener("mouseleave", hideTip);
		bar.addEventListener("blur", hideTip);
		bars.append(bar);
	}
	const table = el("table", { class: "data-table", hidden: true }, [
		el("caption", { class: "sr-only", text: `${title} by day` }),
		el("thead", {}, el("tr", {}, [el("th", { scope: "col", text: "Day (UTC)" }), el("th", { scope: "col", text: "Up" })])),
		el(
			"tbody",
			{},
			[...days].reverse().map((day) => el("tr", {}, [el("td", { text: formatDay(day.date) }), el("td", { text: percent(day[key]) })])),
		),
	]);
	const toggle = el("button", { type: "button", class: "table-toggle", "aria-expanded": "false" }, "Show as a table");
	toggle.addEventListener("click", () => {
		table.hidden = !table.hidden;
		toggle.setAttribute("aria-expanded", String(!table.hidden));
		toggle.textContent = table.hidden ? "Show as a table" : "Hide the table";
	});
	container.replaceChildren(
		el("div", { class: "uptime-head" }, [
			el("h3", { text: title }),
			el("span", { text: uptime.d90 === null ? "No history yet" : `${percent(uptime.d90)} over 90 days, ${percent(uptime.d30)} over 30` }),
		]),
		bars,
		el("div", { class: "uptime-scale", "aria-hidden": "true" }, [
			el("span", { class: "scale-long", text: "90 days ago" }),
			el("span", { class: "scale-short", text: "30 days ago" }),
			el("span", { text: "Today" }),
		]),
		toggle,
		table,
	);
}

// ---------------------------------------------------------------- render

function render(status) {
	const notices = status.notices ?? { active: [], upcoming: [], past: [] };
	// A notice that's on now sets the banner when the checks themselves look fine.
	const live = notices.active.find((n) => n.impact !== "none");
	let overall = status.overall;
	let text = (BANNER[overall] ?? BANNER.up).text;
	if (overall === "up" && live) {
		overall = live.impact === "down" ? (live.kind === "maintenance" ? "maintenance" : "down") : "degraded";
		text = live.kind === "maintenance" ? (live.impact === "down" ? "Down for planned maintenance" : "Planned maintenance under way") : live.title;
	}
	const banner = BANNER[overall] ?? BANNER.up;
	$("status-banner").dataset.state = overall;
	$("status-banner").querySelector(".status-icon").replaceChildren(svg(banner.icon, 22));
	$("status-text").textContent = text;
	renderNotices(notices);
	$("status-sub").textContent = status.maintenance
		? status.maintenance
		: live
			? `${live.title}. ${live.message}`
			: status.bot.servers
			? `In ${count(status.bot.servers, "server")}, playing in ${status.bot.playing.toLocaleString()} right now${status.bot.ping !== null ? `. Discord ping ${Math.round(status.bot.ping)} ms` : ""}.`
			: "";

	const items = [
		component(
			"Discord bot",
			`${status.shards.filter((shard) => shard.ready).length} of ${status.shards.length} ${status.shards.length === 1 ? "shard" : "shards"} online`,
			status.shards.length > 0 && status.shards.every((shard) => shard.ready),
		),
	];
	if (status.shards.length > 1) {
		for (const shard of status.shards) {
			items.push(component(`Shard ${shard.id}`, shard.ready ? `${count(shard.servers, "server")}, ${Math.round(shard.ping)} ms` : "Offline", shard.ready));
		}
	}
	for (const node of status.nodes) {
		items.push(component(node.name, node.connected ? `${count(node.players, "player")}${node.ping !== null ? `, ${Math.round(node.ping)} ms` : ""}` : "Not connected", node.connected));
	}
	items.push(component("Website and dashboard", "You're looking at it", true));
	$("components").replaceChildren(...items);

	uptimeRow($("uptime-bot"), "Discord bot", "bot", status.days, status.uptime.bot);
	uptimeRow($("uptime-music"), "Music playback", "music", status.days, status.uptime.music);

	$("incidents").replaceChildren(
		...status.incidents.map((incident) =>
			el("li", { "data-open": incident.end === null ? "true" : "false" }, [
				el("p", {}, el("strong", { text: incident.kind === "bot" ? "The bot was offline" : "Music couldn't play (no music node)" })),
				el("p", {
					text:
						incident.end === null
							? `Started ${formatTime(incident.start)}, still going (${duration(Date.now() - incident.start)} so far).`
							: `${formatTime(incident.start)} for ${duration(incident.end - incident.start)}.`,
				}),
			]),
		),
	);
	if (!status.incidents.length) $("incidents").replaceChildren(el("li", { class: "empty-note", text: "No incidents in the last 14 days." }));
	$("status-updated").textContent = `Updated ${new Date(status.updatedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}. This page refreshes every minute.`;
}

async function load() {
	try {
		render(await getJson("/api/public/status"));
	} catch (error) {
		$("status-banner").dataset.state = "down";
		$("status-text").textContent = "Couldn't reach the status service";
		$("status-sub").textContent = error.message;
	}
}

initSite();
load();
setInterval(() => {
	if (!document.hidden) load();
}, 60_000);
