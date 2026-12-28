/**
 * Forwards dashboard requests (/, /api/*, /auth/*) from the Vercel website to the bot.
 * Vercel settings (Project → Settings → Environment Variables):
 *   BOT_ORIGIN        the bot's dashboard address on the host, e.g. http://203.0.113.5:25565
 *   BOT_PROXY_SECRET  the same value as SITE_PROXY_SECRET in the bot's .env (24+ characters)
 * The bot believes the visitor's address and this site's host only when the secret matches.
 */
export const config = { runtime: "edge" };

/** Request headers that belong to this hop, not to the bot. */
const HOP_HEADERS = ["host", "connection", "content-length", "x-destiny-proxy", "x-destiny-forwarded-for", "x-destiny-forwarded-host"];

export default async function handler(request) {
	const origin = (process.env.BOT_ORIGIN ?? "").replace(/\/+$/, "");
	const secret = process.env.BOT_PROXY_SECRET ?? "";
	if (!/^https?:\/\//.test(origin) || secret.length < 24) {
		return new Response("The website isn't connected to the bot yet (BOT_ORIGIN and BOT_PROXY_SECRET).", { status: 503 });
	}

	const incoming = new URL(request.url);
	const path = incoming.searchParams.get("p") ?? "/";
	// Only the dashboard's own paths go to the bot.
	if (!/^\/(api\/|auth\/|index\.html$|$)/.test(path)) return new Response("Not found", { status: 404 });
	incoming.searchParams.delete("p");
	const target = new URL(path + incoming.search, origin);

	const headers = new Headers(request.headers);
	for (const name of HOP_HEADERS) headers.delete(name);
	// Vercel sets x-forwarded-for to the visitor's real address.
	const visitor = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
	headers.set("x-destiny-proxy", secret);
	headers.set("x-destiny-forwarded-host", request.headers.get("host") ?? incoming.host);
	if (visitor) headers.set("x-destiny-forwarded-for", visitor);

	let response;
	try {
		response = await fetch(target, {
			method: request.method,
			headers,
			body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
			duplex: "half",
			redirect: "manual",
		});
	} catch {
		return new Response(JSON.stringify({ error: "The bot is offline or restarting. Try again in a minute." }), {
			status: 502,
			headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
		});
	}

	const out = new Headers(response.headers);
	out.delete("content-encoding");
	out.delete("content-length");
	// Pages from the bot are marked, so the dashboard polls instead of opening a live connection.
	if ((out.get("content-type") ?? "").startsWith("text/html")) {
		const html = (await response.text()).replace(/<html(\s|>)/, '<html data-site="proxy"$1');
		return new Response(html, { status: response.status, headers: out });
	}
	return new Response(response.body, { status: response.status, headers: out });
}
