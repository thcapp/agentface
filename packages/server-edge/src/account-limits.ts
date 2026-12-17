/**
 * Per-account limits: how many names a GitHub account holds and how often it
 * publishes to the Gallery.
 *
 * One Durable Object per account counts them, one request at a time, so a burst
 * of requests cannot all see "under the limit" and all succeed. KV alone could
 * not do that: its reads can be a minute behind its writes.
 */

import { type Owner, ownsRecord } from "./auth-session.js";
import type { ClaimRecord } from "./face-record.js";
import { listKeys } from "./gallery-index.js";

export const NAMES_PER_ACCOUNT = 5;
export const PUBLISHES_PER_HOUR = 10;
const HOUR_MS = 60 * 60_000;
/** A new name is written to KV moments after it is reserved; trust it until then. */
const SETTLE_MS = 2 * 60_000;

export type AccountRequest =
	/** Hold a place for a name about to be claimed. */
	| { action: "reserve"; owner: Owner; username: string }
	/** The claim failed, or the owner gave the name up. */
	| { action: "release"; username: string }
	/** Count one Gallery publication. */
	| { action: "publish" };

/** Contains a colon, which no username can, so it never collides with a face. */
export const accountRoom = (githubId: number) => `account:${githubId}`;

interface AccountEnv {
	FACE_REGISTRY?: KVNamespace;
}

const reply = (body: unknown, status = 200) => Response.json(body, { status });

type Names = Record<string, number>;

/** The names this account holds, read from KV the first time and kept here after. */
async function names(ctx: DurableObjectState, kv: KVNamespace, owner: Owner): Promise<Names> {
	const stored = await ctx.storage.get("names") as Names | undefined;
	if (stored) return stored;
	const found: Names = {};
	for (const key of await listKeys(kv, "face:")) {
		const record = await kv.get(key, "json") as ClaimRecord | null;
		if (record?.username && ownsRecord(record, owner)) found[record.username] = 0;
	}
	return found;
}

/** Forget names that were released elsewhere, for example by an admin. */
async function prune(held: Names, kv: KVNamespace, owner: Owner): Promise<void> {
	const settled = Date.now() - SETTLE_MS;
	for (const [username, at] of Object.entries(held)) {
		if (at > settled) continue;
		const record = await kv.get(`face:${username}`, "json") as ClaimRecord | null;
		if (!record || !ownsRecord(record, owner)) delete held[username];
	}
}

export async function accountHandler(ctx: DurableObjectState, env: AccountEnv, request: AccountRequest): Promise<Response> {
	const kv = env.FACE_REGISTRY;
	if (!kv) return reply({ error: "Registry not configured" }, 503);
	try {
		if (request.action === "publish") {
			const since = Date.now() - HOUR_MS;
			const recent = ((await ctx.storage.get("publishes") as number[] | undefined) ?? []).filter((at) => at > since);
			if (recent.length >= PUBLISHES_PER_HOUR) {
				return reply({ error: `You can publish ${PUBLISHES_PER_HOUR} faces an hour. Try again later.` }, 429);
			}
			await ctx.storage.put("publishes", [...recent, Date.now()]);
			return reply({ ok: true });
		}

		if (request.action === "release") {
			const held = await ctx.storage.get("names") as Names | undefined;
			if (held && request.username in held) {
				delete held[request.username];
				await ctx.storage.put("names", held);
			}
			return reply({ ok: true });
		}

		const held = await names(ctx, kv, request.owner);
		if (!(request.username in held) && Object.keys(held).length >= NAMES_PER_ACCOUNT) await prune(held, kv, request.owner);
		if (!(request.username in held) && Object.keys(held).length >= NAMES_PER_ACCOUNT) {
			await ctx.storage.put("names", held);
			return reply({ error: `An account can hold ${NAMES_PER_ACCOUNT} names. Give one up to claim another.` }, 429);
		}
		held[request.username] = Date.now();
		await ctx.storage.put("names", held);
		return reply({ ok: true });
	} catch {
		return reply({ error: "Registry unavailable" }, 503);
	}
}
