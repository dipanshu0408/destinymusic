// Destiny Music: the autoplay picker, opened from Now playing and the player bar. When a server's queue runs
// out, the bot keeps going with songs picked for the mode chosen here (src/destiny/autoplay.ts). The choice
// is saved for the server, and any member can change it. Autoplay itself is a Premium feature.
import { api, reportError, toast } from "/common.js";
import { openListMenu } from "/playlists.js";

const MOODS = ["Chill", "Commute", "Energize", "Feel good", "Focus", "Gaming", "Party", "Romance", "Sad", "Sleep", "Workout"];

const MODES = [
	{ value: "off", label: "Off", note: "Stop when the queue ends" },
	{ value: "similar", label: "Similar songs", note: "Like the last song and what listeners liked" },
	{ value: "artist", label: "Same artist", note: "More from the last song's artist" },
	{ value: "discover", label: "Discover new", note: "Songs and artists this server hasn't played" },
];

/** The saved choice as one value: "off", "similar", "artist", "discover" or "mood:Chill". */
const valueOf = (player) => (player?.autoplayMode === "mood" ? `mood:${player.autoplayMood}` : (player?.autoplayMode ?? "off"));

/** Short name for buttons: "Off", "Similar", "Artist", "Discover", "Chill". */
export function autoplayShort(player) {
	const mode = player?.autoplayMode ?? "off";
	if (mode === "mood") return player.autoplayMood ?? "Mood";
	return { off: "Off", similar: "Similar", artist: "Artist", discover: "Discover" }[mode] ?? "Off";
}

/**
 * Opens the picker under the button that was clicked.
 * onPlayer(player) receives the server's player view after a change.
 */
export function openAutoplayMenu(event, guildId, player, onPlayer) {
	event.stopPropagation();
	if (!guildId || !player) return;
	const current = valueOf(player);
	const choose = async (value, label) => {
		if (value !== "off" && !player.premium) {
			toast("Autoplay is a Premium feature for this server. A manager can redeem a code in Server settings.", true);
			return;
		}
		try {
			const next = await api(`/api/guilds/${guildId}/control`, { method: "POST", body: { op: "autoplay", value } });
			onPlayer(next);
			toast(value === "off" ? "Autoplay is off." : `Autoplay: ${label}. It skips songs played lately and favours what listeners liked.`);
		} catch (error) {
			reportError(error);
		}
	};
	const items = [
		...MODES.map((mode) => ({ label: mode.label, note: mode.note, checked: current === mode.value, run: () => choose(mode.value, mode.label) })),
		...MOODS.map((mood) => ({ label: `Mood: ${mood}`, checked: current === `mood:${mood}`, run: () => choose(`mood:${mood}`, mood) })),
	];
	openListMenu(event.currentTarget, player.premium ? "When the queue ends, play…" : "Autoplay (Premium)", items);
}
