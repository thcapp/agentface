// Who may reach the self-hosted relay, and how much they may send.

/** True for addresses that only this computer can reach. */
export function isLoopback(host: string): boolean {
	const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
	return bare === "localhost" || bare === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare);
}

/** Why the relay must not start with these settings, or null when it may. */
export function startupProblem(host: string, apiKey: string): string | null {
	if (isLoopback(host) || apiKey) return null;
	return `FACE_HOST=${host} would let anyone on the network drive this face. Set FACE_API_KEY first, or leave FACE_HOST unset to stay on this computer.`;
}

export function parseOrigins(list: string | undefined): Set<string> {
	const origins = new Set<string>();
	for (const item of (list ?? "").split(",")) {
		const value = item.trim();
		if (!value) continue;
		try {
			origins.add(new URL(value).origin);
		} catch {
			throw new Error(`FACE_ALLOWED_ORIGINS has an entry that is not a URL: ${value}`);
		}
	}
	return origins;
}

/**
 * A browser always names the page behind a request. Scripts and agents send no Origin,
 * so they are judged by the API key alone; pages are limited to the relay's own and listed sites.
 * On a local relay its own pages must also be addressed by a local name: any site can point
 * its name at 127.0.0.1 and would otherwise count as the relay's own (DNS rebinding).
 */
export function allowedOrigin(req: Request, allowed: Set<string>, open = false): string | null | false {
	const origin = req.headers.get("origin");
	if (!origin) return null;
	if (allowed.has(origin)) return origin;
	const own = new URL(req.url);
	if (origin === own.origin && (open || isLoopback(own.hostname))) return origin;
	return false;
}

/** The body as text, or null when it is larger than max bytes. Stops reading at the limit. */
export async function readLimited(req: Request, max: number): Promise<string | null> {
	const bytes = await readLimitedBytes(req, max);
	return bytes && new TextDecoder().decode(bytes);
}

/** The body's bytes, or null when it is larger than max bytes. Stops reading at the limit. */
export async function readLimitedBytes(req: Request, max: number): Promise<Uint8Array | null> {
	const declared = Number(req.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > max) return null;
	if (!req.body) return new Uint8Array();
	const reader = req.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { value, done } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}
