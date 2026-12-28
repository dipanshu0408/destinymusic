// Destiny Music Control Center: the Blocked page (people and servers), and the block dialog every page uses.
import { api, el, initials, safeImage, timeAgo, toast } from "/common.js";

export const BLOCK_LENGTHS = [
	["1h", "1 hour"],
	["1d", "1 day"],
	["7d", "7 days"],
	["30d", "30 days"],
	["forever", "Until removed"],
];

const $ = (id) => document.getElementById(id);

const page = {
	tab: "user",
	query: "",
	items: [],
	picked: new Set(),
	run: null,
	confirm: null,
};

const keyOf = (item) => `${item.kind}:${item.id}`;

/** "in 3 days", "in 5 hours", "in 12 minutes". */
function timeLeft(at) {
	const ms = Math.max(0, at - Date.now());
	const minutes = Math.ceil(ms / 60_000);
	if (minutes < 60) return `in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
	const days = Math.round(hours / 24);
	return `in ${days} days`;
}

function lengthSelect(id, label) {
	return el(
		"select",
		{ id, class: "lv-select", "aria-label": label },
		BLOCK_LENGTHS.map(([value, text]) => el("option", { value, text })),
	);
}

// ---------------------------------------------------------------- the block dialog

/**
 * Asks how long and why. For a server it also asks whether the bot should leave.
 * Resolves to { length, reason, leave } or null when cancelled.
 */
export function askBlock({ kind, name }) {
	const dialog = $("block-ask");
	const form = $("block-ask-form");
	const label = name || (kind === "guild" ? "this server" : "this person");
	$("block-ask-h").textContent = `Block ${label}`;
	$("block-ask-sub").textContent =
		kind === "guild"
			? `The bot stops answering in ${label}. You can also make it leave; it leaves again if someone adds it back while the block lasts.`
			: `${label} can't use the bot in any server, or the dashboard, until the block ends.`;
	$("block-ask-length").value = "forever";
	$("block-ask-reason").value = "";
	$("block-ask-go").textContent = kind === "guild" ? "Block only" : "Block";
	$("block-ask-leave").hidden = kind !== "guild";
	return new Promise((resolve) => {
		const finish = (value) => {
			form.removeEventListener("submit", onSubmit);
			$("block-ask-cancel").removeEventListener("click", onCancel);
			dialog.removeEventListener("cancel", onCancel);
			if (dialog.open) dialog.close();
			resolve(value);
		};
		const onSubmit = (event) => {
			event.preventDefault();
			finish({
				length: $("block-ask-length").value,
				reason: $("block-ask-reason").value.trim() || null,
				leave: event.submitter?.id === "block-ask-leave",
			});
		};
		const onCancel = (event) => {
			event.preventDefault();
			finish(null);
		};
		form.addEventListener("submit", onSubmit);
		$("block-ask-cancel").addEventListener("click", onCancel);
		dialog.addEventListener("cancel", onCancel);
		dialog.showModal();
		$("block-ask-length").focus();
	});
}

/** Opens the block dialog, then blocks. Returns true when something was blocked. */
export async function blockWithDialog(button, target, run) {
	const choice = await askBlock(target);
	if (!choice) return false;
	const result = await run(button, () =>
		api("/api/owner/blocks", {
			method: "POST",
			body: { kind: target.kind, id: target.id, reason: choice.reason, length: choice.length, leave: choice.leave },
		}),
	);
	if (!result) return false;
	if (result.leaveError) toast(`Server blocked, but the bot couldn't leave it: ${result.leaveError}`, true);
	else toast(target.kind === "guild" ? (result.left ? "Server blocked, and the bot left it." : "Server blocked.") : "Blocked.");
	if (location.hash === "#/blocked") await loadBlocked();
	return true;
}

// ---------------------------------------------------------------- the page

export async function loadBlocked() {
	page.items = await api("/api/owner/blocks");
	const present = new Set(page.items.map(keyOf));
	for (const key of page.picked) if (!present.has(key)) page.picked.delete(key);
	renderBlocked();
}

function visibleItems() {
	const query = page.query;
	return page.items.filter((item) => {
		if (item.kind !== page.tab) return false;
		if (!query) return true;
		return [item.name, item.username, item.id, item.reason, item.note?.note].some((field) => field?.toLowerCase().includes(query));
	});
}

function renderBlocked() {
	const people = page.items.filter((item) => item.kind === "user").length;
	const servers = page.items.length - people;
	$("bl-tab-user").textContent = `People (${people})`;
	$("bl-tab-guild").textContent = `Servers (${servers})`;
	for (const tab of document.querySelectorAll("[data-bl-tab]")) {
		const on = tab.dataset.blTab === page.tab;
		tab.setAttribute("aria-selected", String(on));
		tab.tabIndex = on ? 0 : -1;
	}

	const items = visibleItems();
	const list = $("bl-list");
	if (!items.length) {
		const none = page.query ? "No blocks match that search." : page.tab === "user" ? "Nobody is blocked." : "No servers are blocked.";
		list.replaceChildren(el("li", { class: "bl-empty", text: none }));
	} else {
		list.replaceChildren(...items.map(renderRow));
	}
	renderBulk(items);
}

function renderBulk(items) {
	const picked = page.picked.size;
	$("bl-bulk").hidden = picked === 0;
	$("bl-count").textContent = `${picked} selected`;
	const all = $("bl-all");
	const visiblePicked = items.filter((item) => page.picked.has(keyOf(item))).length;
	all.checked = items.length > 0 && visiblePicked === items.length;
	all.indeterminate = visiblePicked > 0 && visiblePicked < items.length;
	all.disabled = items.length === 0;
}

function renderRow(item) {
	const key = keyOf(item);
	const isGuild = item.kind === "guild";
	const title = item.name ?? (isGuild ? "Unknown server" : "Unknown person");
	const src = safeImage(item.imageUrl);
	const picture = src
		? el("img", { class: "bl-pic", src, alt: "", width: "44", height: "44", loading: "lazy" })
		: el("span", { class: "bl-pic bl-pic-text", text: initials(title), "aria-hidden": "true" });

	const facts = [
		isGuild ? (item.botIn ? "Bot is in it" : "Bot isn't in it") : item.username ? `@${item.username}` : null,
		item.id,
	].filter(Boolean);
	const when = [
		`Blocked ${timeAgo(item.at)}${item.blockedByName ? ` by ${item.blockedByName}` : ""}`,
		item.expiresAt ? `lifts ${timeLeft(item.expiresAt)}` : "until removed",
	];

	const reasonText = el("p", { class: item.reason ? "bl-reason" : "bl-reason bl-reason-none", text: item.reason ?? "No reason given." });
	const reasonForm = el("form", { class: "bl-reason-form", hidden: true }, [
		el("label", { class: "visually-hidden", for: `bl-reason-${key}`, text: "Reason" }),
		el("input", { id: `bl-reason-${key}`, class: "lv-input", maxlength: "200", value: item.reason ?? "", placeholder: "Only bot owners see it" }),
		el("button", { type: "submit", class: "key key-small", text: "Save" }),
		el("button", { type: "button", class: "key key-quiet key-small", text: "Cancel", onclick: () => toggleReason(false) }),
	]);
	const editReason = el("button", { type: "button", class: "key key-quiet key-small", text: "Edit reason", onclick: () => toggleReason(true) });
	function toggleReason(open) {
		reasonForm.hidden = !open;
		reasonText.hidden = open;
		editReason.hidden = open;
		if (open) reasonForm.querySelector("input").focus();
	}
	reasonForm.addEventListener("submit", async (event) => {
		event.preventDefault();
		const reason = reasonForm.querySelector("input").value.trim();
		const done = await page.run(event.submitter, () => api("/api/owner/blocks/update", { method: "POST", body: { kind: item.kind, id: item.id, reason } }));
		if (done) {
			toast("Reason saved.");
			await loadBlocked();
		}
	});

	const length = lengthSelect(`bl-length-${key}`, `New length for ${title}`);
	// Start on a length different from the current one, since picking the same is a no-op.
	length.value = item.expiresAt ? "forever" : "7d";

	const checkbox = el("input", {
		type: "checkbox",
		id: `bl-pick-${key}`,
		checked: page.picked.has(key),
		onchange: (event) => {
			if (event.currentTarget.checked) page.picked.add(key);
			else page.picked.delete(key);
			renderBulk(visibleItems());
		},
	});

	return el("li", { class: "bl-row glass" }, [
		el("label", { class: "bl-check", for: `bl-pick-${key}` }, [checkbox, el("span", { class: "visually-hidden", text: `Select ${title}` })]),
		picture,
		el("div", { class: "bl-main" }, [
			el("div", { class: "bl-name" }, [el("strong", { text: title }), el("span", { class: "bl-sub", text: facts.join(" · ") })]),
			el("p", { class: "bl-sub", text: when.join(" · ") }),
			reasonText,
			reasonForm,
			item.note ? el("p", { class: "bl-note" }, [el("span", { class: "bl-note-label", text: "Owner note: " }), item.note.note]) : null,
		]),
		el("div", { class: "bl-actions" }, [
			isGuild && !item.botIn
				? null
				: el("button", {
						type: "button",
						class: "key key-quiet key-small",
						text: isGuild ? "Server profile" : "Profile",
						onclick: () => window.dispatchEvent(new CustomEvent(isGuild ? "owner:guild" : "owner:user", { detail: item.id })),
					}),
			editReason,
			el("span", { class: "bl-inline" }, [
				length,
				el("button", {
					type: "button",
					class: "key key-quiet key-small",
					text: "Set length",
					onclick: async (event) => {
						const done = await page.run(event.currentTarget, () =>
							api("/api/owner/blocks/update", { method: "POST", body: { kind: item.kind, id: item.id, length: length.value } }),
						);
						if (done) {
							toast(length.value === "forever" ? "Block now lasts until removed." : "Block length changed (counted from now).");
							await loadBlocked();
						}
					},
				}),
			]),
			el("button", {
				type: "button",
				class: "key key-small",
				text: "Unblock",
				onclick: async (event) => {
					if (!(await page.confirm(`Unblock ${title}? ${isGuild ? "The bot answers there again." : "They can use the bot again."}`))) return;
					const done = await page.run(event.currentTarget, () => api("/api/owner/blocks/remove", { method: "POST", body: { kind: item.kind, id: item.id } }));
					if (done) {
						toast("Unblocked.");
						await loadBlocked();
					}
				},
			}),
		]),
	]);
}

async function bulk(button, op) {
	const items = page.items.filter((item) => page.picked.has(keyOf(item))).map((item) => ({ kind: item.kind, id: item.id }));
	if (!items.length) return;
	const length = $("bl-bulk-length").value;
	const label = BLOCK_LENGTHS.find(([value]) => value === length)?.[1].toLowerCase();
	const question = op === "unblock" ? `Unblock ${items.length} selected?` : `Change ${items.length} selected blocks to ${label} (counted from now)?`;
	if (!(await page.confirm(question))) return;
	const result = await page.run(button, () => api("/api/owner/blocks/bulk", { method: "POST", body: { op, items, length } }));
	if (!result) return;
	toast(op === "unblock" ? `Unblocked ${result.done} of ${result.of}.` : `Changed ${result.done} of ${result.of}.`);
	page.picked.clear();
	await loadBlocked();
}

export function initBlocked({ run, confirm }) {
	page.run = run;
	page.confirm = confirm;

	const tabs = [...document.querySelectorAll("[data-bl-tab]")];
	for (const tab of tabs) {
		tab.addEventListener("click", () => {
			page.tab = tab.dataset.blTab;
			renderBlocked();
		});
		tab.addEventListener("keydown", (event) => {
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			const next = tabs[(tabs.indexOf(tab) + 1) % tabs.length];
			page.tab = next.dataset.blTab;
			renderBlocked();
			next.focus();
		});
	}

	$("bl-search").addEventListener("input", (event) => {
		page.query = event.currentTarget.value.trim().toLowerCase();
		renderBlocked();
	});

	$("bl-all").addEventListener("change", (event) => {
		for (const item of visibleItems()) {
			if (event.currentTarget.checked) page.picked.add(keyOf(item));
			else page.picked.delete(keyOf(item));
		}
		renderBlocked();
	});
	$("bl-bulk-unblock").addEventListener("click", (event) => bulk(event.currentTarget, "unblock"));
	$("bl-bulk-set").addEventListener("click", (event) => bulk(event.currentTarget, "length"));
	$("bl-bulk-clear").addEventListener("click", () => {
		page.picked.clear();
		renderBlocked();
	});

	$("block-form").addEventListener("submit", async (event) => {
		event.preventDefault();
		const id = $("block-id").value.trim();
		if (!/^\d{17,20}$/.test(id)) {
			toast("IDs are 17–20 digits.", true);
			return;
		}
		const kind = $("block-kind").value;
		if (await blockWithDialog(event.submitter, { kind, id, name: null }, run)) {
			$("block-id").value = "";
			page.tab = kind;
			await loadBlocked();
		}
	});
}
