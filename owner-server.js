// Destiny Music Control Center: a server's Profile and Settings tabs in the Live servers panel.
import { api, copyText, el, formatDate, initials, safeImage, timeAgo, toast } from "/common.js";
import { blockWithDialog } from "/owner-blocks.js";

const PREMIUM_DAYS = [
	["7", "7 days"],
	["30", "30 days"],
	["90", "90 days"],
	["365", "1 year"],
	["forever", "Forever"],
];
const LAYOUTS = [
	["classic", "Classic"],
	["minimal", "Minimal"],
	["spotlight", "Spotlight"],
	["cassette", "Cassette"],
	["neon", "Neon"],
	["glass", "Glass"],
	["waveform", "Waveform"],
];

const guildApi = (guildId, path, options) => api(`/api/guilds/${guildId}/${path}`, options);
const number = new Intl.NumberFormat();

function fact(label, value) {
	return el("div", { class: "lv-fact" }, [el("dt", { text: label }), el("dd", { text: value })]);
}

function section(title, children) {
	return el("section", { class: "lv-p-card" }, [el("h3", { text: title }), ...children]);
}

function select(label, options, value) {
	return el(
		"select",
		{ class: "lv-select", "aria-label": label },
		options.map(([v, text]) => el("option", { value: v, text, selected: v === value })),
	);
}

function avatarOf(url, name) {
	return safeImage(url)
		? el("img", { class: "lv-face lv-face-big", src: url, alt: "", width: 40, height: 40 })
		: el("span", { class: "lv-face lv-face-big", "aria-hidden": "true", text: initials(name ?? "?") || "?" });
}

/** A private owner note with a Save button. */
export function noteEditor(kind, id, note, run) {
	const area = el("textarea", { class: "lv-note", rows: 3, maxlength: 1000, placeholder: "Only bot owners see this note." });
	area.value = note?.note ?? "";
	const meta = el("p", { class: "lv-sub", text: note ? `Last changed by ${note.updatedBy}, ${timeAgo(note.updatedAt)}` : "No note yet." });
	const save = el("button", {
		type: "button",
		class: "key key-quiet key-small",
		text: "Save note",
		onclick: (e) =>
			run(e.currentTarget, async () => {
				const result = await api("/api/owner/notes", { method: "POST", body: { kind, id, note: area.value } });
				meta.textContent = result.note ? `Saved just now by ${result.note.updatedBy}.` : "Note removed.";
				toast(result.note ? "Note saved." : "Note removed.");
			}),
	});
	return [el("label", { class: "visually-hidden", text: "Owner note" }), area, el("div", { class: "lv-row-end" }, [meta, save])];
}

/** Premium status with a length picker. */
export function premiumEditor(kind, id, premium, run, after, showStatus = true) {
	const days = select("Premium length", PREMIUM_DAYS, "30");
	const status = premium?.active ? `Premium ${premium.expiresAt ? `until ${formatDate(premium.expiresAt)}` : "forever"}` : "No Premium";
	return el("div", { class: "lv-premium" }, [
		showStatus ? el("span", { class: `pill ${premium?.active ? "pill-premium" : ""}`, text: status }) : null,
		days,
		el("button", {
			type: "button",
			class: "key key-primary key-small",
			text: premium?.active ? "Extend" : "Give Premium",
			onclick: (e) =>
				run(e.currentTarget, async () => {
					await api("/api/owner/premium/grant", { method: "POST", body: { kind, id, days: days.value === "forever" ? "forever" : Number(days.value) } });
					toast(`Gave Premium for ${days.selectedOptions[0].textContent.toLowerCase()}.`);
					await after();
				}),
		}),
		premium?.active
			? el("button", {
					type: "button",
					class: "key key-quiet key-small",
					text: "Remove",
					onclick: (e) =>
						run(e.currentTarget, async () => {
							await api("/api/owner/premium/revoke", { method: "POST", body: { kind, id } });
							toast("Removed Premium.");
							await after();
						}),
				})
			: null,
	]);
}

// ---------------------------------------------------------------- Profile tab

export async function renderProfileTab(box, guildId, ctx) {
	box.replaceChildren(el("p", { class: "lv-quiet", text: "Loading the server's profile…" }));
	const data = await api(`/api/owner/guilds/${guildId}/profile`);
	const { profile: p, extras: x, premium, blocked } = data;
	const refresh = () => renderProfileTab(box, guildId, ctx);
	const can = p.can;

	const message = el("textarea", { class: "lv-note", rows: 3, maxlength: 1500, placeholder: `A message to ${p.owner.name ?? "the owner"}…` });
	const inviteOut = el("p", { class: "lv-sub" });

	box.replaceChildren(
		el("div", { class: "lv-p-cols" }, [
			el("div", { class: "lv-p-main" }, [
				section("About", [
					el("dl", { class: "lv-facts" }, [
						fact("Members", number.format(p.guild.memberCount)),
						fact("Created", formatDate(p.guild.createdAt)),
						fact("Bot joined", p.guild.joinedAt ? formatDate(p.guild.joinedAt) : "Unknown"),
						fact("Channels", `${p.channels.text} text · ${p.channels.voice} voice`),
						fact("Bot nickname", p.botNickname ?? "None"),
						fact("Server ID", p.guild.id),
					]),
					p.guild.description ? el("p", { class: "lv-sub lv-wrap", text: p.guild.description }) : null,
					el("div", { class: "lv-owner" }, [
						avatarOf(p.owner.avatarUrl, p.owner.name),
						el("span", { class: "lv-row-text" }, [el("strong", { text: p.owner.name ?? "Unknown owner" }), el("span", { class: "lv-sub", text: `Server owner · ${p.owner.id}` })]),
						el("button", { type: "button", class: "key key-quiet key-small", text: "Open profile", onclick: () => ctx.openUser(p.owner.id) }),
					]),
				]),
				section("Last 30 days", [
					el("dl", { class: "lv-facts" }, [
						fact("Songs played", number.format(x.plays30d)),
						fact("Listeners", number.format(x.listeners30d)),
						fact("Last song", x.lastPlayed ? timeAgo(x.lastPlayed) : "None"),
					]),
					x.topSongs.length
						? el("ol", { class: "lv-top" }, x.topSongs.map((s) => el("li", {}, [el("span", { class: "lv-row-title", text: `${s.title} · ${s.author}` }), el("span", { class: "lv-time", text: `${s.plays}×` })])))
						: el("p", { class: "lv-quiet", text: "Nothing played in the last 30 days." }),
				]),
				section("Message the server owner", [
					el("p", { class: "lv-sub", text: "Sent as a DM from the bot, signed as the bot's team. Written to the audit log." }),
					message,
					el("div", { class: "lv-row-end" }, [
						el("span"),
						el("button", {
							type: "button",
							class: "key key-primary key-small",
							text: "Send DM",
							onclick: async (e) => {
								const text = message.value.trim();
								if (!text) return toast("Write a message first.", true);
								if (!(await ctx.confirm(`Send this DM to ${p.owner.name ?? "the owner"} of ${p.guild.name}?`))) return;
								await ctx.run(e.currentTarget, async () => {
									await api("/api/owner/guilds/message-owner", { method: "POST", body: { guildId, message: text } });
									message.value = "";
									toast("DM sent to the server owner.");
								});
							},
						}),
					]),
				]),
			]),
			el("div", { class: "lv-p-side" }, [
				section("Premium", [premiumEditor("guild", guildId, premium, ctx.run, async () => { await refresh(); ctx.changed(); })]),
				section("Owner note", noteEditor("guild", guildId, x.note, ctx.run)),
				section("Bot permissions", [
					el("ul", { class: "lv-perms" }, [
						["Administrator", can.administrator],
						["Manage Channels (music room, request channel)", can.manageChannels],
						["Create Invite", can.createInvite],
						["Move Members (disconnect)", can.moveMembers],
						["Mute Members", can.muteMembers],
					].map(([name, ok]) => el("li", { class: ok ? "is-ok" : "is-missing", text: `${ok ? "Has" : "Missing"}: ${name}` }))),
				]),
				section("Actions", [
					el("div", { class: "lv-p-actions" }, [
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Create invite",
							disabled: !can.createInvite,
							title: can.createInvite ? undefined : "The bot needs the Create Invite permission",
							onclick: (e) =>
								ctx.run(e.currentTarget, async () => {
									const invite = await api("/api/owner/guilds/invite", { method: "POST", body: { guildId } });
									inviteOut.replaceChildren(el("a", { href: invite.url, target: "_blank", rel: "noopener noreferrer", text: invite.url }), ` (one use, 1 hour, #${invite.channel})`);
									copyText(invite.url).then((ok) => ok && toast("Invite link copied."));
								}),
						}),
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: blocked ? "Unblock server" : "Block server",
							onclick: async (e) => {
								if (!blocked) {
									const done = await blockWithDialog(e.currentTarget, { kind: "guild", id: guildId, name: p.guild.name }, ctx.run);
									if (done) await refresh();
									return;
								}
								await ctx.run(e.currentTarget, async () => {
									await api("/api/owner/blocks/remove", { method: "POST", body: { kind: "guild", id: guildId } });
									toast("Server unblocked.");
									await refresh();
								});
							},
						}),
						el("button", {
							type: "button",
							class: "key key-quiet key-small lv-block",
							text: "Reset its data",
							onclick: async (e) => {
								if (!(await ctx.confirm(`Reset ${p.guild.name}'s bot data? Its settings (prefix, DJ roles, 24/7, request channel, music room, rules, no-prefix channel, autoplay) and its history are deleted. Premium and blocks stay. This can't be undone.`))) return;
								await ctx.run(e.currentTarget, async () => {
									await api("/api/owner/guilds/reset", { method: "POST", body: { guildId } });
									toast(`Reset ${p.guild.name}'s bot data.`);
									await refresh();
									ctx.changed();
								});
							},
						}),
						el("button", {
							type: "button",
							class: "key key-danger key-small",
							text: "Leave server",
							onclick: async (e) => {
								if (!(await ctx.confirm(`Leave ${p.guild.name}? Someone with Manage Server can add the bot again.`))) return;
								await ctx.run(e.currentTarget, async () => {
									await api("/api/owner/guilds/leave", { method: "POST", body: { guildId, block: false } });
									toast(`Left ${p.guild.name}.`);
									ctx.left();
								});
							},
						}),
					]),
					inviteOut,
				]),
			]),
		]),
	);
}

// ---------------------------------------------------------------- Settings tab

export async function renderSettingsTab(box, guildId, ctx) {
	box.replaceChildren(el("p", { class: "lv-quiet", text: "Loading the server's settings…" }));
	const [settings, setup, data] = await Promise.all([guildApi(guildId, "settings"), guildApi(guildId, "setup"), api(`/api/owner/guilds/${guildId}/profile`)]);
	const refresh = () => renderSettingsTab(box, guildId, ctx);
	const room = data.extras.musicRoom;
	const textName = (id) => `#${setup.textChannels.find((c) => c.id === id)?.name ?? "deleted channel"}`;
	const voiceName = (id) => data.profile.voiceChannels.find((c) => c.id === id)?.name ?? "deleted channel";
	const can = data.profile.can;

	const prefix = el("input", { class: "lv-input", value: settings.prefix, maxlength: 5, "aria-label": "Prefix" });
	const volume = el("input", { class: "lv-input", type: "number", min: 1, max: 200, value: settings.defaultVolume, "aria-label": "Default volume" });
	const dj = el("input", { type: "checkbox", checked: settings.djMode });
	const stay = el("input", { type: "checkbox", checked: settings.stay247 });
	const nickname = el("input", { class: "lv-input", value: data.profile.botNickname ?? "", maxlength: 32, placeholder: "No nickname", "aria-label": "Bot nickname" });
	const layout = select("Now-playing card layout", LAYOUTS, settings.cardLayout);
	const noPrefix = select(
		"No-prefix music channel",
		[["", "None"], ...setup.textChannels.map((c) => [c.id, `#${c.name}`])],
		setup.noPrefix.channel?.id ?? "",
	);

	const saveSettings = (e) =>
		ctx.run(e.currentTarget, async () => {
			const patch = { prefix: prefix.value.trim(), defaultVolume: Number(volume.value), djMode: dj.checked };
			if (stay.checked !== settings.stay247) patch.stay247 = stay.checked;
			await guildApi(guildId, "settings", { method: "PATCH", body: patch });
			toast("Settings saved.");
			await refresh();
		});

	box.replaceChildren(
		el("div", { class: "lv-p-cols" }, [
			el("div", { class: "lv-p-main" }, [
				section("Bot settings", [
					el("div", { class: "lv-form" }, [
						el("label", {}, [el("span", { text: "Prefix" }), prefix]),
						el("label", {}, [el("span", { text: "Default volume (%)" }), volume]),
						el("label", { class: "lv-check" }, [dj, el("span", { text: "DJ mode: only DJ roles control the music" })]),
						el("label", { class: "lv-check" }, [stay, el("span", { text: settings.canEnable247 ? "24/7: stay in the voice channel" : "24/7 (needs Premium and the bot in a voice channel)" })]),
					]),
					el("div", { class: "lv-row-end" }, [el("span", { class: "lv-sub", text: setup.dj.roles.length ? `DJ roles: ${setup.dj.roles.map((r) => `@${r.name}`).join(", ")}` : "No DJ roles." }), el("button", { type: "button", class: "key key-primary key-small", text: "Save settings", onclick: saveSettings })]),
				]),
				section("Bot nickname", [
					el("div", { class: "lv-inline" }, [
						nickname,
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Save",
							onclick: (e) =>
								ctx.run(e.currentTarget, async () => {
									await guildApi(guildId, "nickname", { method: "POST", body: { nickname: nickname.value.trim() } });
									toast(nickname.value.trim() ? "Nickname changed." : "Nickname removed.");
								}),
						}),
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Reset",
							onclick: (e) =>
								ctx.run(e.currentTarget, async () => {
									await guildApi(guildId, "nickname", { method: "POST", body: { nickname: "" } });
									nickname.value = "";
									toast("Nickname removed.");
								}),
						}),
					]),
				]),
				section("Now-playing card", [
					el("div", { class: "lv-inline" }, [
						layout,
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Use this layout",
							onclick: (e) =>
								ctx.run(e.currentTarget, async () => {
									await guildApi(guildId, "cardtheme", { method: "POST", body: { layout: layout.value } });
									toast("Card layout changed.");
								}),
						}),
					]),
				]),
			]),
			el("div", { class: "lv-p-side" }, [
				section("Music room", [
					el("p", { class: "lv-sub lv-wrap", text: room ? `Type songs in ${textName(room.textId)}; the bot stays in ${voiceName(room.voiceId)}. Made ${timeAgo(room.createdAt)}.` : "A category with a text channel (type a song to play) and a voice channel the bot stays in, even after a restart." }),
					el("button", {
						type: "button",
						class: `key key-small ${room ? "key-quiet lv-block" : "key-primary"}`,
						text: room ? "Delete the music room" : "Create a music room",
						disabled: !room && !can.manageChannels,
						title: !room && !can.manageChannels ? "The bot needs the Manage Channels permission" : undefined,
						onclick: async (e) => {
							if (room && !(await ctx.confirm("Delete the music room and its channels?"))) return;
							await ctx.run(e.currentTarget, async () => {
								await api("/api/owner/guilds/musicroom", { method: "POST", body: { guildId, op: room ? "delete" : "create" } });
								toast(room ? "Music room deleted." : "Music room created; the bot joined its voice channel.");
								await refresh();
								ctx.changed();
							});
						},
					}),
				]),
				section("Song request channel", [
					el("p", { class: "lv-sub", text: setup.requestChannel ? `#${setup.requestChannel.name}` : "None. Anything typed in it is played." }),
					el("button", {
						type: "button",
						class: "key key-quiet key-small",
						text: setup.requestChannel ? "Delete it" : "Create one",
						disabled: !setup.requestChannel && !setup.canManageChannels,
						onclick: async (e) => {
							if (setup.requestChannel && !(await ctx.confirm("Delete the song request channel?"))) return;
							await ctx.run(e.currentTarget, async () => {
								await guildApi(guildId, "requestchannel", { method: "POST", body: { op: setup.requestChannel ? "delete" : "create" } });
								toast(setup.requestChannel ? "Request channel deleted." : "Request channel created.");
								await refresh();
							});
						},
					}),
				]),
				section("No-prefix music channel", [
					el("p", { class: "lv-sub", text: setup.noPrefix.premium ? "Commands work there without the prefix." : "Works while the server has Premium." }),
					el("div", { class: "lv-inline" }, [
						noPrefix,
						el("button", {
							type: "button",
							class: "key key-quiet key-small",
							text: "Save",
							onclick: (e) =>
								ctx.run(e.currentTarget, async () => {
									await guildApi(guildId, "noprefix", { method: "POST", body: { channelId: noPrefix.value || null } });
									toast(noPrefix.value ? "No-prefix channel set." : "No-prefix channel turned off.");
								}),
						}),
					]),
				]),
			]),
		]),
	);
}
