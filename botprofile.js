// Destiny Music dashboard: the bot's picture, banner and About me in one server (Premium, server managers).
import { api, el, reportError, toast } from "/common.js";

const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const $ = (id) => document.getElementById(id);

const state = { guildId: null, view: null };

/** Pictures come from Discord (https) or, in the sample dashboard, as data URIs. */
const imageUrl = (url) => (typeof url === "string" && (url.startsWith("https://") || url.startsWith("data:image/")) ? url : null);
const profileApi = (options) => api(`/api/guilds/${state.guildId}/botprofile`, options);

function readAsDataUri(file) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(new Error("Couldn't read that file."));
		reader.readAsDataURL(file);
	});
}

function render() {
	const view = state.view;
	const locked = !view?.premium;
	const section = $("bp-section");
	section.classList.toggle("is-locked", locked);
	for (const control of section.querySelectorAll("button, input, textarea")) control.disabled = locked;

	const avatar = imageUrl(view?.avatarUrl) ?? imageUrl(view?.globalAvatarUrl);
	$("bp-avatar").replaceChildren(avatar ? el("img", { src: avatar, alt: "", width: "80", height: "80" }) : "");
	const banner = imageUrl(view?.bannerUrl);
	$("bp-banner").replaceChildren(banner ? el("img", { src: banner, alt: "" }) : "");
	$("bp-banner").classList.toggle("is-empty", !banner);
	$("bp-name").textContent = view?.nickname ?? "Destiny Music";
	$("bp-about").textContent = view?.bio ?? "Uses the normal About me.";
	$("bp-about").classList.toggle("muted", !view?.bio);
	$("bp-bio").value = view?.bio ?? "";
	updateCount();
	$("bp-avatar-reset").hidden = !view?.avatarUrl;
	$("bp-banner-reset").hidden = !view?.bannerUrl;
	$("bp-bio-reset").hidden = !view?.bio;
	$("bp-hint").textContent = locked
		? "Changing the bot's profile in this server needs Premium."
		: view?.updatedBy
			? `Last changed by ${view.updatedBy}. Everyone in this server sees these; Discord may limit how often they change.`
			: "Everyone in this server sees these; the bot's profile in other servers stays the same.";
}

function updateCount() {
	$("bp-bio-count").textContent = `${$("bp-bio").value.length}/190`;
}

async function save(change, done, button) {
	if (button) button.disabled = true;
	try {
		state.view = await profileApi({ method: "POST", body: change });
		render();
		toast(done);
	} catch (error) {
		reportError(error);
	} finally {
		if (button) button.disabled = !state.view?.premium;
	}
}

async function pickImage(part, input) {
	const file = input.files?.[0];
	input.value = "";
	if (!file) return;
	if (!TYPES.has(file.type)) {
		toast("Use a PNG, JPEG, GIF or WebP image.", true);
		return;
	}
	if (file.size > MAX_BYTES) {
		toast("Images can be at most 8 MB.", true);
		return;
	}
	const label = input.closest(".bp-row").querySelector(".bp-pick");
	label.classList.add("is-busy");
	try {
		const data = await readAsDataUri(file);
		await save({ [part]: data }, part === "avatar" ? "Changed the bot's picture here." : "Changed the bot's banner here.");
	} catch (error) {
		reportError(error);
	} finally {
		label.classList.remove("is-busy");
	}
}

/** Loads and shows the section for a server (called when the settings sheet opens). */
export async function loadBotProfile(guildId) {
	state.guildId = guildId;
	state.view = null;
	render();
	try {
		state.view = await profileApi();
		render();
	} catch (error) {
		$("bp-hint").textContent = error.message;
	}
}

export function initBotProfile() {
	$("bp-avatar-file").addEventListener("change", (event) => pickImage("avatar", event.currentTarget));
	$("bp-banner-file").addEventListener("change", (event) => pickImage("banner", event.currentTarget));
	$("bp-avatar-reset").addEventListener("click", (event) => save({ avatar: null }, "The bot's picture here is back to normal.", event.currentTarget));
	$("bp-banner-reset").addEventListener("click", (event) => save({ banner: null }, "The bot's banner here is back to normal.", event.currentTarget));
	$("bp-bio-reset").addEventListener("click", (event) => save({ bio: null }, "The bot's About me here is back to normal.", event.currentTarget));
	$("bp-bio").addEventListener("input", updateCount);
	$("bp-bio-form").addEventListener("submit", (event) => {
		event.preventDefault();
		const bio = $("bp-bio").value.trim();
		save({ bio: bio || null }, bio ? "Saved the bot's About me here." : "The bot's About me here is back to normal.", event.submitter);
	});
}
