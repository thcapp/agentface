import { type Ban, isAdmin, type Owner, ownsRecord } from "./auth-session.js";
import type { ClaimRecord } from "./face-record.js";
import { listKeys, type GalleryIndexEntry } from "./gallery-index.js";
import { callAccount, callFaceRecord, callGallery } from "./rooms.js";

export interface AccountAdminEnv {
	FACE_REGISTRY?: KVNamespace;
	FACE_ROOM?: DurableObjectNamespace;
}

type Cors = Record<string, string>;

/** Map every claimed face. A storage failure is an error, not an empty account. */
async function listClaims(env: AccountAdminEnv, cors: Cors, pick: (claim: ClaimRecord) => unknown): Promise<Response> {
	if (!env.FACE_REGISTRY) return Response.json([], { headers: cors });
	try {
		const claims = [];
		for (const name of await listKeys(env.FACE_REGISTRY, "face:")) {
			const data = await env.FACE_REGISTRY.get(name, "json") as ClaimRecord | null;
			const claim = data && pick(data);
			if (claim) claims.push(claim);
		}
		return Response.json(claims, { headers: cors });
	} catch {
		return Response.json({ error: "Registry unavailable" }, { status: 503, headers: cors });
	}
}

export function handleAccountClaims(owner: Owner, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return listClaims(env, cors, (claim) => ownsRecord(claim, owner) && {
		username: claim.username,
		face: claim.face,
		apiKey: claim.apiKey,
		createdAt: claim.createdAt,
		config: claim.config || null,
	});
}

export function handleAdminClaimsList(env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return listClaims(env, cors, (claim) => ({
		username: claim.username,
		face: claim.face,
		githubUser: claim.githubUser || null,
		githubId: claim.githubId ?? null,
		createdAt: claim.createdAt,
	}));
}

export async function handleAccountGallery(owner: Owner, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	const res = await callGallery(env, { action: "list" }, cors);
	if (!res.ok) return res;
	const all = await res.json() as GalleryIndexEntry[];
	return Response.json(all.filter((entry) => entry.authorType === "github" && ownsRecord({ githubUser: entry.author, githubId: entry.authorId }, owner)), { headers: cors });
}

export async function handleAccountClaimDelete(owner: Owner, username: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	const released = await callFaceRecord(env, { action: "release", username, actor: { kind: "owner", owner } }, cors);
	// Free the account's place now. A name an admin removes is noticed at the next claim.
	if (released.ok && owner.githubId !== undefined) await callAccount(env, owner.githubId, { action: "release", username });
	return released;
}

export function handleAdminClaimDelete(username: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callFaceRecord(env, { action: "release", username, actor: { kind: "admin" } }, cors);
}

export function handleAccountRegenerateKey(owner: Owner, username: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callFaceRecord(env, { action: "rotate-key", username, actor: { kind: "owner", owner } }, cors);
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
