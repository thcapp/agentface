/**
 * The community gallery listing.
 *
 * One Durable Object owns it. The listing used to be a single KV value that every
 * publish read, changed and wrote back, so two people publishing together both
 * succeeded and one face disappeared from the list. Each face is now its own entry,
 * and the list can be rebuilt from the published records.
 */

import { type Owner, ownsRecord } from "./auth-session.js";

export interface GalleryIndexEntry {
	id: string;
	name: string;
	author: string;
	/** The publisher's GitHub account number, for faces published while signed in. */
	authorId?: number;
	authorType: "github" | "anonymous";
	description: string;
	tags: string[];
	createdAt: string;
	downloads: number;
	featured?: boolean;
}

export interface GalleryRecord extends GalleryIndexEntry {
	pack: Record<string, unknown>;
}

export type GalleryRequest =
	| { action: "list" }
	| { action: "publicPage"; limit: number; after: string | null }
	| { action: "publish"; record: GalleryRecord }
	| { action: "count"; id: string }
	| { action: "update"; id: string; updates: Record<string, unknown> }
	/** When owner is set, only that GitHub account's own face is removed. */
	| { action: "delete"; id: string; owner?: Owner };

/** Contains a colon, which no username can, so it never collides with a face. */
export const GALLERY_ROOM = "gallery:__index__";
const LEGACY_INDEX = "gallery:__index__";

interface GalleryEnv {
	FACE_REGISTRY?: KVNamespace;
}

const reply = (body: unknown, status = 200) => Response.json(body, { status });
const entryKey = (id: string) => `entry:${id}`;

function toEntry({ pack: _pack, ...entry }: GalleryRecord): GalleryIndexEntry {
	return entry;
}

/** Every key with this prefix. KV returns at most 1000 at a time. */
export async function listKeys(kv: KVNamespace, prefix: string): Promise<string[]> {
	const names: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await kv.list({ prefix, cursor });
		names.push(...page.keys.map((key) => key.name));
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return names;
}

/** First use: read every published record, including any the old list had lost. */
async function build(ctx: DurableObjectState, kv: KVNamespace): Promise<void> {
	if (await ctx.storage.get("galleryReady")) return;
	for (const name of await listKeys(kv, "gallery:")) {
		if (name === LEGACY_INDEX) continue;
		// A download may have initialized this entry before the first listing.
		if (await ctx.storage.get(entryKey(name.slice("gallery:".length)))) continue;
		const record = await kv.get(name, "json") as GalleryRecord | null;
		if (record?.id) await ctx.storage.put(entryKey(record.id), toEntry(record));
	}
	await ctx.storage.put("galleryReady", true);
}

async function entries(ctx: DurableObjectState): Promise<GalleryIndexEntry[]> {
	const stored = await ctx.storage.list({ prefix: "entry:" }) as Map<string, GalleryIndexEntry>;
	return [...stored.values()].sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
}

export async function galleryHandler(ctx: DurableObjectState, env: GalleryEnv, request: GalleryRequest): Promise<Response> {
	const kv = env.FACE_REGISTRY;
	if (!kv) return reply({ error: "Registry not configured" }, 503);
	try {
		// Internal Gallery requests are serialized by FaceRoom. Never start a full
		// listing rebuild for a counter event, or resurrect a deleted face from stale KV.
		if (request.action === "count") {
			const key = entryKey(request.id);
			let entry = await ctx.storage.get<GalleryIndexEntry>(key);
			if (!entry && !await ctx.storage.get("galleryReady")) {
				const record = await kv.get(`gallery:${request.id}`, "json") as GalleryRecord | null;
				if (record?.id === request.id) entry = toEntry(record);
			}
			if (!entry) return reply({ error: "Not found" }, 404);
			entry.downloads = (entry.downloads ?? 0) + 1;
			await ctx.storage.put(key, entry);
			return reply({ downloads: entry.downloads });
		}

		await build(ctx, kv);
		if (request.action === "list") return reply(await entries(ctx));
		if (request.action === "publicPage") {
			// Use key order, not a sorted copy of the full listing. One extra row tells us if there is more.
			const { limit, after } = request;
			const page = await ctx.storage.list<GalleryIndexEntry>({
				prefix: "entry:", limit: limit + 1, ...(after && { startAfter: entryKey(after) }),
			});
			const items = [...page.values()].slice(0, limit).map(({ authorId: _owner, ...entry }) => entry);
			return reply({ items, next: page.size > limit ? items[limit - 1].id : null });
		}

		if (request.action === "publish") {
			await kv.put(`gallery:${request.record.id}`, JSON.stringify(request.record));
			await ctx.storage.put(entryKey(request.record.id), toEntry(request.record));
			return reply({ ok: true, id: request.record.id });
		}

		const entry = await ctx.storage.get(entryKey(request.id)) as GalleryIndexEntry | undefined;
		if (!entry) return reply({ error: "Not found" }, 404);

		if (request.action === "delete") {
			if (request.owner !== undefined && (entry.authorType !== "github" || !ownsRecord({ githubUser: entry.author, githubId: entry.authorId }, request.owner))) {
				return reply({ error: "Not yours" }, 403);
			}
			await kv.delete(`gallery:${entry.id}`);
			await ctx.storage.delete(entryKey(entry.id));
			return reply({ ok: true, deleted: entry.id });
		}

		const { featured, name, description, tags } = request.updates;
		const changes: Partial<GalleryIndexEntry> = {
			...(typeof featured === "boolean" && { featured }),
			...(typeof name === "string" && name.trim() && { name }),
			...(typeof description === "string" && { description }),
			...(Array.isArray(tags) && { tags: tags.filter((tag): tag is string => typeof tag === "string") }),
		};
		const record = await kv.get(`gallery:${entry.id}`, "json") as GalleryRecord | null;
		if (!record) return reply({ error: "Not found" }, 404);
		await kv.put(`gallery:${entry.id}`, JSON.stringify({ ...record, ...changes }));
		await ctx.storage.put(entryKey(entry.id), { ...entry, ...changes });
		return reply({ ok: true, id: entry.id });
	} catch {
		return reply({ error: "Gallery unavailable" }, 503);
	}
}
