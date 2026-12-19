import { type Ban, isAdmin, type Owner, ownsRecord } from "./auth-session.js";
import type { Actor } from "./face-record.js";
import { CLAIM_PAGE_SIZE } from "./account-limits.js";
import { listKeys, type GalleryIndexEntry } from "./gallery-index.js";
import { callAccount, callFaceRecord, callGallery, callRoom } from "./rooms.js";

export interface AccountAdminEnv {
	FACE_REGISTRY?: KVNamespace;
	FACE_ROOM?: DurableObjectNamespace;
}

type Cors = Record<string, string>;

function claimPage(items: unknown[], next: string | null, cors: Cors) {
	return Response.json(items, { headers: {
		...cors, ...(next && { "X-Next-Cursor": next, "Access-Control-Expose-Headers": "X-Next-Cursor" }),
	} });
}

export async function handleAccountClaims(owner: Owner, env: AccountAdminEnv, cors: Cors, after?: string): Promise<Response> {
	if (owner.githubId === undefined) return Response.json({ error: "Login required" }, { status: 401, headers: cors });
	if (after && !/^[a-z0-9-]{1,32}$/.test(after)) return Response.json({ error: "Invalid cursor" }, { status: 400, headers: cors });
	const result = await callAccount(env, owner.githubId, { action: "list", githubId: owner.githubId, after }, cors);
	if (!result.ok) return result;
	const { items, next } = await result.json() as { items: unknown[]; next: string | null };
	return claimPage(items, next, cors);
}

export async function handleAdminClaimsList(env: AccountAdminEnv, cors: Cors, cursor?: string): Promise<Response> {
	try {
		if (!env.FACE_REGISTRY) throw new Error("Registry not configured");
		const page = await env.FACE_REGISTRY.list({ prefix: "face:", cursor, limit: CLAIM_PAGE_SIZE });
		const claims = await Promise.all(page.keys.map(async ({ name }) => {
			const response = await callRoom(env, name.slice("face:".length), "/internal/read-claim", { kind: "admin" });
			if (response.status === 404) return null;
			if (!response.ok) throw new Error("Cannot verify claim");
			return response.json();
		}));
		return claimPage(claims.filter(Boolean), page.list_complete ? null : page.cursor, cors);
	} catch {
		return Response.json({ error: "Registry unavailable" }, { status: 503, headers: cors });
	}
}

export async function handleAccountGallery(owner: Owner, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	const res = await callGallery(env, { action: "list" }, cors);
	if (!res.ok) return res;
	const all = await res.json() as GalleryIndexEntry[];
	return Response.json(all.filter((entry) => entry.authorType === "github" && ownsRecord({ githubUser: entry.author, githubId: entry.authorId }, owner)), { headers: cors });
}

export async function releaseClaim(actor: Actor, username: string, env: AccountAdminEnv, cors: Cors, expected?: string): Promise<Response> {
	const released = await callFaceRecord(env, { action: "release", username, actor, claimId: expected }, cors);
	if (!released.ok) return released;
	const { githubId, claimId } = await released.json() as { githubId?: number; claimId: string };
	if (githubId !== undefined) await callAccount(env, githubId, { action: "release", username, claimId });
	return Response.json({ ok: true, deleted: username }, { headers: cors });
}

export function revealClaimKey(owner: Owner, username: string, env: AccountAdminEnv, cors: Cors, claimId?: string): Promise<Response> {
	return callRoom(env, username, "/internal/read-claim", { kind: "owner", githubId: owner.githubId, claimId, reveal: true }, cors);
}

export function handleAccountRegenerateKey(owner: Owner, username: string, env: AccountAdminEnv, cors: Cors, claimId?: string, omitKey = false): Promise<Response> {
	return callFaceRecord(env, { action: "rotate-key", username, actor: { kind: "owner", owner }, claimId, omitKey }, cors);
}

export function handleAccountGalleryDelete(owner: Owner, id: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callGallery(env, { action: "delete", id, owner }, cors);
}

export function handleAdminGalleryDelete(id: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callGallery(env, { action: "delete", id }, cors);
}

export function handleAdminGalleryList(env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callGallery(env, { action: "list" }, cors);
}

export async function handleAdminGalleryUpdate(request: Request, id: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	const updates = await request.json().catch(() => null);
	if (!updates || typeof updates !== "object") return Response.json({ error: "Invalid JSON" }, { status: 400, headers: cors });
	return callGallery(env, { action: "update", id, updates: updates as Record<string, unknown> }, cors);
}

// ── Ban list ──

/** A GitHub account number from the path, or null. */
function accountNumber(raw: string): number | null {
	return /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : null;
}

export async function handleAdminBansList(env: AccountAdminEnv, cors: Cors): Promise<Response> {
	if (!env.FACE_REGISTRY) return Response.json([], { headers: cors });
	try {
		const bans: Ban[] = [];
		for (const key of await listKeys(env.FACE_REGISTRY, "ban:")) {
			const ban = await env.FACE_REGISTRY.get(key, "json") as Ban | null;
			if (ban) bans.push(ban);
		}
		return Response.json(bans, { headers: cors });
	} catch {
		return Response.json({ error: "Registry unavailable" }, { status: 503, headers: cors });
	}
}

export async function handleAdminBan(request: Request, raw: string, env: AccountAdminEnv & { ADMIN_GITHUB_IDS?: string }, cors: Cors): Promise<Response> {
	const githubId = accountNumber(raw);
	if (githubId === null) return Response.json({ error: "Give a GitHub account number" }, { status: 400, headers: cors });
	if (isAdmin({ githubUser: "", githubId, githubAvatar: "", createdAt: "" }, env)) {
		return Response.json({ error: "An admin cannot be banned" }, { status: 400, headers: cors });
	}
	if (!env.FACE_REGISTRY) return Response.json({ error: "Registry not configured" }, { status: 503, headers: cors });
	const body = await request.json().catch(() => ({})) as { reason?: unknown; githubUser?: unknown };
	const ban: Ban = {
		githubId,
		...(typeof body.githubUser === "string" && body.githubUser && { githubUser: body.githubUser.slice(0, 100) }),
		...(typeof body.reason === "string" && body.reason && { reason: body.reason.slice(0, 300) }),
		bannedAt: new Date().toISOString(),
	};
	await env.FACE_REGISTRY.put(`ban:${githubId}`, JSON.stringify(ban));
	return Response.json({ ok: true, ban }, { headers: cors });
}

export async function handleAdminUnban(raw: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	const githubId = accountNumber(raw);
	if (githubId === null) return Response.json({ error: "Give a GitHub account number" }, { status: 400, headers: cors });
	await env.FACE_REGISTRY?.delete(`ban:${githubId}`);
	return Response.json({ ok: true }, { headers: cors });
}
