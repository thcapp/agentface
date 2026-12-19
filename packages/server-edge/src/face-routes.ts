import { parsePackRef, resolvePack } from "@agentface/renderer/pack-resolver";
import { type Addresses, viewerSocket } from "./addresses.js";
import { getSession, getSessionToken, isAdmin, oauthEnabled, type Owner } from "./auth-session.js";
import type { Actor } from "./face-record.js";
import { callAccount, callFaceRecord, callRoom, type PublicFace, roomFace } from "./rooms.js";
import { validateClaimUsername } from "./username-policy.js";
import { renderUnclaimedHtml, renderViewerHtml } from "./viewer-pages.js";

export interface FaceRoutesEnv {
	FACE_REGISTRY?: KVNamespace;
	FACE_ROOM?: DurableObjectNamespace;
	FACE_API_KEY: string;
	GITHUB_CLIENT_ID: string;
	GITHUB_CLIENT_SECRET: string;
	ADMIN_GITHUB_IDS?: string;
}

/** The parts of a stored face record that decide what the viewer renders. */
interface FaceAppearanceRecord {
	face?: string;
	config?: { pack?: unknown; outfit?: unknown };
}

/**
 * KV missed: ask the face's room, which holds the record. Only for names that could
 * have been claimed, so mistyped or reserved names never wake a room.
 */
function freshClaim(username: string, env: FaceRoutesEnv): Promise<PublicFace | null | undefined> {
	const valid = validateClaimUsername(username);
	return valid.ok && valid.username === username ? roomFace(env, username) : Promise.resolve(null);
}

/** Serve the face viewer HTML with the username's WebSocket URL injected */
export async function serveFaceViewer(username: string, env: FaceRoutesEnv, cors: Record<string, string>, addresses: Addresses): Promise<Response> {
	const socket = viewerSocket(addresses.live, username);
	const overlay = addresses.role === "live";
	let record: FaceAppearanceRecord | null = null;
	let claimed = true; // assume claimed if no KV

	if (env.FACE_REGISTRY) {
		try {
			record = await env.FACE_REGISTRY.get(`face:${username}`, "json") as FaceAppearanceRecord | null;
			if (!record) claimed = false;
		} catch { /* KV unavailable */ }
	}
	if (!claimed) {
		const fresh = await freshClaim(username, env);
		if (fresh !== null) {
			claimed = true;
			record = fresh ?? null;
		}
	}

	if (!claimed) {
		return serveUnclaimedPage(username, cors, addresses);
	}

	const page = (html: string) => new Response(html, {
		headers: { "Content-Type": "text/html; charset=utf-8", ...cors },
	});

	// An appearance applied through the config API wins over the claim-time choice.
	const outfit = typeof record?.config?.outfit === "string" ? record.config.outfit : undefined;
	const ref = parsePackRef(record?.config?.pack ?? record?.face ?? "default");

	// Bundled packs are fetched by the element itself, so they need no inlining and
	// keep their shared cache. Only gallery and custom appearances are resolved here —
	// those are the ones the viewer previously could not express and rendered as Default.
	if (!ref || ref.kind === "builtin") {
		return page(renderViewerHtml(username, ref?.id ?? "default", socket, { outfit, overlay }));
	}

	const resolved = await resolvePack(ref, {
		builtin: async () => null,
		// Read the record directly rather than through the API, so simply viewing a
		// face does not count as a gallery download.
		gallery: async (id: string) => (env.FACE_REGISTRY
			? await env.FACE_REGISTRY.get(`gallery:${id}`, "json")
			: null),
	});

	if (!resolved.ok) {
		// Never present a different character as this face. Render the default look,
		// but say plainly that the configured appearance failed rather than passing
		// the substitute off as the real thing.
		return page(renderViewerHtml(username, "default", socket, {
			overlay,
			notice: `This face's configured appearance could not be loaded (${resolved.error}). Showing the default look.`,
		}));
	}

	return page(renderViewerHtml(username, "default", socket, { pack: resolved.pack, outfit, overlay }));
}

/** Serve dashboard pointing at a specific face */
export function serveFaceDashboard(username: string, addresses: Addresses): Response {
	// The dashboard saves to this socket's host, which must be where the session cookie is.
	const wsUrl = viewerSocket(addresses.my, username);
	// `user` is the account that owns this face. It used to be sent as `face`, which
	// the dashboard then looked up as a pack name, missed, and replaced with an
	// unrelated character. `face` is still sent so already-deployed dashboards keep
	// working; newer ones read `user` for identity and `pack` for appearance.
	const params = new URLSearchParams({
		server: wsUrl,
		user: username,
		face: username,
	});
	return new Response(null, {
		status: 302,
		headers: { Location: `/dashboard?${params}` },
	});
}

/** Page shown for unclaimed usernames */
function serveUnclaimedPage(username: string, cors: Record<string, string>, addresses: Addresses): Response {
	const html = renderUnclaimedHtml(username, { address: `${new URL(addresses.live).host}/${username}`, claimUrl: addresses.claim });
	return new Response(html, {
		status: 404,
		headers: { "Content-Type": "text/html; charset=utf-8", ...cors },
	});
}

/** Claim a username. If OAuth is configured, requires session. */
export async function handleClaim(request: Request, env: FaceRoutesEnv, cors: Record<string, string>, addresses: Addresses): Promise<Response> {
	if (!env.FACE_REGISTRY) {
		return Response.json({ error: "Registry not configured" }, { status: 503, headers: cors });
	}

	// If OAuth is configured, require authentication
	let owner: Owner | undefined;
	let limited = false;
	if (oauthEnabled(env)) {
		const token = getSessionToken(request);
		if (!token) {
			return Response.json({ error: "Login required", loginUrl: "/auth/login" }, { status: 401, headers: cors });
		}
		const session = await getSession(token, env);
		if (!session) {
			return Response.json({ error: "Login required", loginUrl: "/auth/login" }, { status: 401, headers: cors });
		}
		owner = { githubUser: session.githubUser, githubId: session.githubId };
		limited = !isAdmin(session, env);
	}

	let body: { username?: string; face?: string };
	try {
		body = await request.json() as { username?: string; face?: string };
	} catch {
		return Response.json({ error: "Invalid JSON" }, { status: 400, headers: cors });
	}
	if (body?.face !== undefined && !parsePackRef(body.face)) {
		return Response.json({ error: "Invalid appearance reference" }, { status: 400, headers: cors });
	}

	const usernameValidation = validateClaimUsername(body?.username);
	if (!usernameValidation.ok) {
		return Response.json({ error: usernameValidation.error }, { status: usernameValidation.status, headers: cors });
	}
	const username = usernameValidation.username;

	// Uniqueness is decided by the username's Durable Object, never by KV. See face-record.ts.
	if (!env.FACE_ROOM) {
		return Response.json({ error: "Registry not configured" }, { status: 503, headers: cors });
	}

	// A private claim without an account cannot reveal its key later.
	const omitKey = request.headers.get("Prefer") === "return=minimal";
	const claimRes = owner?.githubId !== undefined
		? await callAccount(env, owner.githubId, { action: "claim", owner, username, face: body.face, limited, omitKey }, cors)
		: await callRoom(env, username, "/internal/claim", { username, face: body.face }, cors);

	if (!claimRes.ok) {
		const err = await claimRes.json().catch(() => ({ error: "Claim failed" })) as { error?: string };
		return Response.json({ error: err.error || "Claim failed" }, { status: claimRes.status, headers: cors });
	}

	const { record } = await claimRes.json() as { record: { apiKey?: string; claimId: string } };

	return Response.json({
		ok: true,
		username,
		claimId: record.claimId,
		apiKey: record.apiKey,
		url: `${addresses.live}/${username}`,
		wsUrl: viewerSocket(addresses.live, username),
		pushUrl: `${addresses.live}/${username}/api/state`,
	}, { headers: cors });
}

/** Check username availability */
export async function handleCheck(username: string, env: FaceRoutesEnv, cors: Record<string, string>): Promise<Response> {
	const usernameValidation = validateClaimUsername(username);
	if (!usernameValidation.ok) {
		return Response.json({ available: false, reason: usernameValidation.reason }, { headers: cors });
	}
	username = usernameValidation.username;
	if (!env.FACE_REGISTRY) {
		// No KV = all usernames "available" (first-come when KV is added)
		return Response.json({ available: true }, { headers: cors });
	}
	const existing = await env.FACE_REGISTRY.get(`face:${username}`);
	return Response.json({ available: !existing }, { headers: cors });
}

/** Get face config (public) */
export async function handleGetConfig(username: string, env: FaceRoutesEnv, cors: Record<string, string>): Promise<Response> {
	if (!env.FACE_REGISTRY) {
		return Response.json({ face: "default", config: {} }, { headers: cors });
	}
	try {
		const record = await env.FACE_REGISTRY.get(`face:${username}`, "json") as Record<string, unknown> | null
			?? await freshClaim(username, env) as Record<string, unknown> | null | undefined;
		if (record === undefined) throw new Error("Room unavailable");
		if (!record) {
			return Response.json({ error: "Not found" }, { status: 404, headers: cors });
		}
		// Return public config (no apiKey)
		return Response.json({
			username: record.username,
			face: record.face || "default",
			config: record.config || {},
		}, { headers: cors });
	} catch {
		return Response.json({ error: "Registry unavailable" }, { status: 503, headers: cors });
	}
}

/** Update face config (auth required) */
export async function handleUpdateConfig(
	request: Request,
	username: string,
	actor: Actor,
	env: FaceRoutesEnv,
	cors: Record<string, string>,
): Promise<Response> {
	if (!env.FACE_REGISTRY) {
		return Response.json({ error: "Registry not configured" }, { status: 503, headers: cors });
	}
	const updates = await request.json().catch(() => null);
	if (!updates || typeof updates !== "object") {
		return Response.json({ error: "Invalid request" }, { status: 400, headers: cors });
	}
	const claimId = request.headers.get("X-Claim-ID") || undefined;
	return callFaceRecord(env, { action: "configure", username, actor, updates, claimId }, cors);
}

