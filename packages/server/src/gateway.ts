// Chat relay shared by the Bun server and the edge relay.

export const DEFAULT_MAX_CHAT_CHARS = 4000;
export const DEFAULT_CHAT_TIMEOUT_MS = 60_000;

export interface GatewayConfig {
	url?: string;
	token?: string;
	sessionKey?: string;
	timeoutMs?: number;
	maxChars?: number;
}

export interface GatewayReply {
	status: number;
	body: unknown;
}

/** Forward one message. A gateway failure is never reported to the caller as success. */
export async function relayChat(config: GatewayConfig, request: Request): Promise<GatewayReply> {
	if (!config.url) return { status: 503, body: { error: "No gateway configured" } };

	let message: unknown;
	try {
		message = (await request.json() as { message?: unknown } | null)?.message;
	} catch {
		return { status: 400, body: { error: "Invalid JSON" } };
	}
	if (!message || typeof message !== "string") return { status: 400, body: { error: "message required" } };
	if (message.length > (config.maxChars ?? DEFAULT_MAX_CHAT_CHARS)) return { status: 413, body: { error: "message too long" } };

	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (config.token) headers.Authorization = `Bearer ${config.token}`;
	try {
		const res = await fetch(`${config.url}/api/message`, {
			method: "POST",
			headers,
			body: JSON.stringify({ message, sessionKey: config.sessionKey || "agent:main" }),
			signal: AbortSignal.timeout(config.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS),
		});
		if (!res.ok) return { status: 502, body: { error: `Gateway returned ${res.status}`, gatewayStatus: res.status } };
		const reply = await res.text();
		try {
			return { status: 200, body: JSON.parse(reply) };
		} catch {
			// An empty or plain-text acknowledgement is still a success.
			return { status: 200, body: { ok: true } };
		}
	} catch (error) {
		const timedOut = error instanceof Error && error.name === "TimeoutError";
		return timedOut
			? { status: 504, body: { error: "Gateway timed out" } }
			: { status: 502, body: { error: "Gateway unavailable" } };
	}
}
