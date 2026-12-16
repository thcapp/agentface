import type { ClaimRecord } from "./face-record.js";
import { listKeys, type GalleryIndexEntry } from "./gallery-index.js";
import { callFaceRecord, callGallery } from "./rooms.js";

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

export function handleAccountClaims(githubUser: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return listClaims(env, cors, (claim) => claim.githubUser === githubUser && {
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
		createdAt: claim.createdAt,
	}));
}

export async function handleAccountGallery(githubUser: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	const res = await callGallery(env, { action: "list" }, cors);
	if (!res.ok) return res;
	const all = await res.json() as GalleryIndexEntry[];
	return Response.json(all.filter((entry) => entry.author === githubUser && entry.authorType === "github"), { headers: cors });
}

export function handleAccountClaimDelete(githubUser: string, username: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callFaceRecord(env, { action: "release", username, githubUser }, cors);
}

export function handleAdminClaimDelete(username: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callFaceRecord(env, { action: "release", username }, cors);
}

export function handleAccountRegenerateKey(githubUser: string, username: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callFaceRecord(env, { action: "rotate-key", username, githubUser }, cors);
}

export function handleAccountGalleryDelete(author: string, id: string, env: AccountAdminEnv, cors: Cors): Promise<Response> {
	return callGallery(env, { action: "delete", id, author }, cors);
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
