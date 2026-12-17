/** Calls from the worker to the Durable Objects that own stored data. */

import { type AccountRequest, accountRoom } from "./account-limits.js";
import type { RecordChange } from "./face-record.js";
import { GALLERY_ROOM, type GalleryRequest } from "./gallery-index.js";

export interface RoomsEnv {
	FACE_ROOM?: DurableObjectNamespace;
}

async function callRoom(env: RoomsEnv, room: string, path: string, body: unknown, cors: Record<string, string>): Promise<Response> {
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

export function callFaceRecord(env: RoomsEnv, change: RecordChange, cors: Record<string, string>): Promise<Response> {
	return callRoom(env, change.username, "/internal/record", change, cors);
}

export function callGallery(env: RoomsEnv, request: GalleryRequest, cors: Record<string, string> = {}): Promise<Response> {
	return callRoom(env, GALLERY_ROOM, "/internal/gallery", request, cors);
}

export function callAccount(env: RoomsEnv, githubId: number, request: AccountRequest, cors: Record<string, string> = {}): Promise<Response> {
	return callRoom(env, accountRoom(githubId), "/internal/account", request, cors);
}
