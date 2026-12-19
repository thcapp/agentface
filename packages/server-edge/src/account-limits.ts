/**
 * Per-account limits: how many names a GitHub account holds and how often it
 * publishes to the Gallery.
 *
 * One Durable Object per account counts them, one request at a time, so a burst
 * of requests cannot all see "under the limit" and all succeed. KV alone could
 * not do that: its reads can be a minute behind its writes.
 */

import type { Owner } from "./auth-session.js";
import { callRoom, type RoomsEnv } from "./rooms.js";

export const NAMES_PER_ACCOUNT = 5;
export const PUBLISHES_PER_HOUR = 10;
const HOUR_MS = 60 * 60_000;
export const CLAIM_PAGE_SIZE = 20;
const PREFIX = "name:";

export type AccountRequest =
	| { action: "claim"; owner: Owner; username: string; face?: string; limited: boolean; omitKey: boolean }
	| { action: "list"; githubId: number; after?: string }
	| { action: "release"; username: string; claimId: string }
	/** Count one Gallery publication. */
	| { action: "publish" };

interface AccountEnv extends RoomsEnv {
	FACE_REGISTRY?: KVNamespace;
}

const reply = (body: unknown, status = 200) => Response.json(body, { status });

// The index is a set of candidates, never proof of ownership. A transport
// failure must not look like a free slot or an empty account.
async function verify(ctx: DurableObjectState, env: AccountEnv, githubId: number, key: string, claimId: string) {
	const response = await callRoom(env, key.slice(PREFIX.length), "/internal/read-claim", { kind: "owner", githubId, claimId });
	if (response.ok) return response.json();
	if (![403, 404, 409].includes(response.status)) throw new Error("Cannot verify claim");
	await ctx.storage.delete(key);
	return null;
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

		if (request.action === "list") {
			const page = await ctx.storage.list<string>({
				prefix: PREFIX, limit: CLAIM_PAGE_SIZE + 1, ...(request.after && { startAfter: PREFIX + request.after }),
			});
			const candidates = [...page].slice(0, CLAIM_PAGE_SIZE);
			const items = await Promise.all(candidates.map(([key, id]) => verify(ctx, env, request.githubId, key, id)));
			const next = page.size > CLAIM_PAGE_SIZE ? candidates[CLAIM_PAGE_SIZE - 1][0].slice(PREFIX.length) : null;
			return reply({ items: items.filter(Boolean), next });
		}

		const key = PREFIX + request.username;
		const held = await ctx.storage.get<string>(key);
		if (request.action === "release") {
			if (held === request.claimId) await ctx.storage.delete(key);
			return reply({ ok: true });
		}

		const { owner, username, face, omitKey } = request;
		if (owner.githubId === undefined) return reply({ error: "Login required" }, 401);
		const githubId = owner.githubId;
		if (held && await verify(ctx, env, githubId, key, held)) return reply({ error: "Username is taken" }, 409);
		if (request.limited) {
			const slots = () => ctx.storage.list<string>({ prefix: PREFIX, limit: NAMES_PER_ACCOUNT });
			const current = await slots();
			if (current.size >= NAMES_PER_ACCOUNT) {
				await Promise.all([...current].map(([name, id]) => verify(ctx, env, githubId, name, id)));
				if ((await slots()).size >= NAMES_PER_ACCOUNT) {
					return reply({ error: `An account can hold ${NAMES_PER_ACCOUNT} names. Give one up to claim another.` }, 429);
				}
			}
		}

		// Serialized by this account room. Reserve before the face write so a lost
		// reply cannot orphan a successful claim. Recheck uncertain outcomes later.
		const claimId = crypto.randomUUID();
		await ctx.storage.put(key, claimId);
		const result = await callRoom(env, username, "/internal/claim", { username, face, owner, claimId, omitKey });
		if (result.status === 409) await ctx.storage.delete(key);
		return result;
	} catch {
		return reply({ error: "Registry unavailable" }, 503);
	}
}
