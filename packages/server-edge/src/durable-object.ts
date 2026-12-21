/**
 * FaceRoom Durable Object — holds state for a single face instance.
 * Cloudflare bills for the time it is in memory, so it must be free to sleep:
 * no timers, nothing kept only in memory, and pings answered without waking it.
 */

import {
	DEFAULT_MAX_AUDIO_B64_CHARS, DEFAULT_MAX_AUDIO_BYTES,
	base64DurationMs, binaryDurationMs, encodeBase64, nextAudioSeq, readAudioSeq,
} from "@agentface/server/audio";
import { relayChat } from "@agentface/server/gateway";
import { clearEphemeral, holdsWithoutTimeout, isUseless, mergeState, publicState, readUpdate, rest } from "@agentface/server/state";
import { parseHold, remaining } from "@agentface/server/appearance";
import { characters, savedAppearance } from "./appearance.js";
import { loadRecord, changeRecord, checkKey, claimHandler, needsKey, providedKey, publicFace, readClaim, type ClaimRead, type RecordChange } from "./face-record.js";
import { RateLimiter } from "@agentface/server/rate-limit";
import { type Sharing, decodeBase64, readSharing, viewerAudio, viewerState } from "@agentface/server/sharing";
import { type AccountRequest, accountHandler } from "./account-limits.js";
import { galleryHandler, type GalleryRequest } from "./gallery-index.js";
import { LiveState } from "./live-state.js";

export interface FaceRoomEnv {
	HELD_FACE_NAMES?: string;
	FACE_ROOM?: DurableObjectNamespace;
	OPENCLAW_GATEWAY_URL?: string;
	OPENCLAW_GATEWAY_TOKEN?: string;
	OPENCLAW_SESSION_KEY?: string;
	FACE_REGISTRY?: KVNamespace;
	FACE_API_KEY?: string;
}

type WsTag = "viewer" | "agent";

const IDLE_AFTER_MS = 30_000;
/** Updates a face accepts per second, from its HTTP API and agent sockets together. */
export const UPDATES_PER_SECOND = 30;
const AGENT_UPDATES = new Set(["/api/state", "/api/speak", "/api/audio", "/api/audio-done"]);
const SLEEP_AFTER_MS = 5_000;

/** Viewer sockets one face holds. The link is public, so seats are shared fairly. */
export const MAX_VIEWERS = 50;
/** Seats one address may hold: an IPv4 address, or an IPv6 /64. */
export const MAX_VIEWERS_PER_CLIENT = 10;
/** <agent-face> pings every 30 s. A socket with no ping answered for this long has dropped. */
export const SILENT_AFTER_MS = 75_000;

/** Kept on each viewer socket, so it survives the room sleeping. */
interface Seat {
	client: string | null;
	since: number;
}

/**
 * Visitors are counted by address. One IPv6 host can use a whole /64, so it counts
 * as one. Without an address (a private server, a test) every socket stands alone.
 */
export function clientOf(ip: string | null): string | null {
	if (!ip) return null;
	if (!ip.includes(":")) return ip;
	const mapped = ip.match(/:(\d+\.\d+\.\d+\.\d+)$/);
	if (mapped) return mapped[1];
	const [head, tail] = ip.toLowerCase().split("::");
	const front = head ? head.split(":") : [];
	const back = tail ? tail.split(":") : [];
	const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
	return `${groups.slice(0, 4).map(g => (Number.parseInt(g, 16) || 0).toString(16)).join(":")}::/64`;
}

export class FaceRoom implements DurableObject {
	private ctx: DurableObjectState;
	private env: FaceRoomEnv;
	private live: LiveState;
	/** Kept in memory: a room that sleeps has had no updates for a while anyway. */
	private updates = new RateLimiter(UPDATES_PER_SECOND);
	/** What the owner shares with viewers, read from the saved record when first needed. */
	private sharing: Sharing | null = null;
	/** Bumped by each change, so a read that started before it cannot restore the old choice. */
	private sharingVersion = 0;

	constructor(ctx: DurableObjectState, env: FaceRoomEnv) {
		this.ctx = ctx;
		this.env = env;
		this.live = new LiveState(ctx.storage);
		// The exact text <agent-face> sends. Cloudflare answers it for a sleeping room.
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
		ctx.blockConcurrencyWhile(() => this.live.load());
	}

	/** Connected viewers. A socket can still be listed while it is closing. */
	private getViewers(): WebSocket[] {
		return this.ctx.getWebSockets("viewer").filter((ws) => ws.readyState !== WebSocket.CLOSING && ws.readyState !== WebSocket.CLOSED);
	}

	/** Connected agents. A socket can still be listed while it is closing. */
	private getAgents(): WebSocket[] {
		return this.ctx.getWebSockets("agent").filter((ws) => ws.readyState !== WebSocket.CLOSING && ws.readyState !== WebSocket.CLOSED);
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: corsHeaders() });
		}

		// Only the room has the current key.
		const username = request.headers.get("X-Face-Username");
		if (needsKey(url.pathname, request.method)) {
			if (!username || !(await checkKey(this.ctx, this.env, providedKey(request)))) {
				return Response.json({ error: "Unauthorized" }, { status: 401, headers: corsHeaders() });
			}
		}

		if (username && !url.pathname.startsWith("/internal/")) await this.learnSharing();

		if (request.method === "POST" && AGENT_UPDATES.has(url.pathname) && !this.updates.checkIp("room")) {
			return Response.json({ error: `Too many updates. A face accepts ${UPDATES_PER_SECOND} a second.` }, { status: 429, headers: corsHeaders() });
		}

		// WebSocket upgrade — Hibernation API
		if (request.headers.get("upgrade") === "websocket") {
			const role: WsTag = url.pathname === "/ws/agent" ? "agent" : "viewer";

			const visitor = clientOf(request.headers.get("CF-Connecting-IP"));
			if (role === "viewer") {
				const refused = this.makeRoom(visitor);
				if (refused) return new Response(refused, { status: 503 });
			}
			if (role === "agent" && this.getAgents().length >= 5) {
				return new Response("Too many agents", { status: 503 });
			}

			const pair = new WebSocketPair();
			const [client, server] = Object.values(pair);

			// Hibernation: acceptWebSocket with tag
			this.ctx.acceptWebSocket(server, [role]);
			if (role === "viewer") server.serializeAttachment({ client: visitor, since: Date.now() } satisfies Seat);

			if (role === "viewer") {
				server.send(JSON.stringify(viewerState(this.live.current, this.shared)));
				await this.ctx.blockConcurrencyWhile(async () => {
					const appearance = await this.viewerAppearance().catch(() => null);
					if (appearance) server.send(JSON.stringify(appearance));
				});
			} else {
				// The first agent to connect wakes a sleeping face
				this.live.ledBy("socket");
				if (this.live.current.state === "sleeping" && this.getAgents().length === 1) {
					this.live.current.state = "idle";
					this.live.current._ts = Date.now();
					this.broadcast();
				}
				await this.live.save();
			}

			return new Response(null, { status: 101, webSocket: client });
		}

		// /internal/* — stored data this object owns. Deliberately absent from the
		// worker's route allowlist, so only the worker's own calls can get here.
		if (url.pathname.startsWith("/internal/")) {
			return this.ctx.blockConcurrencyWhile(() => this.internal(url.pathname, request));
		}

		// POST /api/state
		if (url.pathname === "/api/state" && request.method === "POST") {
			try {
				const data = await request.json() as Record<string, unknown>;
				if (data.type === "appearance") {
					const ok = await this.hold(data);
					return Response.json(ok ? { ok } : { error: "Invalid appearance" }, { status: ok ? 200 : 400, headers: corsHeaders() });
				}
				const update = readUpdate(data);
				const ignored = update.ignored.length ? { ignored: update.ignored } : {};
				if (isUseless(update)) return Response.json({ error: "Nothing the face can use", ...ignored }, { status: 400, headers: corsHeaders() });
				this.live.playback.control(data);
				mergeState(this.live.current, data);
				this.live.ledBy("http");
				this.resetIdleDeadline();
				this.broadcast();
				await this.live.save();
				return Response.json({ ok: true, ...ignored, state: publicState(this.live.current) }, { headers: corsHeaders() });
			} catch {
				return Response.json({ error: "Invalid JSON" }, { status: 400, headers: corsHeaders() });
			}
		}

		// POST /api/audio
		if (url.pathname === "/api/audio" && request.method === "POST") {
			try {
				const contentType = request.headers.get("content-type") || "";
				let b64: string;
				let bytes: Uint8Array;
				let seq = this.live.audioSeq;
				let durationMs = 0;

				if (contentType.includes("audio/") || contentType.includes("octet-stream")) {
					const raw = new Uint8Array(await request.arrayBuffer());
					if (raw.byteLength > DEFAULT_MAX_AUDIO_BYTES) {
						return Response.json({ error: "Audio payload too large" }, { status: 413, headers: corsHeaders() });
					}
					bytes = raw;
					b64 = encodeBase64(raw);
					durationMs = binaryDurationMs(raw);
				} else {
					const body = await request.json() as { data?: string; seq?: number };
					if (typeof body?.data !== "string" || !body.data) return Response.json({ error: "data field required" }, { status: 400, headers: corsHeaders() });
					b64 = body.data;
					if (b64.length > DEFAULT_MAX_AUDIO_B64_CHARS) {
						return Response.json({ error: "Audio payload too large" }, { status: 413, headers: corsHeaders() });
					}
					seq = readAudioSeq(body.seq, seq);
					bytes = this.shared.voice ? new Uint8Array(0) : decodeBase64(b64);
					durationMs = base64DurationMs(b64);
				}

				// Speech longer than the idle timeout must not be interrupted by it.
				if (seq >= this.live.audioSeq) {
					this.live.playback.add(durationMs, Date.now(), seq);
					this.resetIdleDeadline();
					await this.live.save();
				}
				// A new line can start during the save. Reconnecting viewers have no sequence floor.
				if (seq >= this.live.audioSeq) {
					const msg = viewerAudio(bytes, b64, seq, this.shared);
					if (msg) this.broadcastToViewers(msg);
				}
				return Response.json({ ok: true, seq }, { headers: corsHeaders() });
			} catch {
				return Response.json({ error: "Invalid request" }, { status: 400, headers: corsHeaders() });
			}
		}

		// POST /api/audio-done
		if (url.pathname === "/api/audio-done" && request.method === "POST") {
			const fallback = this.live.audioSeq;
			let requested: unknown;
			try {
				requested = (await request.json() as { seq?: number } | null)?.seq;
			} catch { /* Body is optional; default to the latest sequence. */ }
			const seq = readAudioSeq(requested, fallback);
			this.broadcastToViewers(JSON.stringify({ type: "audio-done", seq }));
			const { playback, audioSeq, current } = this.live;
			if (playback.finish(requested, audioSeq, current.state)) {
				if (playback.remaining() === 0) this.settle("idle", true);
				else this.resetIdleDeadline();
				await this.live.save();
			}
			return Response.json({ ok: true, seq }, { headers: corsHeaders() });
		}

		// POST /api/speak
		if (url.pathname === "/api/speak" && request.method === "POST") {
			try {
				const data = await request.json() as Record<string, unknown>;
				// See the self-hosted server: a sequence bump invalidates stale audio but
				// does not promise any. Callers without an audio provider opt out so
				// viewers fall back to speech synthesis without a dead wait.
				const expectAudio = data.expectAudio !== false;
				const seq = nextAudioSeq(this.live.audioSeq);
				this.live.audioSeq = seq;
				data.state = data.state || "speaking";
				// The last line may have left the mouth open.
				data.amplitude ??= 0;
				this.live.playback.control(data, seq);
				mergeState(this.live.current, data);
				this.live.ledBy("http");
				this.resetIdleDeadline();
				// Keep the sequence and its text together, before any await or later line.
				this.broadcastToViewers(JSON.stringify({ type: "audio-seq", seq, expectAudio }));
				this.broadcast();
				const { ignored } = readUpdate(data, true);
				const response = Response.json({ ok: true, seq, ...(ignored.length && { ignored }), state: publicState(this.live.current) }, { headers: corsHeaders() });
				await this.live.save();
				return response;
			} catch {
				return Response.json({ error: "Invalid request" }, { status: 400, headers: corsHeaders() });
			}
		}

		// POST /api/chat
		if (url.pathname === "/api/chat" && request.method === "POST") {
			const reply = await relayChat({
				url: this.env.OPENCLAW_GATEWAY_URL,
				token: this.env.OPENCLAW_GATEWAY_TOKEN,
				sessionKey: this.env.OPENCLAW_SESSION_KEY,
			}, request);
			return Response.json(reply.body, { status: reply.status, headers: corsHeaders() });
		}

		// GET /api/state
		if (url.pathname === "/api/state" && request.method === "GET") {
			const snapshot = { ...publicState(this.live.current), ...(!this.shared.captions && { text: null, detail: null }) };
			return Response.json(snapshot, { headers: corsHeaders() });
		}

		// GET /health
		if (url.pathname === "/health") {
			return Response.json({
				ok: true,
				viewers: this.getViewers().length,
				agents: this.getAgents().length,
				state: this.live.current.state,
			}, { headers: corsHeaders() });
		}

		return new Response("Not found", { status: 404 });
	}

	private async internal(path: string, request: Request): Promise<Response> {
		if (path === "/internal/claim") {
			const result = await claimHandler(this.ctx, this.env, request);
			if (result.ok) {
				// A new owner: viewers still watching switch to the new face now.
				this.sharing = null;
				this.sharingVersion++;
				const appearance = await this.viewerAppearance().catch(() => null);
				if (appearance) this.broadcastToViewers(JSON.stringify(appearance));
			}
			return result;
		}
		if (path === "/internal/read-claim") return readClaim(this.ctx, await request.json() as ClaimRead);
		if (path === "/internal/availability") {
			return Response.json({ available: (await loadRecord(this.ctx)) === null });
		}
		if (path === "/internal/face") {
			// Everything viewers learn about the face comes from here, never from KV.
			const record = await loadRecord(this.ctx);
			if (!record) return Response.json({ error: "Not found" }, { status: 404 });
			return Response.json(publicFace(record));
		}
		if (path === "/internal/account") return accountHandler(this.ctx, this.env, await request.json() as AccountRequest);
		if (path === "/internal/gallery") return galleryHandler(this.ctx, this.env, await request.json() as GalleryRequest);
		if (path !== "/internal/record") return new Response("Not found", { status: 404 });

		const change = await request.json() as RecordChange;
		const result = await changeRecord(this.ctx, this.env, change, appearance => {
			if (!remaining(this.live.hold)) this.broadcastToViewers(JSON.stringify(appearance));
		});
		// Viewers that are already watching follow a new choice at once.
		this.sharing = null;
		this.sharingVersion++;
		if (result.ok && change.action !== "release") await this.learnSharing();
		if (result.ok && change.action !== "configure") {
			// The old key stops working now, including for agents that are already connected.
			for (const agent of this.getAgents()) agent.close(4001, "Access key changed");
		}
		if (result.ok && change.action === "release") {
			this.live.reset();
			// A screen can still be playing a WAV or waiting for a TTS gesture even at idle.
			// Retire the old line before changing faces, including for viewers that reconnect.
			this.live.audioSeq = nextAudioSeq(this.live.audioSeq);
			this.broadcastToViewers(JSON.stringify({ type: "audio-seq", seq: this.live.audioSeq, expectAudio: false }));
			this.broadcastToViewers(JSON.stringify({ type: "appearance", pack: "default" }));
			this.broadcast();
			await this.live.save();
		}
		return result;
	}

	// ── Hibernation WebSocket handlers ──

	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
		const tags = this.ctx.getTags(ws);
		const role = tags.includes("agent") ? "agent" : "viewer";
		const msg = typeof message === "string" ? message : new TextDecoder().decode(message);

		try {
			const data = JSON.parse(msg);
			if (data.type === "ping") {
				ws.send(JSON.stringify({ type: "pong" }));
				return;
			}
			if (role === "viewer") return; // viewers can only ping
			if (!this.updates.checkIp("room")) return;
			await this.learnSharing();

			if (data.type === "appearance") {
				if (!await this.hold(data)) {
					ws.send(JSON.stringify({ type: "error", message: "Invalid appearance" }));
				}
				return;
			}
			const update = readUpdate(data);
			if (update.ignored.length) {
				ws.send(JSON.stringify({ type: "error", message: `Ignored: ${update.ignored.join(", ")}`, ignored: update.ignored }));
			}
			if (isUseless(update)) return;
			// Agent message — merge state
			this.live.playback.control(data);
			mergeState(this.live.current, data);
			this.live.ledBy("socket");
			this.resetIdleDeadline();
			this.broadcast();
			await this.live.save();
		} catch { /* ignore malformed */ }
	}

	async webSocketClose(ws: WebSocket, code: number): Promise<void> {
		// 1005 and 1006 mean "no code given" and may not be sent back.
		try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ }
		await this.agentLeft(ws);
	}

	async webSocketError(ws: WebSocket): Promise<void> {
		await this.agentLeft(ws);
	}

	async viewerAppearance() {
		const active = remaining(this.live.hold);
		if (active) return active;
		// A reconnect may have missed the return alarm. Never leave that screen
		// wearing an expired hold just because the saved Gallery pack is gone.
		const saved = await savedAppearance(await loadRecord(this.ctx), this.env.FACE_REGISTRY);
		return saved ?? { type: "appearance" as const, pack: "default" };
	}

	private async hold(data: Record<string, unknown>) {
		const hold = parseHold(data, characters);
		if (!hold) return false;
		this.live.hold = hold;
		this.broadcastToViewers(JSON.stringify(remaining(hold)));
		await this.live.save();
		return true;
	}

	/** One alarm serves all deadlines, so it can ring before either is due. */
	async alarm(): Promise<void> {
		this.live.alarmFired();
		const now = Date.now();
		const hold = this.live.hold;
		if (hold && hold.until <= now) {
			await this.ctx.blockConcurrencyWhile(async () => {
				const saved = await this.viewerAppearance();
				if (this.live.hold !== hold) return;
				this.live.hold = null;
				this.broadcastToViewers(JSON.stringify(hold.transition ? { ...saved, transition: hold.transition } : saved));
			});
		}
		if (this.live.sleepAt !== null && this.live.sleepAt <= now) {
			this.live.sleepAt = null;
			if (this.getAgents().length === 0) this.settle("sleeping");
		}
		if (this.live.idleAt !== null && this.live.idleAt <= now) {
			const { playback, audioSeq, current } = this.live;
			const releaseAt = playback.releaseAt(audioSeq, current.state);
			if (playback.release && (releaseAt === null || releaseAt > now)) this.resetIdleDeadline();
			else this.settle("idle", releaseAt !== null);
		}
		await this.live.save();
	}

	// ── Internal helpers ──

	/**
	 * Find a seat for a new viewer, closing another socket if that is fair.
	 * A socket that has stopped answering pings goes first: it is usually the same
	 * OBS source before it reconnected. In a full room the newcomer can then take a
	 * seat from whoever holds the most, down to an even share. Returns why not.
	 */
	private makeRoom(client: string | null): string | null {
		const now = Date.now();
		const seats = this.getViewers().map((ws) => {
			const seat = ws.deserializeAttachment?.() as Seat | null | undefined;
			const since = typeof seat?.since === "number" ? seat.since : now;
			const heard = this.ctx.getWebSocketAutoResponseTimestamp?.(ws)?.getTime() ?? since;
			return { ws, client: seat?.client ?? null, since, silent: heard < now - SILENT_AFTER_MS };
		});
		const held = new Map<string, number>();
		for (const seat of seats) if (seat.client) held.set(seat.client, (held.get(seat.client) ?? 0) + 1);
		const mine = client ? held.get(client) ?? 0 : 0;
		const atCap = mine >= MAX_VIEWERS_PER_CLIENT;
		if (!atCap && seats.length < MAX_VIEWERS) return null;

		const oldest = (list: typeof seats) => list.reduce<(typeof seats)[number] | null>((a, b) => (!a || b.since < a.since ? b : a), null);
		const silent = oldest(seats.filter((seat) => seat.silent && (!atCap || seat.client === client)));
		if (silent) {
			silent.ws.close(1001, "No reply");
			return null;
		}
		if (atCap) return "Too many viewers from one address";

		let biggest: string | null = null;
		let most = mine + 1;
		for (const [other, count] of held) {
			if (count <= most) continue;
			most = count;
			biggest = other;
		}
		const giving = biggest ? oldest(seats.filter((seat) => seat.client === biggest)) : null;
		if (!giving) return "Too many viewers";
		giving.ws.close(4008, "Seat given to another viewer");
		return null;
	}

	/** Nothing is shared until the saved record says so. */
	private get shared(): Sharing {
		return this.sharing ?? { captions: false, voice: false };
	}

	private async learnSharing(): Promise<void> {
		if (this.sharing) return;
		const version = this.sharingVersion;
		try {
			const sharing = readSharing((await loadRecord(this.ctx))?.config);
			if (version === this.sharingVersion) this.sharing = sharing;
		} catch { /* Unreadable for now: share nothing and ask again next time. */ }
	}

	private broadcast(): void {
		const msg = JSON.stringify(viewerState(this.live.current, this.shared));
		this.broadcastToViewers(msg);
		clearEphemeral(this.live.current);
	}

	private broadcastToViewers(msg: string): void {
		for (const ws of this.getViewers()) {
			try { ws.send(msg); } catch { /* hibernated or closed */ }
		}
	}

	private resetIdleDeadline(): void {
		const { current, audioSeq, playback } = this.live;
		this.live.idleAt = holdsWithoutTimeout(current.state) ? null
			: playback.releaseAt(audioSeq, current.state) ?? Date.now() + IDLE_AFTER_MS + playback.remaining();
	}

	/** Come to rest, with nothing left to time out. */
	private settle(state: "idle" | "sleeping", keepMood = false): void {
		this.live.idleAt = null;
		this.live.playback.restart();
		rest(this.live.current, state, keepMood);
		this.broadcast();
	}

	private async agentLeft(ws: WebSocket): Promise<void> {
		if (!this.live.socketLed || !this.ctx.getTags(ws).includes("agent") || this.getAgents().some((agent) => agent !== ws)) return;
		this.live.sleepAt = Date.now() + SLEEP_AFTER_MS;
		await this.live.save();
	}
}

function corsHeaders() {
	return {
		"Access-Control-Allow-Origin": "*",
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type, Authorization",
	};
}
