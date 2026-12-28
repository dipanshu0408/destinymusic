// Destiny Music: notifications from the installed dashboard (a song dedicated to you, your scheduled music
// starting). The switch lives in the account menu; it shows only for Discord sign-ins in browsers with push.
import { $, api, reportError, toast } from "/common.js";

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && window.isSecureContext;

/** The public key as the bytes PushManager wants. */
function keyBytes(base64url) {
	const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
	return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

async function currentSubscription() {
	const registration = await navigator.serviceWorker.ready;
	return registration.pushManager.getSubscription();
}

function show(on) {
	$("push-toggle").setAttribute("aria-pressed", String(on));
	$("push-label").textContent = on ? "Notifications: on" : "Notifications: off";
}

async function turnOn() {
	const permission = await Notification.requestPermission();
	if (permission !== "granted") {
		toast("Notifications are blocked for this site. Allow them in the browser's site settings.", true);
		return false;
	}
	const { publicKey } = await api("/api/push/key");
	const registration = await navigator.serviceWorker.ready;
	const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
	const json = subscription.toJSON();
	await api("/api/push/subscribe", { method: "POST", body: { endpoint: json.endpoint, keys: json.keys } });
	await api("/api/push/test", { method: "POST", body: {} }).catch(() => undefined);
	toast("Notifications are on for this device: you'll hear about songs dedicated to you and your scheduled music.");
	return true;
}

async function turnOff() {
	const subscription = await currentSubscription();
	if (subscription) {
		await api("/api/push/unsubscribe", { method: "POST", body: { endpoint: subscription.endpoint } }).catch(() => undefined);
		await subscription.unsubscribe();
	}
	toast("Notifications are off for this device.");
}

let wired = false;

/** Shows the switch for a Discord sign-in, with this device's current state. */
export async function setupPush(user) {
	const button = $("push-toggle");
	button.hidden = !user || !supported();
	if (button.hidden) return;
	show(Boolean(await currentSubscription().catch(() => null)) && Notification.permission === "granted");
	if (wired) return;
	wired = true;
	button.addEventListener("click", async () => {
		button.disabled = true;
		try {
			const on = button.getAttribute("aria-pressed") === "true";
			if (on) {
				await turnOff();
				show(false);
			} else show(await turnOn());
		} catch (error) {
			reportError(error);
		} finally {
			button.disabled = false;
		}
	});
}
