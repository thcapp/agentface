/** Calls from the worker to the Durable Objects that own stored data. */

import type { AccountRequest } from "./account-limits.js";
import type { RecordChange } from "./face-record.js";
import { GALLERY_ROOM, type GalleryRequest } from "./gallery-index.js";

export interface RoomsEnv {
	FACE_ROOM?: DurableObjectNamespace;
}

export async function callRoom(env: RoomsEnv, room: string, path: string, body: unknown, cors: Record<string, string> = {}): Promise<Response> {
	if (!env.FACE_ROOM) return Response.json({ error: "Registry not configured" }, { status: 503, headers: cors });
	try {
		const res = await env.FACE_ROOM.get(env.FACE_ROOM.idFromName(room)).fetch(new Request(`https://face.internal${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}));
		return Response.json(await res.json(), { status: res.status, headers: cors });
	} catch {
		return Response.json({ error: "Registry unavailable" }, { status: 503, headers: cors });
	}
}

/** What anyone may read about a claimed face. */
export interface PublicFace {
	username: string;
	face: string;
	config: Record<string, unknown>;
}

/**
 * Ask the face's own room what viewers may see. KV is not asked: after a claim, a
 * release or a new owner its copy can be a minute old at other edges, either way.
 * Null: not claimed. Undefined: the room could not be asked, so nobody knows.
 */
export async function roomFace(env: RoomsEnv, username: string): Promise<PublicFace | null | undefined> {
	if (!env.FACE_ROOM) return undefined;
	const res = await callRoom(env, username, "/internal/face", { username }, {});
	if (res.status === 404) return null;
	return res.ok ? await res.json() as PublicFace : undefined;
}

export function callFaceRecord(env: RoomsEnv, change: RecordChange, cors: Record<string, string>): Promise<Response> {
	return callRoom(env, change.username, "/internal/record", change, cors);
}

export function callGallery(env: RoomsEnv, request: GalleryRequest, cors: Record<string, string> = {}): Promise<Response> {
	return callRoom(env, GALLERY_ROOM, "/internal/gallery", request, cors);
}

export function callAccount(env: RoomsEnv, githubId: number, request: AccountRequest, cors: Record<string, string> = {}): Promise<Response> {
	return callRoom(env, `account:${githubId}`, "/internal/account", request, cors);
}
