/**
 * Agentface Edge Server — Cloudflare Workers entry point.
 * Routes /{username}/* requests to per-user FaceRoom Durable Objects.
 * Serves static assets for non-API/non-WS requests.
 */

import { addressesFor, isTrustedOrigin, liveFace, type Addresses } from "./addresses.js";
import { getSession, getSessionToken, isAdmin, type Owner } from "./auth-session.js";
import { type Actor, needsKey, providedKey } from "./face-record.js";
import { isReservedPathSegment } from "./username-policy.js";
import { CLAIMS_VERSION, handleAuthCallback, handleAuthLogin, handleAuthLogout, handleAuthMe } from "./auth-routes.js";
import { handleGalleryGet, handleGalleryList, handleGallerySubmit } from "./gallery-routes.js";
import { callGallery } from "./rooms.js";
import {
	releaseClaim,
	revealClaimKey,
	handleAccountClaims,
	handleAccountGallery,
	handleAccountGalleryDelete,
	handleAccountRegenerateKey,
	handleAdminClaimsList,
	handleAdminBan,
	handleAdminBansList,
	handleAdminUnban,
	handleAdminGalleryDelete,
	handleAdminGalleryList,
	handleAdminGalleryUpdate,
} from "./account-admin-routes.js";
import {
	handleCheck,
	handleClaim,
	handleGetConfig,
	handleUpdateConfig,
	serveFaceDashboard,
	serveFaceViewer,
} from "./face-routes.js";

export { FaceRoom } from "./durable-object.js";

interface Env {
	FACE_ROOM: DurableObjectNamespace;
	FACE_REGISTRY?: KVNamespace;
	/** The bundled pages and scripts. */
	ASSETS?: Fetcher;
	FACE_API_KEY: string;
	OPENCLAW_GATEWAY_URL: string;
	OPENCLAW_GATEWAY_TOKEN: string;
	OPENCLAW_SESSION_KEY: string;
	GITHUB_CLIENT_ID: string;
	GITHUB_CLIENT_SECRET: string;
	/** GitHub account numbers with admin rights, comma separated. None if unset. */
	ADMIN_GITHUB_IDS?: string;
	/** Origins that may no longer act for signed-in visitors; see addresses.ts. Unset keeps today's list. */
	RETIRED_ORIGINS?: string;
	/** Comma-separated public display slugs temporarily closed to new claims only. */
	HELD_FACE_NAMES?: string;
}

/**
 * Canonical per-face routes. This gate and the Durable Object dispatcher must agree
 * exactly on these strings. They previously did not — the gate compared with `===`
 * while the DO matched with `endsWith()`, so an extra path segment
 * (`/alice/x/api/state`) skipped auth and still reached the handler.
 */
const FACE_ROUTES = new Set([
	"/",
	"/dashboard",
	"/ws/viewer",
	"/ws/agent",
	"/api/state",
	"/api/config",
	"/api/audio",
	"/api/audio-done",
	"/api/speak",
	"/api/chat",
	"/health",
]);

/**
 * May this request act with the visitor's session? Only from our own pages.
 *
 * SameSite stops most cross-site requests from carrying the cookie, and CORS stops
 * other sites reading the answer, but neither stops a plain form POST on oface.io,
 * whose cookie is SameSite=None. Browsers always send Origin on such requests.
 */
function sessionWriteAllowed(request: Request, url: URL, addresses: Addresses): boolean {
	if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
	if (!getSessionToken(request)) return true;
	const origin = request.headers.get("Origin");
	return !!origin && (origin === url.origin || isTrustedOrigin(addresses, origin));
}

/** Answers that carry an account's data or keys. */
function isPrivate(pathname: string): boolean {
	return pathname === "/auth/me" || pathname === "/api/claim" || /^\/api\/(account|admin)\//.test(pathname);
}

const ADMIN_BAN = /^\/api\/admin\/bans\/([^/]+)$/;
const ACCOUNT_CLAIM = /^\/api\/account\/claims\/([^/]+)$/;
const ACCOUNT_KEY = /^\/api\/account\/claims\/([^/]+)\/regenerate-key$/;
const ACCOUNT_REVEAL = /^\/api\/account\/claims\/([^/]+)\/reveal-key$/;
const ACCOUNT_GALLERY = /^\/api\/account\/gallery\/([^/]+)$/;
const GALLERY_DOWNLOAD = /^\/api\/gallery\/([^/]+)\/download$/;

/** Anyone may read a face. Only our own pages may act for a signed-in visitor. */
function corsHeaders(request: Request, addresses: Addresses): Record<string, string> {
	const origin = request.headers.get("Origin") || "";
	const allowed = isTrustedOrigin(addresses, origin);
	return {
		"Access-Control-Allow-Origin": allowed ? origin : "*",
		"Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type, Authorization, X-Claim-ID, Prefer, X-Agentface-Claims",
		...(allowed ? { "Access-Control-Allow-Credentials": "true" } : {}),
	};
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const response = await route(request, env);
		if (!isPrivate(new URL(request.url).pathname)) return response;
		const kept = new Response(response.body, response);
		kept.headers.set("Cache-Control", "private, no-store");
		return kept;
	},
};

async function route(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const addresses = addressesFor(url, env.RETIRED_ORIGINS);
	const cors = corsHeaders(request, addresses);
	const claimId = request.headers.get("X-Claim-ID") || undefined;

	if (request.method === "OPTIONS") {
		return new Response(null, { status: 204, headers: cors });
	}
	if (!sessionWriteAllowed(request, url, addresses)) {
		return Response.json({ error: "Forbidden" }, { status: 403, headers: cors });
	}

	// Older site tabs expect keys in the claims list. This is a version check for
	// that one cross-origin UI, not a credential or a change to trusted origins.
	const origin = request.headers.get("Origin");
	const staleSite = addresses.role === "my" && url.origin === addresses.my &&
		origin === addresses.claim && isTrustedOrigin(addresses, origin) &&
		request.headers.get("X-Agentface-Claims") !== String(CLAIMS_VERSION);
	const reloadSite = () => Response.json({ error: "This page is out of date. Reload Agentface to manage addresses." }, { status: 409, headers: cors });
	if (staleSite && /^\/api\/(account|admin)\/claims(\/|$)/.test(url.pathname)) return reloadSite();

	// ── System endpoints ──
	if (url.pathname === "/health") {
		return Response.json({ ok: true, service: "openface-edge" }, { headers: cors });
	}

	// ── Pages that depend on the address ──
	// wrangler.toml sends these here before the static files.
	if (url.pathname === "/" && addresses.home) {
		return new Response(null, { status: 302, headers: { Location: addresses.home } });
	}
	// A face's public address has no sign-in, accounts, names or settings.
	if (addresses.role === "live" && /^\/(auth|api|dashboard(\.html)?)(\/|$)/.test(url.pathname)) {
		return Response.json({ error: "Not found" }, { status: 404, headers: cors });
	}

	// ── GitHub OAuth endpoints ──
	if (url.pathname === "/auth/login" && request.method === "GET") {
		return handleAuthLogin(request, env, addresses);
	}
	if (url.pathname === "/auth/callback" && request.method === "GET") {
		return handleAuthCallback(request, url, env, addresses);
	}
	if (url.pathname === "/auth/me" && request.method === "GET") {
		return handleAuthMe(request, env, cors);
	}
	if (url.pathname === "/auth/logout" && request.method === "POST") {
		return handleAuthLogout(request, env, cors, addresses);
	}

	// ── Claim API (Phase 3 — requires KV) ──
	if (url.pathname === "/api/claim" && request.method === "POST") {
		if (staleSite) return reloadSite();
		return handleClaim(request, env, cors, addresses);
	}
	if (url.pathname.startsWith("/api/check/")) {
		const username = url.pathname.slice("/api/check/".length).toLowerCase();
		return handleCheck(username, env, cors);
	}

	// ── Gallery API ──
	if (url.pathname === "/api/gallery" && request.method === "POST") {
		return handleGallerySubmit(request, env, cors);
	}
	if (url.pathname === "/api/gallery" && request.method === "GET") {
		const size = url.searchParams.get("limit");
		const after = url.searchParams.get("after");
		if (size !== null || after !== null) {
			if (!size || !/^[1-9]\d{0,2}$/.test(size) || Number(size) > 500 ||
				(after !== null && !/^[a-zA-Z0-9-]{1,80}$/.test(after))) {
				return Response.json({ error: "Invalid gallery page" }, { status: 400, headers: cors });
			}
			if (!env.FACE_REGISTRY) return Response.json({ items: [], next: null }, { headers: cors });
			return callGallery(env, { action: "publicPage", limit: Number(size), after }, cors);
		}
		return handleGalleryList(env, cors);
	}
	const download = GALLERY_DOWNLOAD.exec(url.pathname);
	if (download) {
		if (request.method !== "POST") return Response.json({ error: "POST required" }, { status: 405, headers: { ...cors, Allow: "POST, OPTIONS" } });
		const origin = request.headers.get("Origin");
		if (origin !== null && origin !== url.origin && !isTrustedOrigin(addresses, origin)) {
			return Response.json({ error: "Forbidden" }, { status: 403, headers: cors });
		}
		const id = download[1];
		if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,59}$/.test(id)) {
			return Response.json({ error: "Invalid gallery ID" }, { status: 400, headers: cors });
		}
		return callGallery(env, { action: "count", id }, cors);
	}
	if (url.pathname.startsWith("/api/gallery/") && request.method === "GET") {
		const id = url.pathname.slice("/api/gallery/".length);
		return handleGalleryGet(id, env, cors);
	}

	// ── Admin API ──
	if (url.pathname.startsWith("/api/admin/") && request.method !== "OPTIONS") {
		const token = getSessionToken(request);
		const session = token ? await getSession(token, env) : null;
		if (!isAdmin(session, env)) {
			return Response.json({ error: "Admin access required" }, { status: 403, headers: cors });
		}
		if (url.pathname === "/api/admin/gallery" && request.method === "GET") {
			return handleAdminGalleryList(env, cors);
		}
		if (url.pathname.startsWith("/api/admin/gallery/") && request.method === "DELETE") {
			const id = url.pathname.slice("/api/admin/gallery/".length);
			return handleAdminGalleryDelete(id, env, cors);
		}
		if (url.pathname.startsWith("/api/admin/gallery/") && request.method === "PUT") {
			const id = url.pathname.slice("/api/admin/gallery/".length);
			return handleAdminGalleryUpdate(request, id, env, cors);
		}
		if (url.pathname === "/api/admin/claims" && request.method === "GET") {
			return handleAdminClaimsList(env, cors, url.searchParams.get("cursor") || undefined);
		}
		if (url.pathname.startsWith("/api/admin/claims/") && request.method === "DELETE") {
			const username = url.pathname.slice("/api/admin/claims/".length);
			return releaseClaim({ kind: "admin" }, username, env, cors, claimId);
		}
		if (url.pathname === "/api/admin/bans" && request.method === "GET") {
			return handleAdminBansList(env, cors);
		}
		const ban = url.pathname.match(ADMIN_BAN);
		if (ban && request.method === "PUT") return handleAdminBan(request, ban[1], env, cors);
		if (ban && request.method === "DELETE") return handleAdminUnban(ban[1], env, cors);
		return Response.json({ error: "Not found" }, { status: 404, headers: cors });
	}

	// ── Account API (authenticated user's own data) ──
	if (url.pathname.startsWith("/api/account/") && request.method !== "OPTIONS") {
		const token = getSessionToken(request);
		const session = token ? await getSession(token, env) : null;
		if (!session) {
			return Response.json({ error: "Login required" }, { status: 401, headers: cors });
		}
		const owner: Owner = { githubUser: session.githubUser, githubId: session.githubId };
		if (url.pathname === "/api/account/claims" && request.method === "GET") {
			return handleAccountClaims(owner, env, cors, url.searchParams.get("cursor") || undefined);
		}
		if (url.pathname === "/api/account/gallery" && request.method === "GET") {
			return handleAccountGallery(owner, env, cors);
		}
		const claim = url.pathname.match(ACCOUNT_CLAIM);
		if (claim && request.method === "DELETE") {
			return releaseClaim({ kind: "owner", owner }, claim[1], env, cors, claimId);
		}
		const gallery = url.pathname.match(ACCOUNT_GALLERY);
		if (gallery && request.method === "DELETE") {
			return handleAccountGalleryDelete(owner, gallery[1], env, cors);
		}
		const reveal = url.pathname.match(ACCOUNT_REVEAL);
		if (reveal && request.method === "POST") {
			return revealClaimKey(owner, reveal[1], env, cors, claimId);
		}
		const rotate = url.pathname.match(ACCOUNT_KEY);
		if (rotate && request.method === "POST") {
			return handleAccountRegenerateKey(owner, rotate[1], env, cors, claimId, request.headers.get("Prefer") === "return=minimal");
		}
		return Response.json({ error: "Not found" }, { status: 404, headers: cors });
	}

	// ── Extract username from path ──
	// /alice → username="alice"
	// /alice/ws/viewer → username="alice", rest="/ws/viewer"
	// /alice/api/state → username="alice", rest="/api/state"
	// /alice/dashboard → username="alice", rest="/dashboard"
	const pathParts = url.pathname.split("/").filter(Boolean);
	const firstSegment = pathParts[0]?.toLowerCase();

	// Root or reserved path → let static assets handle it
	if (!firstSegment || isReservedPathSegment(firstSegment) || firstSegment.includes(".")) {
		return env.ASSETS ? env.ASSETS.fetch(request) : fetch(request);
	}

	const username = firstSegment;
	const rest = "/" + pathParts.slice(1).join("/");

	// ── Reject unknown sub-paths before they reach the Durable Object ──
	// An unrecognised route must 404 at the gate; letting it through is what
	// allowed a looser downstream matcher to serve it without auth.
	if (!FACE_ROUTES.has(rest) || (addresses.role === "live" && rest === "/dashboard")) {
		return Response.json({ error: "Not found" }, { status: 404, headers: cors });
	}

	// ── Config API — read/update persistent face settings ──
	if (rest === "/api/config" && request.method === "GET") {
		return handleGetConfig(username, env, cors);
	}
	if (rest === "/api/config" && request.method === "PUT") {
		if (staleSite) return reloadSite();
		// The face's room decides whether the key or account is current. Configuration
		// is the one route a signed-in owner may reach with their session.
		const key = providedKey(request);
		let actor: Actor | null = key ? { kind: "key", key } : null;
		if (!actor && addresses.role !== "live") {
			const token = getSessionToken(request);
			const session = token ? await getSession(token, env) : null;
			if (session) actor = { kind: "owner", owner: { githubUser: session.githubUser, githubId: session.githubId } };
		}
		if (!actor) return Response.json({ error: "Unauthorized" }, { status: 401, headers: cors });
		return handleUpdateConfig(request, username, actor, env, cors);
	}
	// Every other keyed route is checked by the room itself.
	if (needsKey(rest, request.method) && !providedKey(request)) {
		return Response.json({ error: "Unauthorized" }, { status: 401, headers: cors });
	}

	// ── Serve viewer/dashboard for GET on face root or /dashboard ──
	if (request.method === "GET" && (rest === "/" || rest === "")) {
		if (addresses.role === "my") {
			return new Response(null, { status: 302, headers: { Location: liveFace(addresses, username, url.searchParams) } });
		}
		return serveFaceViewer(username, env, cors, addresses);
	}
	if (request.method === "GET" && rest === "/dashboard") {
		return serveFaceDashboard(username, addresses);
	}

	// ── Route to Durable Object ──
	const id = env.FACE_ROOM.idFromName(username);
	const stub = env.FACE_ROOM.get(id);

	// Rewrite URL so the DO sees /ws/viewer, /api/state, etc. (not /alice/ws/viewer)
	const doUrl = new URL(request.url);
	doUrl.pathname = rest || "/";
	const doRequest = new Request(doUrl.toString(), request);
	// Set here, never taken from the visitor: the room checks keys for this name.
	doRequest.headers.set("X-Face-Username", username);
	return stub.fetch(doRequest);
}
