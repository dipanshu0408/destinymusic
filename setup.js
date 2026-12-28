// Destiny Music: the Server setup page (#/guild/<id>/setup), for server managers.
// DJ mode and roles, the song request channel, music rules, vote to skip, and per-server commands.
import { $, api, copyText, el, icon, reportError, timeAgo, toast } from "/common.js";

const s = { guildId: null, view: null, busy: false };

const setupApi = (resource, options) => api(`/api/guilds/${s.guildId}/${resource}`, options);

export async function openSetup(guildId, guildName) {
	s.guildId = guildId;
	s.view = null;
	$("setup-back").href = `#/guild/${guildId}`;
	$("setup-lede").textContent = guildName ? `Rules and roles for ${guildName}.` : "Rules and roles for this server.";
	for (const id of ["rules-error", "vote-error", "cmd-error"]) $(id).textContent = "";
	$("api-key-new").hidden = true;
	try {
		render(await setupApi("setup"));
		renderDev(await setupApi("apikeys"));
	} catch (error) {
		reportError(error);
		if (error.status === 403) location.hash = `#/guild/${guildId}`;
	}
}

function render(view) {
	s.view = view;
	renderDj(view);
	renderRolePerms(view);
	renderRequestChannel(view);
	renderNoPrefix(view);
	renderRules(view);
	renderCommands(view);
}

// ---------------------------------------------------------------- DJ

function renderDj(view) {
	$("dj-mode").checked = view.dj.mode;
	const chips = $("dj-roles");
	chips.replaceChildren(
		...(view.dj.roles.length
			? view.dj.roles.map((role) =>
					el("li", { class: "chip" }, [
						el("span", { class: "role-dot", vars: { "--role": role.color ?? "var(--ink-dim)" }, "aria-hidden": "true" }),
						el("span", { text: role.name }),
						el(
							"button",
							{
								type: "button",
								class: "chip-remove",
								"aria-label": `Remove the DJ role ${role.name}`,
								onclick: () => changeDjRole("remove", role.id),
							},
							icon("M6.4 5L12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z"),
						),
					]),
				)
			: [el("li", { class: "muted small", text: "No DJ roles yet: only people with Manage Server count as DJs." })]),
	);
	const taken = new Set(view.dj.roles.map((r) => r.id));
	const free = view.roles.filter((r) => !taken.has(r.id));
	const pick = $("dj-role-pick");
	pick.replaceChildren(
		...(free.length ? free.map((r) => el("option", { value: r.id, text: r.name })) : [el("option", { value: "", text: "No more roles" })]),
	);
	const full = view.dj.roles.length >= view.dj.maxRoles;
	pick.disabled = !free.length || full;
	$("dj-add").querySelector("button").disabled = !free.length || full;
}

async function changeDjRole(op, roleId) {
	try {
		render(await setupApi("djroles", { method: "POST", body: { op, roleId } }));
		toast(op === "add" ? "DJ role added." : "DJ role removed.");
	} catch (error) {
		reportError(error);
	}
}

$("dj-add").addEventListener("submit", (event) => {
	event.preventDefault();
	const roleId = $("dj-role-pick").value;
	if (roleId) changeDjRole("add", roleId);
});

$("dj-mode").addEventListener("change", async (event) => {
	const input = event.currentTarget;
	input.disabled = true;
	try {
		await setupApi("settings", { method: "PATCH", body: { djMode: input.checked } });
		toast(input.checked ? "DJ mode is on." : "DJ mode is off.");
	} catch (error) {
		input.checked = !input.checked;
		reportError(error);
	} finally {
		input.disabled = false;
	}
});

// ---------------------------------------------------------------- dashboard permissions by role

const REMOVE_ICON = "M6.4 5L12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z";

function renderRolePerms(view) {
	const box = $("role-perms");
	box.replaceChildren(
		...view.rolePerms.map((permission) => {
			const taken = new Set(permission.roles.map((role) => role.id));
			const free = view.roles.filter((role) => !taken.has(role.id));
			const full = permission.roles.length >= view.maxRolePerms;
			const pickId = `rp-pick-${permission.key}`;
			const pick = el(
				"select",
				{ id: pickId, disabled: !free.length || full },
				free.length ? free.map((role) => el("option", { value: role.id, text: role.name })) : [el("option", { value: "", text: "No more roles" })],
			);
			const form = el("form", { class: "inline-form" }, [
				el("label", { for: pickId, class: "visually-hidden", text: `Role for ${permission.name}` }),
				pick,
				el("button", { type: "submit", class: "key key-small", disabled: !free.length || full, text: "Add role" }),
			]);
			form.addEventListener("submit", (event) => {
				event.preventDefault();
				if (pick.value) changeRolePerm("add", permission.key, pick.value);
			});
			return el("div", { class: "role-perm" }, [
				el("h3", { class: "setup-sub", text: permission.name }),
				el(
					"ul",
					{ class: "chips", "aria-live": "polite" },
					permission.roles.length
						? permission.roles.map((role) =>
								el("li", { class: "chip" }, [
									el("span", { class: "role-dot", vars: { "--role": role.color ?? "var(--ink-dim)" }, "aria-hidden": "true" }),
									el("span", { text: role.name }),
									el(
										"button",
										{ type: "button", class: "chip-remove", "aria-label": `Remove ${role.name} from ${permission.name}`, onclick: () => changeRolePerm("remove", permission.key, role.id) },
										icon(REMOVE_ICON),
									),
								]),
							)
						: [el("li", { class: "muted small", text: "Usual rule" })],
				),
				form,
			]);
		}),
	);
}

async function changeRolePerm(op, permission, roleId) {
	try {
		render(await setupApi("roleperms", { method: "POST", body: { op, permission, roleId } }));
		toast(op === "add" ? "Role added." : "Role removed.");
	} catch (error) {
		reportError(error);
	}
}

// ---------------------------------------------------------------- developer API

const dev = { keys: [], webhooks: [], max: 5, maxWebhooks: 3 };

function renderDev(data) {
	if (data.keys) dev.keys = data.keys;
	if (data.webhooks) dev.webhooks = data.webhooks;
	if (data.max) dev.max = data.max;
	if (data.maxWebhooks) dev.maxWebhooks = data.maxWebhooks;
	$("api-keys").replaceChildren(
		...(dev.keys.length
			? dev.keys.map((key) =>
					el("li", { class: "dev-row" }, [
						el("span", {}, [el("strong", { text: key.name }), " ", el("code", { text: `${key.hint}…` })]),
						el("span", { class: "muted small", text: `${key.scope === "control" ? "Read and control" : "Read only"} · ${key.lastUsedAt ? `used ${timeAgo(key.lastUsedAt)}` : "never used"}` }),
						el("button", { type: "button", class: "key key-small key-quiet", text: "Revoke", onclick: () => devCall("apikeys", { op: "revoke", id: key.id }, "Key revoked.") }),
					]),
				)
			: [el("li", { class: "muted small", text: "No keys yet." })]),
	);
	$("api-key-add").querySelector("button").disabled = dev.keys.length >= dev.max;
	$("webhooks").replaceChildren(
		...(dev.webhooks.length
			? dev.webhooks.map((hook) =>
					el("li", { class: "dev-row" }, [
						el("code", { class: "dev-url", text: hook.url }),
						el("span", {
							class: "muted small",
							text: hook.paused ? "Paused after 10 failures: test it to resume" : hook.lastAt ? `last answer ${hook.lastStatus || "none"} · ${timeAgo(hook.lastAt)}` : "not sent yet",
						}),
						el("span", { class: "dev-actions" }, [
							el("button", { type: "button", class: "key key-small key-quiet", text: "Test", onclick: () => devCall("webhooks", { op: "test", id: hook.id }, "Test sent: the webhook answered.") }),
							el("button", { type: "button", class: "key key-small key-quiet", text: "Remove", onclick: () => devCall("webhooks", { op: "remove", id: hook.id }, "Webhook removed.") }),
						]),
					]),
				)
			: [el("li", { class: "muted small", text: "No webhooks yet." })]),
	);
	$("webhook-add").querySelector("button").disabled = dev.webhooks.length >= dev.maxWebhooks;
}

/** Shows a key or secret once, with a copy button. */
function showSecret(label, value) {
	const box = $("api-key-new");
	box.replaceChildren(
		el("span", { text: `${label} (shown once): ` }),
		el("code", { text: value }),
		" ",
		el("button", { type: "button", class: "key key-small", text: "Copy", onclick: () => copyText(value).then(() => toast("Copied.")) }),
	);
	box.hidden = false;
}

async function devCall(resource, body, done) {
	try {
		const data = await setupApi(resource, { method: "POST", body });
		renderDev(data);
		if (data.key) showSecret("Your new key", data.key);
		if (data.secret) showSecret("Webhook secret", data.secret);
		toast(done);
	} catch (error) {
		reportError(error);
	}
}

$("api-key-add").addEventListener("submit", (event) => {
	event.preventDefault();
	devCall("apikeys", { op: "create", name: $("api-key-name").value, scope: $("api-key-scope").value }, "Key made. Copy it now: it won't be shown again.");
	$("api-key-name").value = "";
});

$("webhook-add").addEventListener("submit", (event) => {
	event.preventDefault();
	const url = $("webhook-url").value.trim();
	if (!url) return;
	devCall("webhooks", { op: "add", url }, "Webhook added. Copy its secret now.");
	$("webhook-url").value = "";
});

// ---------------------------------------------------------------- no-prefix music channel

function renderNoPrefix(view) {
	const { channel, premium } = view.noPrefix;
	const status = $("np-status");
	if (channel && premium) {
		status.replaceChildren(el("span", { class: "pill pill-ok", text: "On" }), " ", el("strong", { text: `#${channel.name}` }));
	} else if (channel) {
		status.replaceChildren(el("span", { class: "pill", text: "Paused" }), " ", `#${channel.name} works again when this server has Premium.`);
	} else {
		status.replaceChildren(el("span", { class: "pill", text: "Off" }), " ", premium ? "Pick a channel below." : "A Premium feature. Redeem a server code in Server settings.");
	}
	const pick = $("np-pick");
	pick.replaceChildren(
		el("option", { value: "", text: view.textChannels.length ? "Pick a channel" : "No channel the bot can write in" }),
		...view.textChannels.map((option) => el("option", { value: option.id, text: `#${option.name}` })),
	);
	pick.value = channel?.id ?? "";
	pick.disabled = !premium;
	$("np-form").querySelector("[type=submit]").disabled = !premium;
	$("np-off").hidden = !channel;
}

async function saveNoPrefix(channelId) {
	try {
		render(await setupApi("noprefix", { method: "POST", body: { channelId } }));
		toast(channelId ? `No-prefix commands now work in #${s.view.noPrefix.channel?.name ?? "that channel"}.` : "Turned off the no-prefix channel.");
	} catch (error) {
		reportError(error);
	}
}

$("np-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const channelId = $("np-pick").value;
	if (!channelId) {
		toast("Pick a channel first.", true);
		return;
	}
	saveNoPrefix(channelId);
});
$("np-off").addEventListener("click", () => saveNoPrefix(null));

// ---------------------------------------------------------------- request channel

function renderRequestChannel(view) {
	const status = $("rc-status");
	if (view.requestChannel) {
		status.replaceChildren(el("span", { class: "pill pill-ok", text: "On" }), " ", el("strong", { text: `#${view.requestChannel.name}` }));
	} else {
		status.replaceChildren(el("span", { class: "pill", text: "Off" }), " ", "No song request channel yet.");
	}
	$("rc-create").hidden = Boolean(view.requestChannel);
	$("rc-delete").hidden = !view.requestChannel;
	$("rc-create").disabled = !view.canManageChannels;
	$("rc-create").title = view.canManageChannels ? "" : "The bot needs the Manage Channels permission.";
}

$("rc-create").addEventListener("click", async (event) => {
	const button = event.currentTarget;
	button.disabled = true;
	try {
		render(await setupApi("requestchannel", { method: "POST", body: { op: "create" } }));
		toast(`Made #${s.view.requestChannel?.name ?? "song-requests"}.`);
	} catch (error) {
		reportError(error);
		button.disabled = false;
	}
});

$("rc-delete").addEventListener("click", async (event) => {
	if (!confirm(`Delete #${s.view?.requestChannel?.name ?? "the request channel"}? Its messages are deleted with it.`)) return;
	const button = event.currentTarget;
	button.disabled = true;
	try {
		render(await setupApi("requestchannel", { method: "POST", body: { op: "delete" } }));
		toast("Deleted the song request channel.");
	} catch (error) {
		reportError(error);
	} finally {
		button.disabled = false;
	}
});

// ---------------------------------------------------------------- rules and vote-skip

function renderRules(view) {
	const { rules, limits } = view;
	$("rule-max").value = String(rules.maxSongMinutes);
	$("rule-max").max = String(limits.maxSongMinutes);
	$("rule-streams").checked = rules.allowStreams;
	$("rule-words").value = rules.blockedWords.join("\n");
	$("vote-on").checked = rules.voteSkip.enabled;
	$("vote-percent").value = String(rules.voteSkip.percent);
	$("vote-percent").min = String(limits.votePercentMin);
	$("vote-percent").max = String(limits.votePercentMax);
}

async function saveRules(form, errorId, body, message) {
	$(errorId).textContent = "";
	const button = form.querySelector("button[type=submit]");
	button.disabled = true;
	try {
		render(await setupApi("rules", { method: "PATCH", body }));
		toast(message);
	} catch (error) {
		$(errorId).textContent = error.message;
	} finally {
		button.disabled = false;
	}
}

$("rules-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const words = $("rule-words")
		.value.split("\n")
		.map((w) => w.trim())
		.filter(Boolean);
	saveRules(
		event.currentTarget,
		"rules-error",
		{ maxSongMinutes: Number($("rule-max").value || 0), allowStreams: $("rule-streams").checked, blockedWords: words },
		"Music rules saved.",
	);
});

$("vote-form").addEventListener("submit", (event) => {
	event.preventDefault();
	saveRules(
		event.currentTarget,
		"vote-error",
		{ voteSkip: { enabled: $("vote-on").checked, percent: Number($("vote-percent").value) } },
		$("vote-on").checked ? "Vote to skip is on." : "Vote to skip is off.",
	);
});

// ---------------------------------------------------------------- commands

const CATEGORY_NAMES = {
	music: "Music",
	filters: "Effects",
	playlist: "Playlists",
	config: "Server settings",
	info: "Info",
};

function renderCommands(view) {
	const off = new Set(view.rules.disabledCommands);
	const alwaysOn = new Set(view.alwaysOn);
	const groups = new Map();
	for (const command of view.commands) {
		if (!groups.has(command.category)) groups.set(command.category, []);
		groups.get(command.category).push(command);
	}
	$("cmd-groups").replaceChildren(
		...[...groups].map(([category, commands]) =>
			el("fieldset", { class: "cmd-group" }, [
				el("legend", { text: CATEGORY_NAMES[category] ?? category }),
				...commands.map((command) =>
					el("label", { class: "cmd", title: alwaysOn.has(command.name) ? "Always on" : command.description }, [
						el("input", {
							type: "checkbox",
							name: "command",
							value: command.name,
							checked: !off.has(command.name),
							disabled: alwaysOn.has(command.name),
						}),
						el("span", { text: `/${command.name}` }),
					]),
				),
			]),
		),
	);
	countCommands();
}

function countCommands() {
	const boxes = [...$("cmd-groups").querySelectorAll("input[name=command]")];
	const off = boxes.filter((b) => !b.checked).length;
	$("cmd-count").textContent = off ? `${off} turned off.` : "All on.";
}

$("cmd-groups").addEventListener("change", countCommands);
$("cmd-all-on").addEventListener("click", () => {
	for (const box of $("cmd-groups").querySelectorAll("input[name=command]")) box.checked = true;
	countCommands();
});

$("cmd-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const disabledCommands = [...$("cmd-groups").querySelectorAll("input[name=command]")]
		.filter((b) => !b.checked && !b.disabled)
		.map((b) => b.value);
	saveRules(event.currentTarget, "cmd-error", { disabledCommands }, "Commands saved.");
});
