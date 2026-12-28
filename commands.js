// Commands page: every command, read from the bot, searchable and grouped by category.

import { $, el, getJson, initSite } from "/site.js";

const CATEGORY_NAMES = {
	music: "Music",
	filters: "Sound effects",
	playlist: "Playlists",
	config: "Server settings",
	info: "Info",
};
const CATEGORY_ORDER = ["music", "playlist", "filters", "config", "info"];
const PREMIUM_COMMANDS = new Set(["autoplay", "247", "noprefix"]);

const state = { commands: [], category: "all", query: "" };

const rank = (category) => {
	const index = CATEGORY_ORDER.indexOf(category);
	return index < 0 ? 99 : index;
};
const categoryName = (category) => CATEGORY_NAMES[category] ?? category.charAt(0).toUpperCase() + category.slice(1);

function commandItem(command) {
	const meta = [];
	if (command.aliases?.length) meta.push(`Also: ${command.aliases.join(", ")}`);
	if (command.examples?.length) meta.push(`Example: /${command.examples[0]}`);
	return el("li", {}, [
		el("p", { class: "cmd-name" }, [
			el("code", { text: `/${command.name}` }),
			PREMIUM_COMMANDS.has(command.name) ? el("span", { class: "cmd-premium", text: "Premium" }) : null,
		]),
		el("p", { class: "cmd-desc", text: command.description || "No description yet." }),
		meta.length ? el("p", { class: "cmd-meta", text: meta.join(". ") }) : null,
	]);
}

function render() {
	const query = state.query.toLowerCase();
	const shown = state.commands.filter(
		(command) =>
			(state.category === "all" || command.category === state.category) &&
			(!query ||
				command.name.includes(query) ||
				command.description.toLowerCase().includes(query) ||
				(command.aliases ?? []).some((alias) => alias.includes(query))),
	);
	const groups = new Map();
	for (const command of shown) {
		if (!groups.has(command.category)) groups.set(command.category, []);
		groups.get(command.category).push(command);
	}
	const ordered = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
	$("cmd-groups").replaceChildren(
		...ordered.map((category) =>
			el("section", { class: "cmd-group", "aria-labelledby": `cat-${category}` }, [
				el("h2", { id: `cat-${category}`, text: `${categoryName(category)} (${groups.get(category).length})` }),
				el("ul", { class: "cmd-list" }, groups.get(category).map(commandItem)),
			]),
		),
	);
	$("cmd-count").textContent = shown.length
		? `${shown.length} of ${state.commands.length} commands`
		: `No commands match “${state.query}”. Try another word.`;
}

function renderCategories() {
	const categories = [...new Set(state.commands.map((command) => command.category))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
	const chip = (id, label) =>
		el(
			"button",
			{
				type: "button",
				class: "chip",
				"aria-pressed": String(state.category === id),
				onclick: () => {
					state.category = id;
					for (const other of $("cmd-cats").children) other.setAttribute("aria-pressed", String(other.dataset.cat === id));
					render();
				},
				"data-cat": id,
			},
			label,
		);
	$("cmd-cats").replaceChildren(chip("all", "All"), ...categories.map((category) => chip(category, categoryName(category))));
}

$("cmd-search").addEventListener("input", () => {
	state.query = $("cmd-search").value.trim();
	render();
});

initSite();
getJson("/api/public/commands")
	.then((commands) => {
		state.commands = commands;
		if (!commands.length) {
			$("cmd-count").textContent = "The command list shows up once the bot is online.";
			return;
		}
		renderCategories();
		render();
	})
	.catch((error) => {
		$("cmd-count").textContent = error.message;
	});
