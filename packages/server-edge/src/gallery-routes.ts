import { getSession, getSessionToken, oauthEnabled } from "./auth-session.js";
import { validatePack } from "@agentface/renderer/pack-resolver";
import type { GalleryIndexEntry, GalleryRecord } from "./gallery-index.js";
import { callAccount, callGallery } from "./rooms.js";
import { containsBlockedWord } from "./username-policy.js";
import { GALLERY_TAGS, checkGalleryRateLimit, randomSuffix, slugify } from "./gallery-utils.js";

export interface GalleryRoutesEnv {
	FACE_REGISTRY?: KVNamespace;
	FACE_ROOM?: DurableObjectNamespace;
	GITHUB_CLIENT_ID: string;
	GITHUB_CLIENT_SECRET: string;
}

/** A complete face definition is a few kilobytes; leave generous room for custom artwork. */
const MAX_SUBMISSION_CHARS = 256 * 1024;

const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";

/** POST /api/gallery — submit a pack to the community gallery */
export async function handleGallerySubmit(
	request: Request,
	env: GalleryRoutesEnv,
	cors: Record<string, string>,
): Promise<Response> {
	if (!env.FACE_REGISTRY) {
		return Response.json({ error: "Registry not configured" }, { status: 503, headers: cors });
	}

	// With GitHub sign-in turned on, only signed-in accounts publish, and each is
	// limited exactly. Without it (a private deployment), a rough per-address limit applies.
	let authenticatedUser: string | null = null;
	let authorId: number | undefined;
	if (oauthEnabled(env)) {
		const token = getSessionToken(request);
		const session = token ? await getSession(token, env) : null;
		if (!session) return Response.json({ error: "Sign in with GitHub to publish", loginUrl: "/auth/login" }, { status: 401, headers: cors });
		authenticatedUser = session.githubUser;
		authorId = session.githubId;
	} else if (!(await checkGalleryRateLimit(request, env))) {
		return Response.json({ error: "Rate limit exceeded. Max 10 submissions per hour." }, { status: 429, headers: cors });
	}

	let body: Record<string, unknown>;
	try {
		const raw = await request.text();
		if (raw.length > MAX_SUBMISSION_CHARS) {
			return Response.json({ error: "Face is too large to publish" }, { status: 413, headers: cors });
		}
		body = JSON.parse(raw) || {};
	} catch {
		return Response.json({ error: "Invalid JSON" }, { status: 400, headers: cors });
	}

	const name = text(body.name);
	if (name.length < 2 || name.length > 50) {
		return Response.json({ error: "Name must be 2-50 characters" }, { status: 400, headers: cors });
	}

	let author: string;
	let authorType: "github" | "anonymous";
	if (authenticatedUser) {
		author = authenticatedUser;
		authorType = "github";
	} else {
		author = text(body.author);
		if (author.length < 2 || author.length > 50) {
			return Response.json({ error: "Author must be 2-50 characters" }, { status: 400, headers: cors });
		}
		authorType = "anonymous";
	}

	const tags = Array.isArray(body.tags) ? body.tags.filter((tag) => typeof tag === "string" && GALLERY_TAGS.has(tag)) : [];
	if (tags.length === 0) {
		return Response.json({ error: "At least one valid tag is required" }, { status: 400, headers: cors });
	}

	const checked = validatePack(body.pack);
	if (!checked.ok) {
		return Response.json({ error: `This face cannot be published: ${checked.errors.join("; ")}` }, { status: 400, headers: cors });
	}

	const description = text(body.description).slice(0, 300);
	if (containsBlockedWord(name) || containsBlockedWord(description)) {
		return Response.json({ error: "The name or description contains a word that is not allowed" }, { status: 400, headers: cors });
	}
	if (authorId !== undefined) {
		const counted = await callAccount(env, authorId, { action: "publish" }, cors);
		if (!counted.ok) return counted;
	}

	const slug = slugify(name);
	const id = slug ? `${slug}-${randomSuffix()}` : randomSuffix(10);

	const record: GalleryRecord = {
		id,
		name,
		author,
		...(authorType === "github" && authorId !== undefined && { authorId }),
		authorType,
		description,
		tags,
		pack: checked.pack as unknown as Record<string, unknown>,
		createdAt: new Date().toISOString(),
		downloads: 0,
	};
	const published = await callGallery(env, { action: "publish", record }, cors);
	if (!published.ok) return published;

	return Response.json({
		ok: true,
		id,
		url: `https://agentface.app/gallery#pack=${encodeURIComponent(`gallery:${id}`)}`,
	}, { status: 201, headers: cors });
}

/** The publisher's account number identifies them to us; it is not shown to everyone. */
function publicEntry<T extends { authorId?: number }>({ authorId: _authorId, ...entry }: T): Omit<T, "authorId"> {
	return entry;
}

/** GET /api/gallery — list all gallery packs (metadata only, no full pack JSON) */
export async function handleGalleryList(env: GalleryRoutesEnv, cors: Record<string, string>): Promise<Response> {
	if (!env.FACE_REGISTRY) return Response.json([], { headers: cors });
	const res = await callGallery(env, { action: "list" }, cors);
	if (!res.ok) return res;
	return Response.json((await res.json() as GalleryIndexEntry[]).map(publicEntry), { headers: cors });
}

/** GET /api/gallery/:id — get a single gallery pack (full pack JSON) */
export async function handleGalleryGet(id: string, env: GalleryRoutesEnv, cors: Record<string, string>): Promise<Response> {
	if (!id || id.length > 60) {
		return Response.json({ error: "Invalid gallery ID" }, { status: 400, headers: cors });
	}
	if (!env.FACE_REGISTRY) {
		return Response.json({ error: "Registry not configured" }, { status: 503, headers: cors });
	}

	try {
		const raw = await env.FACE_REGISTRY.get(`gallery:${id}`, "json") as GalleryRecord | null;
		if (!raw) {
			return Response.json({ error: "Not found" }, { status: 404, headers: cors });
		}

		// Counted in the listing. Rewriting the record here could undo an edit or a deletion.
		const counted = await callGallery(env, { action: "count", id });
		if (counted.ok) raw.downloads = (await counted.json() as { downloads: number }).downloads;

		return Response.json(publicEntry(raw), { headers: cors });
	} catch {
		return Response.json({ error: "Registry unavailable" }, { status: 503, headers: cors });
	}
}
