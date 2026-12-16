/**
 * The stored record behind a username: who owns it, its key and its settings.
 *
 * The username's Durable Object is the only writer. KV holds a copy for viewers,
 * auth and account lists, but it has no transactions and can serve old values, so
 * it can decide nothing. FaceRoom runs these handlers inside blockConcurrencyWhile,
 * because Durable Object requests may otherwise interleave while waiting on KV.
 */

import { parsePackRef } from "@openface/renderer/pack-resolver";

export interface ClaimRecord {
	username: string;
	face: string;
	apiKey: string;
	createdAt: string;
	config: Record<string, unknown>;
	githubUser?: string;
}

interface RecordEnv {
	FACE_REGISTRY?: KVNamespace;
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
async function loadRecord(ctx: DurableObjectState, env: RecordEnv, username: string): Promise<ClaimRecord | null> {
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
	const body = await request.json().catch(() => null) as { username?: string; face?: string; githubUser?: string } | null;
	if (!body?.username) return reply({ error: "Invalid request" }, 400);
	try {
		if (await loadRecord(ctx, env, body.username)) return reply({ error: "Username is taken" }, 409);
		const record: ClaimRecord = {
			username: body.username,
			face: body.face || "default",
			apiKey: newApiKey(),
			createdAt: new Date().toISOString(),
			config: {},
			...(body.githubUser ? { githubUser: body.githubUser } : {}),
		};
		await saveRecord(ctx, env, record);
		return reply({ ok: true, record });
	} catch {
		return reply({ error: "Registry unavailable" }, 503);
	}
}

export interface RecordChange {
	action: "release" | "rotate-key" | "configure";
	username: string;
	/** When set, the change is refused unless this account owns the name. */
	githubUser?: string;
	updates?: unknown;
}

/** Returns an error message, or null once the updates are applied. */
function applySettings(record: ClaimRecord, updates: unknown): string | null {
	if (!isRecord(updates)) return "Invalid request";
	const config = updates.config;
	if (config !== undefined && !isRecord(config)) return "config must be an object";

	if (updates.face !== undefined) {
		if (!parsePackRef(updates.face)) return "Invalid appearance reference";
		record.face = updates.face as string;
	}
	if (config?.pack !== undefined && config.pack !== null && !parsePackRef(config.pack)) return "Invalid appearance in config.pack";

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

export async function changeRecord(ctx: DurableObjectState, env: RecordEnv, change: RecordChange): Promise<Response> {
	try {
		const record = await loadRecord(ctx, env, change.username);
		if (!record) return reply({ error: "Not found" }, 404);
		if (change.githubUser !== undefined && record.githubUser !== change.githubUser) return reply({ error: "Not yours" }, 403);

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
		await saveRecord(ctx, env, updated);
		return reply({ ok: true, username: updated.username, face: updated.face, config: updated.config });
	} catch {
		return reply({ error: "Registry unavailable" }, 503);
	}
}
