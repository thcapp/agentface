/**
 * The stored record behind a username: who owns it, its key and its settings.
 *
 * The username's Durable Object is the only writer. KV holds a copy for viewers,
 * auth and account lists, but it has no transactions and can serve old values, so
 * it can decide nothing. FaceRoom runs these handlers inside blockConcurrencyWhile,
 * because Durable Object requests may otherwise interleave while waiting on KV.
 */

import { savedAppearance } from "./appearance.js";
import { parsePackRef } from "@agentface/renderer/pack-resolver";
import { type Owner, ownsRecord } from "./auth-session.js";

export interface ClaimRecord {
	username: string;
	face: string;
	apiKey: string;
	createdAt: string;
	config: Record<string, unknown>;
	githubUser?: string;
	githubId?: number;
}

interface RecordEnv {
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

/**
 * Before this object became the only writer, settings and new keys went to KV alone.
 * Trust KV until the first write here; after that, never let an old KV copy win.
 */
export async function loadRecord(ctx: DurableObjectState, env: RecordEnv, username: string): Promise<ClaimRecord | null> {
	const claim = await ctx.storage.get("claim") as ClaimRecord | undefined;
	if (await ctx.storage.get("recordOwned")) return claim ?? null;
	const copy = await env.FACE_REGISTRY?.get(`face:${username}`, "json") as ClaimRecord | null | undefined;
	return copy ?? claim ?? null;
}

/** Save to both stores, or leave both as they were. */
async function saveRecord(ctx: DurableObjectState, env: RecordEnv, record: ClaimRecord): Promise<void> {
	await env.FACE_REGISTRY?.put(`face:${record.username}`, JSON.stringify(record));
	await ctx.storage.put("claim", record);
	await ctx.storage.put("recordOwned", true);
}

export async function claimHandler(ctx: DurableObjectState, env: RecordEnv, request: Request): Promise<Response> {
	const body = await request.json().catch(() => null) as { username?: string; face?: string; owner?: Owner } | null;
	if (!body?.username) return reply({ error: "Invalid request" }, 400);
	try {
		if (await loadRecord(ctx, env, body.username)) return reply({ error: "Username is taken" }, 409);
		const record: ClaimRecord = {
			username: body.username,
			face: body.face || "default",
			apiKey: newApiKey(),
			createdAt: new Date().toISOString(),
			config: {},
			...(body.owner && { githubUser: body.owner.githubUser }),
			...(body.owner?.githubId !== undefined && { githubId: body.owner.githubId }),
		};
		await saveRecord(ctx, env, record);
		return reply({ ok: true, record });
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
	updates?: unknown;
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
export async function checkKey(ctx: DurableObjectState, env: RecordEnv, username: string, key: string | null): Promise<boolean> {
	return keyMatches(env, await loadRecord(ctx, env, username), key);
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
		const record = await loadRecord(ctx, env, change.username);
		const { actor } = change;
		if (actor.kind === "key" && !keyMatches(env, record, actor.key)) return reply({ error: "Unauthorized" }, 401);
		if (!record) return reply({ error: "Not found" }, 404);
		if (actor.kind === "owner") {
			if (!ownsRecord(record, actor.owner)) return reply({ error: "Not yours" }, 403);
			// A name claimed before account numbers were kept now belongs to this account number.
			if (record.githubId === undefined && actor.owner.githubId !== undefined) record.githubId = actor.owner.githubId;
		}

		if (change.action === "release") {
			await env.FACE_REGISTRY?.delete(`face:${change.username}`);
			await ctx.storage.put("recordOwned", true);
			await ctx.storage.delete("claim");
			return reply({ ok: true, deleted: change.username });
		}
		if (change.action === "rotate-key") {
			record.apiKey = newApiKey();
			await saveRecord(ctx, env, record);
			return reply({ ok: true, username: record.username, apiKey: record.apiKey });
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
