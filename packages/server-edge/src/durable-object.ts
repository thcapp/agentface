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
import { clearEphemeral, holdsWithoutTimeout, mergeState, publicState } from "@agentface/server/state";
import { parseHold, remaining } from "@agentface/server/appearance";
import { characters, savedAppearance } from "./appearance.js";
import { loadRecord, changeRecord, checkKey, claimHandler, needsKey, providedKey, type RecordChange } from "./face-record.js";
import { RateLimiter } from "@agentface/server/rate-limit";
import { type Sharing, decodeBase64, readSharing, viewerAudio, viewerState } from "@agentface/server/sharing";
import { type AccountRequest, accountHandler } from "./account-limits.js";
import { galleryHandler, type GalleryRequest } from "./gallery-index.js";
import { LiveState } from "./live-state.js";

export interface FaceRoomEnv {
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
		// The exact text <open-face> sends. Cloudflare answers it for a sleeping room.
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
		ctx.blockConcurrencyWhile(() => this.live.load());
	}

	private getViewers(): WebSocket[] {
		return this.ctx.getWebSockets("viewer");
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

		// The key is checked here, against this room's own record. KV's copy can be a
		// minute behind, which would let a replaced or released key keep working.
		const username = request.headers.get("X-Face-Username");
		if (needsKey(url.pathname, request.method)) {
			if (!username || !(await checkKey(this.ctx, this.env, username, providedKey(request)))) {
				return Response.json({ error: "Unauthorized" }, { status: 401, headers: corsHeaders() });
			}
		}

		if (username && !url.pathname.startsWith("/internal/")) await this.learnSharing(username);

		if (request.method === "POST" && AGENT_UPDATES.has(url.pathname) && !this.updates.checkIp("room")) {
			return Response.json({ error: `Too many updates. A face accepts ${UPDATES_PER_SECOND} a second.` }, { status: 429, headers: corsHeaders() });
		}

		// WebSocket upgrade — Hibernation API
		if (request.headers.get("upgrade") === "websocket") {
			const role: WsTag = url.pathname === "/ws/agent" ? "agent" : "viewer";

			if (role === "viewer" && this.getViewers().length >= 50) {
				return new Response("Too many viewers", { status: 503 });
			}
			if (role === "agent" && this.getAgents().length >= 5) {
				return new Response("Too many agents", { status: 503 });
			}

			const pair = new WebSocketPair();
			const [client, server] = Object.values(pair);

			// Hibernation: acceptWebSocket with tag
			this.ctx.acceptWebSocket(server, [role]);
			// Keep the room name for legacy claims still held only in KV.
			if (role === "agent" && username) server.serializeAttachment(username);

			if (role === "viewer") {
				server.send(JSON.stringify(viewerState(this.live.current, this.shared)));
				await this.ctx.blockConcurrencyWhile(async () => {
					const appearance = await this.viewerAppearance(username ?? "").catch(() => null);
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
					const ok = await this.hold(data, username ?? "");
					return Response.json(ok ? { ok } : { error: "Invalid appearance" }, { status: ok ? 200 : 400, headers: corsHeaders() });
				}
				this.live.playback.control(data);
				mergeState(this.live.current, data);
				this.live.ledBy("http");
				this.resetIdleDeadline();
				this.broadcast();
				await this.live.save();
				return Response.json({ ok: true, state: publicState(this.live.current) }, { headers: corsHeaders() });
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
				this.live.playback.control(data, seq);
				mergeState(this.live.current, data);
				this.live.ledBy("http");
				this.resetIdleDeadline();
				// Keep the sequence and its text together, before any await or later line.
				this.broadcastToViewers(JSON.stringify({ type: "audio-seq", seq, expectAudio }));
				this.broadcast();
				const response = Response.json({ ok: true, seq, state: publicState(this.live.current) }, { headers: corsHeaders() });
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
		if (path === "/internal/claim") return claimHandler(this.ctx, this.env, request);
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
		if (result.ok && change.action !== "release") await this.learnSharing(change.username);
		if (result.ok && change.action !== "configure") {
			// The old key stops working now, including for agents that are already connected.
			for (const agent of this.getAgents()) agent.close(4001, "Access key changed");
		}
		if (result.ok && change.action === "release") {
			this.live.reset();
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
			const username = ws.deserializeAttachment?.();
			if (typeof username === "string") await this.learnSharing(username);

			if (data.type === "appearance") {
				if (!await this.hold(data, ws.deserializeAttachment?.() ?? "")) {
					ws.send(JSON.stringify({ type: "error", message: "Invalid appearance" }));
				}
				return;
			}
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

	async viewerAppearance(username: string) {
		return remaining(this.live.hold) ?? savedAppearance(await loadRecord(this.ctx, this.env, username), this.env.FACE_REGISTRY);
	}

	private async hold(data: Record<string, unknown>, username: string) {
		const hold = parseHold(data, characters);
		if (!hold) return false;
		this.live.hold = { ...hold, username };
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
				const saved = await this.viewerAppearance(hold.username);
				if (this.live.hold !== hold) return;
				this.live.hold = null;
				this.broadcastToViewers(JSON.stringify(saved ?? { type: "appearance", pack: "default" }));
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

	/** Nothing is shared until the saved record says so. */
	private get shared(): Sharing {
		return this.sharing ?? { captions: false, voice: false };
	}

	private async learnSharing(username: string): Promise<void> {
		if (this.sharing) return;
		const version = this.sharingVersion;
		try {
			const sharing = readSharing((await loadRecord(this.ctx, this.env, username))?.config);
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
		const emotion = keepMood ? this.live.current.emotion : "neutral";
		Object.assign(this.live.current, { state, emotion, amplitude: 0, text: null, _ts: Date.now() });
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
