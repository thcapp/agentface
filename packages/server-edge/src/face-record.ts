/**
 * The stored record behind a username: who owns it, its key and its settings.
 *
 * The username's Durable Object is authoritative. KV holds viewer data, never
 * the key or owner. FaceRoom runs these handlers inside blockConcurrencyWhile,
 * because Durable Object requests may otherwise interleave while waiting on KV.
 */

import { savedAppearance } from "./appearance.js";
import { parsePackRef, serializePackRef } from "@agentface/renderer/pack-resolver";
import type { Owner } from "./auth-session.js";
import { validateClaimUsername } from "./username-policy.js";

export interface ClaimRecord {
	username: string;
	claimId: string;
	face: string;
	apiKey: string;
	createdAt: string;
	config: Record<string, unknown>;
	githubUser?: string;
	githubId?: number;
}

interface RecordEnv {
	HELD_FACE_NAMES?: string;
	FACE_REGISTRY?: KVNamespace;
	/** One key that works for every face, for a private server. */
	FACE_API_KEY?: string;
}

/** A saved look can hold a whole face definition, but not arbitrary data. */
export const MAX_CONFIG_CHARS = 256 * 1024;

const reply = (body: unknown, status = 200) => Response.json(body, { status });
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function newApiKey(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(24));
	return "oface_ak_" + Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function loadRecord(ctx: DurableObjectState): Promise<ClaimRecord | null> {
	return await ctx.storage.get<ClaimRecord>("claim") ?? null;
}

/** Publish the viewer copy before committing a new appearance. */
async function saveRecord(ctx: DurableObjectState, env: RecordEnv, record: ClaimRecord): Promise<void> {
	const { username, face, config } = record;
	await env.FACE_REGISTRY?.put(`face:${username}`, JSON.stringify({ username, face, config }));
	await ctx.storage.put("claim", record);
}

export async function claimHandler(ctx: DurableObjectState, env: RecordEnv, request: Request): Promise<Response> {
	const body = await request.json().catch(() => null) as { username?: string; face?: string; owner?: Owner; claimId?: string; omitKey?: boolean } | null;
	if (!body) return reply({ error: "Invalid request" }, 400);
	const valid = validateClaimUsername(body.username, env.HELD_FACE_NAMES);
	if (!valid.ok) return reply({ error: valid.error }, valid.status);
	try {
		if (await loadRecord(ctx)) return reply({ error: "Username is taken" }, 409);
		const record: ClaimRecord = {
			username: valid.username,
			claimId: body.claimId ?? crypto.randomUUID(),
			face: body.face || "default",
			apiKey: newApiKey(),
			createdAt: new Date().toISOString(),
			config: {},
			...(body.owner && { githubUser: body.owner.githubUser }),
			...(body.owner?.githubId !== undefined && { githubId: body.owner.githubId }),
		};
		await saveRecord(ctx, env, record);
		const { username, claimId, apiKey } = record;
		return reply({ ok: true, record: { username, claimId, ...(!body.omitKey && { apiKey }) } });
	} catch {
		return reply({ error: "Registry unavailable" }, 503);
	}
}

/** Who is asking. Checked here, against this object's own copy, never against KV. */
export type Actor =
	| { kind: "owner"; owner: Owner }
	| { kind: "key"; key: string }
	| { kind: "admin" };

export interface RecordChange {
	action: "release" | "rotate-key" | "configure";
	username: string;
	actor: Actor;
	claimId?: string;
	omitKey?: boolean;
	updates?: unknown;
}

export type ClaimRead =
	| { kind: "admin" }
	| { kind: "owner"; githubId: number; claimId?: string; reveal?: boolean };

/** Settings anyone may read: what the face looks like and what it shares. */
const PUBLIC_SETTINGS = ["pack", "look", "outfit", "captions", "voice"] as const;

/**
 * The only shape of a record that leaves the room for viewers, the viewer page and
 * GET /api/config. Named fields only, so a key, an owner or any other setting a
 * record carries cannot reach them.
 */
export function publicFace(record: ClaimRecord) {
	const config: Record<string, unknown> = {};
	for (const name of PUBLIC_SETTINGS) if (record.config?.[name] !== undefined) config[name] = record.config[name];
	return { username: record.username, face: record.face || "default", config };
}

/** Only the live record can authorize a key. A list never carries keys or arbitrary configuration. */
export async function readClaim(ctx: DurableObjectState, read: ClaimRead): Promise<Response> {
	const record = await loadRecord(ctx);
	if (!record) return reply({ error: "Not found" }, 404);
	const { username, claimId, createdAt, face, githubId, githubUser, config } = record;
	if (read.kind === "owner") {
		if (githubId === undefined || githubId !== read.githubId) return reply({ error: "Not yours" }, 403);
		if (read.claimId && claimId !== read.claimId) return reply({ error: "Claim changed" }, 409);
		if (read.reveal) return reply({ ok: true, username, apiKey: record.apiKey });
	}
	const ref = parsePackRef(face);
	const summary = {
		username, claimId, createdAt,
		face: ref && ref.kind !== "snapshot" ? serializePackRef(ref) : null,
		custom: ref?.kind === "snapshot" || config.pack != null || config.look != null,
	};
	if (read.kind === "admin") return reply({ ...summary, githubId, githubUser });
	return reply({
		...summary,
		config: { captions: config.captions === true, voice: config.voice === true },
	});
}

/** The routes an agent reaches with the face's key. */
export function needsKey(route: string, method: string): boolean {
	switch (route) {
		case "/ws/agent":
		case "/api/audio":
		case "/api/audio-done":
		case "/api/speak":
			return true;
		case "/api/state":
		case "/api/chat":
			return method === "POST";
		case "/api/config":
			return method === "PUT";
		default:
			return false;
	}
}

/** The key a request carries, from its Authorization header or ?token=. */
export function providedKey(request: Request): string | null {
	const auth = request.headers.get("authorization");
	if (auth?.startsWith("Bearer ")) return auth.slice(7);
	return new URL(request.url).searchParams.get("token");
}

function keyMatches(env: RecordEnv, record: ClaimRecord | null, key: string | null): boolean {
	if (!key) return false;
	if (record?.apiKey && record.apiKey === key) return true;
	return !!env.FACE_API_KEY && env.FACE_API_KEY === key;
}

/** Is this the face's current key? Read from this object, so a new or released key counts at once. */
export async function checkKey(ctx: DurableObjectState, env: RecordEnv, key: string | null): Promise<boolean> {
	return keyMatches(env, await loadRecord(ctx), key);
}

/** Returns an error message, or null once the updates are applied. */
function applySettings(record: ClaimRecord, updates: unknown): string | null {
	if (!isRecord(updates)) return "Invalid request";
	if ("holdSeconds" in updates) return "Send temporary appearances to /api/state";
	const config = updates.config;
	if (config !== undefined && !isRecord(config)) return "config must be an object";

	if (updates.face !== undefined) {
		if (!parsePackRef(updates.face)) return "Invalid appearance reference";
		record.face = updates.face as string;
	}
	if (config?.pack !== undefined && config.pack !== null && !parsePackRef(config.pack)) return "Invalid appearance in config.pack";
	for (const choice of ["captions", "voice"]) {
		if (config?.[choice] !== undefined && typeof config[choice] !== "boolean") return `config.${choice} must be true or false`;
	}

	const next = { ...record.config };
	// The newest choice is the one shown. An earlier custom look must not hide it.
	if (updates.face !== undefined || config?.pack !== undefined) {
		delete next.pack;
		delete next.look;
	}
	record.config = { ...next, ...config };
	if (JSON.stringify(record.config).length > MAX_CONFIG_CHARS) return "Settings are too large";
	return null;
}

export async function changeRecord(ctx: DurableObjectState, env: RecordEnv, change: RecordChange, publish: (message: object) => void): Promise<Response> {
	try {
		const { actor } = change;
		const record = await loadRecord(ctx);
		if (actor.kind === "key" && !keyMatches(env, record, actor.key)) return reply({ error: "Unauthorized" }, 401);
		if (!record) return reply({ error: "Not found" }, 404);
		if (actor.kind === "owner" && (record.githubId === undefined || record.githubId !== actor.owner.githubId)) return reply({ error: "Not yours" }, 403);
		if (change.claimId && record.claimId !== change.claimId) return reply({ error: "Claim changed" }, 409);

		if (change.action === "release") {
			await env.FACE_REGISTRY?.delete(`face:${change.username}`);
			await ctx.storage.delete("claim");
			return reply({ ok: true, deleted: change.username, githubId: record.githubId, claimId: record.claimId });
		}
		if (change.action === "rotate-key") {
			record.apiKey = newApiKey();
			await ctx.storage.put("claim", record);
			return reply({ ok: true, username: record.username, ...(!change.omitKey && { apiKey: record.apiKey }) });
		}
		const updated = structuredClone(record);
		const error = applySettings(updated, change.updates);
		if (error) return reply({ error }, error === "Settings are too large" ? 413 : 400);
		// Owners must be able to revoke sharing even if their Gallery pack has disappeared.
		const updates = change.updates;
		const changesLook = isRecord(updates) && (updates.face !== undefined ||
			(isRecord(updates.config) && (updates.config.pack !== undefined || updates.config.outfit !== undefined)));
		const appearance = changesLook ? await savedAppearance(updated, env.FACE_REGISTRY) : null;
		if (changesLook && !appearance) return reply({ error: "Unknown character" }, 400);
		await saveRecord(ctx, env, updated);
		if (appearance) publish(appearance);
		return reply({ ok: true, username: updated.username, face: updated.face, config: updated.config });
	} catch {
		return reply({ error: "Registry unavailable" }, 503);
	}
}
