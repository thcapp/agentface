// An in-memory Cloudflare that runs the real worker and the real FaceRoom.
// KV answers late, so code that depends on lucky timing fails here too.
import { FaceRoom, type FaceRoomEnv } from "../src/durable-object.js";
import worker from "../src/worker.js";

class RequestResponsePair { constructor(readonly request: string, readonly response: string) {} }

/** One end of a socket. The room keeps the server end; `sent` is what reached the visitor. */
export interface FakeSocket {
	readyState: number;
	sent: unknown[];
	closed?: { code: number; reason?: string };
	/** When Cloudflare last answered a ping on this socket without waking the room. */
	lastPing: Date | null;
	send(message: string): void;
	close(code?: number, reason?: string): void;
	serializeAttachment(value: unknown): void;
	deserializeAttachment(): unknown;
}
export function fakeSocket(): FakeSocket {
	let attachment: unknown = null;
	const socket: FakeSocket = {
		readyState: 1, sent: [], lastPing: null,
		send(message) { if (socket.readyState !== 1) throw new Error("Socket is closed"); socket.sent.push(JSON.parse(message)); },
		close(code, reason) { if (socket.readyState === 3) return; socket.readyState = 3; socket.closed = { code: code ?? 1000, reason }; },
		serializeAttachment(value) { attachment = structuredClone(value); },
		deserializeAttachment: () => structuredClone(attachment),
	};
	return socket;
}
class FakeWebSocketPair { 0 = fakeSocket(); 1 = fakeSocket(); }
Object.assign(globalThis, { WebSocketRequestResponsePair: RequestResponsePair, WebSocketPair: FakeWebSocketPair });

/** One room's storage, alarm and sockets. They outlive the FaceRoom, which Cloudflare drops when a room sleeps. */
export function fakeRoom(env: unknown, sockets: { viewer?: object[]; agent?: object[] } = {}, stored: Record<string, unknown> = {}) {
	const store = new Map<string, unknown>(Object.entries(stored));
	const counts = { reads: 0, writes: 0, alarms: 0, listed: 0 };
	const knownAgents = new Set<object>();
	let alarm: number | null = null;
	let autoResponse: RequestResponsePair | null = null;
	let queue: Promise<unknown> = Promise.resolve();
	const ctx = {
		storage: {
			get: async (key: string) => { counts.reads++; return structuredClone(store.get(key)); },
			put: async (key: string, value: unknown) => { counts.writes++; store.set(key, structuredClone(value)); },
			delete: async (key: string) => store.delete(key),
			list: async ({ prefix, startAfter, limit }: { prefix: string; startAfter?: string; limit?: number }) => {
				const keys = [...store.keys()].filter(key => key.startsWith(prefix) && (!startAfter || key > startAfter)).sort().slice(0, limit);
				counts.listed += keys.length;
				return new Map(keys.map(key => [key, store.get(key)]));
			},
			getAlarm: async () => alarm,
			setAlarm: async (at: number) => { counts.alarms++; alarm = at; },
			deleteAlarm: async () => { alarm = null; },
		},
		getWebSockets: (tag: "viewer" | "agent") => sockets[tag] ?? [],
		acceptWebSocket(ws: object, tags: ("viewer" | "agent")[]) {
			for (const tag of tags) {
				sockets[tag] ??= [];
				sockets[tag].push(ws);
			}
		},
		getWebSocketAutoResponseTimestamp: (ws: { lastPing?: Date | null }) => ws.lastPing ?? null,
		// A socket keeps its tag after it has closed and is no longer listed.
		getTags: (ws: object) => {
			if (sockets.agent?.includes(ws)) knownAgents.add(ws);
			return knownAgents.has(ws) ? ["agent"] : ["viewer"];
		},
		setWebSocketAutoResponse: (pair: RequestResponsePair) => { autoResponse = pair; },
		blockConcurrencyWhile<T>(job: () => Promise<T>): Promise<T> {
			const result = queue.then(job);
			queue = result.catch(() => {});
			return result;
		},
	};
	const start = () => new FaceRoom(ctx as unknown as DurableObjectState, env as FaceRoomEnv);
	let room = start();
	return {
		counts,
		get alarm() { return alarm; },
		get autoResponse() { return autoResponse; },
		get room() { return room; },
		/** Cloudflare holds events back until blockConcurrencyWhile is done. */
		async fetch(request: Request) { await queue; return room.fetch(request); },
		/** Put a value in storage directly, as an earlier deployment left it. Not counted. */
		seed(key: string, value: unknown) { store.set(key, structuredClone(value)); },
		/** Forget everything in memory, as eviction or hibernation does. */
		async sleep() { room = start(); await queue; },
		/** Run the alarm if it is due. */
		async ring() {
			if (alarm === null || alarm > Date.now()) return false;
			alarm = null;
			await queue;
			await room.alarm();
			return true;
		},
	};
}

export function fakeCloudflare(seed: Record<string, unknown> = {}) {
	const kv = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.stringify(value)]));
	/** `staleMisses`: this edge's copy of KV has not seen the key yet, as just after a write elsewhere. */
	const control = { kvDown: false, staleReads: new Map<string, string>(), staleMisses: new Set<string>() };
	/** What each request cost: KV operations and calls into rooms, by room name. */
	const meter = { kvReads: 0, kvWrites: 0, roomCalls: new Map<string, number>() };
	const tick = async () => {
		await Bun.sleep(1);
		if (control.kvDown) throw new Error("KV unavailable");
	};
	const registry = {
		async get(key: string, type?: string) {
			await tick();
			meter.kvReads++;
			const value = control.staleMisses.has(key) ? null : control.staleReads.get(key) ?? kv.get(key) ?? null;
			return type === "json" && value !== null ? JSON.parse(value) : value;
		},
		async put(key: string, value: string) { await tick(); meter.kvWrites++; kv.set(key, value); },
		async delete(key: string) { await tick(); kv.delete(key); },
		// Two keys a page, to exercise paging.
		async list({ prefix, cursor }: { prefix: string; cursor?: string }) {
			await tick();
			const names = [...kv.keys()].filter(key => key.startsWith(prefix)).sort();
			const start = Number(cursor ?? 0);
			const done = start + 2 >= names.length;
			return { keys: names.slice(start, start + 2).map(name => ({ name })), list_complete: done, ...(!done && { cursor: String(start + 2) }) };
		},
	};

	const rooms = new Map<string, { room: ReturnType<typeof fakeRoom>; agents: { closed?: number }[]; viewers: { send(message: string): void }[] }>();
	const env = {
		FACE_REGISTRY: registry, FACE_API_KEY: "", OPENCLAW_GATEWAY_URL: "", OPENCLAW_GATEWAY_TOKEN: "",
		OPENCLAW_SESSION_KEY: "", GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret", ADMIN_GITHUB_IDS: "",
		FACE_ROOM: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: (request: Request | string, init?: RequestInit) => {
			meter.roomCalls.set(name, (meter.roomCalls.get(name) ?? 0) + 1);
			return open(name).room.fetch(new Request(request, init));
		} }) },
	};
	function open(name: string) {
		const existing = rooms.get(name);
		if (existing) return existing;
		const agents: { closed?: number; close(code: number): void }[] = [];
		const viewers: ({ send(message: string): void } | FakeSocket)[] = [];
		const entry = { room: fakeRoom(env, { agent: agents, viewer: viewers }), agents, viewers };
		rooms.set(name, entry);
		return entry;
	}

	let sessions = 0;
	return {
		kv, control, env, meter,
		/** A room's storage counters and sockets. */
		room: (name: string) => open(name),
		/**
		 * A claimed face, stored where a claim puts it: the room holds the record, KV a
		 * public copy. Returns the record, so tests can use its key.
		 */
		seedFace(record: { username: string } & Record<string, unknown>) {
			const full = { claimId: `seed-${record.username}`, face: "default", apiKey: `key-${record.username}`, createdAt: "2026-12-19T00:00:00Z", config: {}, ...record };
			open(full.username).room.seed("claim", full);
			kv.set(`face:${full.username}`, JSON.stringify({ username: full.username, face: full.face, config: full.config }));
			return full;
		},
		/**
		 * Open a viewer socket the way a browser does, through the worker, from `ip`.
		 * Returns the room's end of the socket when it was accepted.
		 */
		async connectViewer(name: string, ip?: string): Promise<{ status: number; socket: FakeSocket | null }> {
			const { viewers } = open(name);
			const before = viewers.length;
			const res = await worker.fetch(new Request(`https://oface.io/${name}/ws/viewer`, {
				headers: { Upgrade: "websocket", ...(ip && { "CF-Connecting-IP": ip }) },
			}), env as never);
			return { status: res.status, socket: res.status === 101 ? viewers[before] as FakeSocket : null };
		},
		json: (key: string) => kv.has(key) ? JSON.parse(kv.get(key)!) : null,
		/**
		 * Sign in as a GitHub user; returns the cookie. The account number defaults to one
		 * derived from the login. `null` makes a session from before account numbers were kept.
		 */
		signIn(githubUser: string, githubId: number | null = [...githubUser].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) % 1_000_000): string {
			const token = (++sessions).toString(16).padStart(64, "0");
			kv.set(`session:${token}`, JSON.stringify({ githubUser, ...(githubId !== null && { githubId }), githubAvatar: "", createdAt: "now" }));
			return `oface_session=${token}`;
		},
		/** A viewer already connected to a face; returns every message it receives. */
		watch(name: string): any[] {
			const messages: any[] = [];
			open(name).viewers.push({ send: (message: string) => messages.push(JSON.parse(message)) });
			return messages;
		},
		/** The face's room forgets everything in memory, as when it sleeps. */
		sleep: (name: string) => open(name).room.sleep(),
		connectAgent(name: string) {
			const socket: { closed?: number; close(code: number): void } = { close(code) { socket.closed = code; } };
			open(name).agents.push(socket);
			return socket;
		},
		/** A signed-in call comes from the page's own address unless `origin` says otherwise; "none" sends no Origin. */
		async call(method: string, path: string, { cookie, key, body, host = "oface.io", origin, upgrade }: { cookie?: string; key?: string; body?: unknown; host?: string; origin?: string; upgrade?: boolean } = {}) {
			const from = origin ?? (cookie ? `https://${host}` : undefined);
			const res = await worker.fetch(new Request(`https://${host}${path}`, {
				method,
				headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }), ...(key && { Authorization: `Bearer ${key}` }), ...(from && from !== "none" && { Origin: from }), ...(upgrade && { Upgrade: "websocket" }) },
				...(body !== undefined && { body: JSON.stringify(body) }),
			}), env as never);
			const type = res.headers.get("content-type") ?? "";
			return { status: res.status, headers: res.headers, body: type.includes("json") ? await res.json() as any : await res.text() as any };
		},
	};
}

export const PACK = {
	meta: { name: "Paper Lantern" },
	geometry: { eyes: { style: "oval", baseWidth: 0.1, baseHeight: 0.1, spacing: 0.2 }, mouth: { style: "curve", width: 0.12 } },
	palette: { feature: "#E87C42", states: { idle: "#4FC3F7" } },
};
