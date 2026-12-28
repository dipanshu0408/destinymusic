// Premium page: redeem a personal Premium code (server codes are redeemed in the server's settings).

import { $, initSite } from "/site.js";

const formatDate = (timestamp) => new Date(timestamp).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

$("redeem-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = event.submitter;
	const result = $("redeem-result");
	result.className = "";
	result.textContent = "";
	button.disabled = true;
	try {
		const response = await fetch("/api/me/redeem", {
			method: "POST",
			credentials: "same-origin",
			headers: { "content-type": "application/json", "x-destiny-dashboard": "1" },
			body: JSON.stringify({ code: $("redeem-code").value.trim() }),
		});
		const data = await response.json().catch(() => ({}));
		if (!response.ok) throw new Error(data.error ?? "That code didn't work.");
		$("redeem-code").value = "";
		result.className = "ok-note";
		result.textContent = data.expiresAt ? `Personal Premium is on until ${formatDate(data.expiresAt)}.` : "Personal Premium is on, with no end date.";
	} catch (error) {
		result.className = "notice";
		result.textContent = error.message;
	} finally {
		button.disabled = false;
	}
});

initSite().then(({ info, signedIn, session }) => {
	// Personal codes need a Discord account (the password sign-in has no person to give Premium to).
	if (signedIn && session?.user) $("redeem-form").hidden = false;
	else if (!signedIn && info.login.discord) $("redeem-login").hidden = false;
	else $("redeem-result").textContent = "Personal codes need a Discord sign-in, which this bot doesn't have set up. Server codes still work.";
});
