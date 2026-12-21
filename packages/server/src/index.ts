/**
 * Agentface — WebSocket Relay Server (Bun)
 *
 * Pure state relay. No audio, no image generation.
 * Receives state from agents, broadcasts to viewers.
 *
 * Usage: FACE_PORT=9999 bun packages/server/src/index.ts
 */

import { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { parseHold, remaining, type Hold } from "./appearance.js";
import { RateLimiter } from "./rate-limit.js";
import { checkAuth, getClientIp } from "./auth.js";
import { allowedOrigin, isLoopback, parseOrigins, readLimited, readLimitedBytes, startupProblem } from "./access.js";
import {
	DEFAULT_MAX_AUDIO_B64_CHARS, DEFAULT_MAX_AUDIO_BYTES, PlaybackClock,
	base64DurationMs, binaryDurationMs, encodeBase64, nextAudioSeq, readAudioSeq,
} from "./audio.js";
import { DEFAULT_CHAT_TIMEOUT_MS, DEFAULT_MAX_CHAT_CHARS, relayChat } from "./gateway.js";
import { clearEphemeral, createDefaultState, holdsWithoutTimeout, isUseless, mergeState, publicState, readUpdate, rest } from "./state.js";
import type { FaceStateData } from "./state.js";
import { decodeBase64, viewerAudio, viewerHistory, viewerState } from "./sharing.js";

const PORT = parseInt(process.env.FACE_PORT || "9999");
// Only this computer can reach the relay unless FACE_HOST opens it, and opening it needs a key.
const HOST = process.env.FACE_HOST || "127.0.0.1";
const API_KEY = process.env.FACE_API_KEY || "";
const ALLOWED_ORIGINS = parseOrigins(process.env.FACE_ALLOWED_ORIGINS);
// Behind a reverse proxy, the proxy's forwarding header names the caller; otherwise it is forgeable.
const TRUST_PROXY = process.env.FACE_TRUST_PROXY === "1";
const problem = startupProblem(HOST, API_KEY);
if (problem) {
	console.error(problem);
	process.exit(1);
}
// What viewers may see and hear. On this computer, everything; opened up, only the pose.
const shareByDefault = isLoopback(HOST) ? "1" : "0";
const SHARING = {
	captions: (process.env.FACE_SHARE_CAPTIONS || shareByDefault) === "1",
	voice: (process.env.FACE_SHARE_VOICE || shareByDefault) === "1",
};
const IDLE_TIMEOUT_MS = parseInt(process.env.FACE_IDLE_TIMEOUT || "30000");
const GATEWAY_URL = process.env.OPENCLAW_GATEWAY_URL || "";
const GATEWAY_TOKEN = process.env.OPENCLAW_GATEWAY_TOKEN || "";
const GATEWAY_SESSION = process.env.OPENCLAW_SESSION_KEY || "agent:main";
const MAX_VIEWERS = parseInt(process.env.FACE_MAX_VIEWERS || "50");
const MAX_AGENTS = parseInt(process.env.FACE_MAX_AGENTS || "5");
const MAX_MSG_BYTES = 4096;
const MAX_SMALL_BODY_BYTES = 1024;
const RATE_LIMIT_PER_SEC = parseInt(process.env.FACE_RATE_LIMIT || "60");
const MAX_CHAT_CHARS = parseInt(process.env.FACE_CHAT_MAX_CHARS || String(DEFAULT_MAX_CHAT_CHARS));
const CHAT_TIMEOUT_MS = parseInt(process.env.FACE_CHAT_TIMEOUT || String(DEFAULT_CHAT_TIMEOUT_MS));
const MAX_AUDIO_BYTES = parseInt(process.env.FACE_AUDIO_MAX_BYTES || String(DEFAULT_MAX_AUDIO_BYTES));
const MAX_AUDIO_B64_CHARS = parseInt(process.env.FACE_AUDIO_MAX_B64_CHARS || String(DEFAULT_MAX_AUDIO_B64_CHARS));

// --- State ---

const viewers = new Set<WebSocket>();
const published = Bun.file(import.meta.dir + "/../public/faces/index.json");
const source = Bun.file(import.meta.dir + "/../../../faces/index.json");
const manifest = await (await published.exists() ? published : source).json().catch(() => null);
const characters = new Set<string>(["default", ...(manifest?.official ?? []).map((p: { id: string }) => p.id),
	...(manifest?.community ?? []).map((p: { id: string }) => p.id)]);
const settingsPath = process.env.FACE_SETTINGS_DB || homedir() + "/.agentface.sqlite";
let settings: Database | undefined;
function openSettings() {
	if (!settings) {
		const db = new Database(settingsPath);
		db.run("CREATE TABLE IF NOT EXISTS appearance (id INTEGER PRIMARY KEY, face TEXT NOT NULL)");
		settings = db;
	}
	return settings;
}

let savedFace = (await Bun.file(settingsPath).exists()
	? openSettings().query<{ face: string }, []>("SELECT face FROM appearance WHERE id=1").get()?.face : undefined);
let hold: Hold | null = null;
let returnTimer: ReturnType<typeof setTimeout> | undefined;
function appearance() {
	// No saved choice means restore the viewer's own look, not a forced Default.
	return remaining(hold) ?? { type: "appearance", pack: savedFace ?? null };
}

function publishAppearance(returning?: Hold) {
	const message = JSON.stringify({ ...appearance(), ...(returning?.transition && { transition: returning.transition }) });
	for (const viewer of viewers) viewer.send(message);
}

function showTemporarily(data: Record<string, unknown>) {
	const next = parseHold(data, characters);
	if (!next) return false;
	clearTimeout(returnTimer);
	hold = next;
	publishAppearance();
	returnTimer = setTimeout(() => {
		if (hold !== next) return;
		hold = null;
		publishAppearance(next);
	}, next.until - Date.now());
	return true;
}
const agents = new Set<WebSocket>();
const currentState: FaceStateData = createDefaultState();
let audioSeq = 0; // rising sequence for audio streams
const playback = new PlaybackClock();

// State history — ring buffer for late-joining viewers
const MAX_HISTORY = 200;
interface HistoryEntry { type: string; ts: number; data: Record<string, unknown>; }
const stateHistory: HistoryEntry[] = [];

function recordHistory(type: string, data: Record<string, unknown>) {
	stateHistory.push({ type, ts: Date.now(), data });
	if (stateHistory.length > MAX_HISTORY) stateHistory.shift();
}

// Monitoring
let errorCount = 0;
const msgTimestamps: number[] = [];

function log(event: string, detail = "") {
	console.log(`[${new Date().toISOString()}] [${event}] ${detail}`);
}

// --- Idle / Sleep ---

let idleTimer: ReturnType<typeof setTimeout> | null = null;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;
let socketLed = false;

function ledBy(source: "http" | "socket") {
	socketLed = source === "socket";
	if (sleepTimer) clearTimeout(sleepTimer);
	sleepTimer = null;
}

function settle(state: "idle" | "sleeping", keepMood = false) {
	if (idleTimer) clearTimeout(idleTimer);
	idleTimer = null;
	playback.restart();
	rest(currentState, state, keepMood);
	broadcastState();
}

function resetIdleTimer() {
	if (idleTimer) clearTimeout(idleTimer);
	idleTimer = null;
	if (holdsWithoutTimeout(currentState.state)) return;
	const releaseAt = playback.releaseAt(audioSeq, currentState.state);
	const delay = releaseAt === null ? IDLE_TIMEOUT_MS + playback.remaining() : Math.max(0, releaseAt - Date.now());
	const timer = setTimeout(() => {
		if (idleTimer !== timer) return;
		if (releaseAt !== null && (playback.releaseAt(audioSeq, currentState.state) !== releaseAt || Date.now() < releaseAt)) {
			return resetIdleTimer();
		}
		settle("idle", releaseAt !== null);
		log("IDLE_TIMEOUT", "Auto-returned to idle");
	}, delay);
	idleTimer = timer;
}

function checkAgentPresence() {
	if (!socketLed || agents.size > 0) return;
	sleepTimer = setTimeout(() => {
		sleepTimer = null;
		if (!socketLed || agents.size > 0 || currentState.state === "sleeping") return;
		settle("sleeping");
		log("AUTO_SLEEP", "No agents connected");
	}, 5000);
}

// --- Broadcast ---

function broadcastState() {
	const msg = JSON.stringify(viewerState(currentState, SHARING));
	for (const ws of viewers) ws.send(msg);
}

function handleStateUpdate(partial: Record<string, unknown>, source: "http" | "socket" = "http", lineSeq?: number) {
	const prevState = currentState.state;
	playback.control(partial, lineSeq);
	mergeState(currentState, partial);
	ledBy(source);
	resetIdleTimer();

	// Record to history
	if (partial.state && partial.state !== prevState) {
		recordHistory("state", { state: partial.state, prev: prevState, emotion: currentState.emotion });
	}
	if (partial.text) {
		recordHistory("text", { text: partial.text, state: currentState.state, emotion: currentState.emotion });
	}
	if (partial.detail) {
		recordHistory("detail", { detail: partial.detail });
	}

	const now = Date.now();
	msgTimestamps.push(now);
	// Keep only last 60 seconds
	while (msgTimestamps.length > 0 && msgTimestamps[0]! < now - 60000) {
		msgTimestamps.shift();
	}

	broadcastState();

	// Clear ephemeral fields after broadcast so they don't re-send on next state change
	clearEphemeral(currentState);
}

// --- Rate Limiting ---

const rateLimiter = new RateLimiter(RATE_LIMIT_PER_SEC);

// --- CORS ---

// Reads stay open to any page; writes answer only the relay's own and listed sites.
const CORS_HEADERS = { "Access-Control-Allow-Origin": "*" };
function writeHeaders(origin: string | null): Record<string, string> {
	return origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
}

// --- Server ---

interface WsData { role: "viewer" | "agent" }

export const server = Bun.serve<WsData>({
	port: PORT,

	hostname: HOST,

	async fetch(req, server) {
		const url = new URL(req.url);
		const origin = allowedOrigin(req, ALLOWED_ORIGINS, !isLoopback(HOST));

		// CORS preflight
		if (req.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: origin ? {
				...writeHeaders(origin),
				"Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
				"Access-Control-Allow-Headers": "Content-Type, Authorization",
			} : {} });
		}
		const writing = req.method !== "GET" && req.method !== "HEAD";
		if (origin === false && (writing || url.pathname === "/ws/agent")) {
			return Response.json({ error: "This page's site may not drive the face. Add it to FACE_ALLOWED_ORIGINS." }, { status: 403 });
		}
		const ip = TRUST_PROXY ? getClientIp(req) : server.requestIP(req)?.address ?? "unknown";
		const headers = writing ? writeHeaders(origin || null) : CORS_HEADERS;

		// WebSocket: viewer
		if (url.pathname === "/ws/viewer") {
			if (viewers.size >= MAX_VIEWERS) return new Response("Too many viewers", { status: 503 });
			if (server.upgrade(req, { data: { role: "viewer" } })) return undefined;
			return new Response("Upgrade failed", { status: 400 });
		}

		// WebSocket: agent
		if (url.pathname === "/ws/agent") {
			if (!checkAuth(API_KEY, req)) return new Response("Unauthorized", { status: 401 });
			if (agents.size >= MAX_AGENTS) return new Response("Too many agents", { status: 503 });
			if (server.upgrade(req, { data: { role: "agent" } })) return undefined;
			return new Response("Upgrade failed", { status: 400 });
		}

		// POST /api/state — push state update
		const configure = url.pathname === "/api/config" && req.method === "PUT";
		if (url.pathname === "/api/config" && req.method === "GET") {
			return Response.json({ face: savedFace ?? "default", config: {} }, { headers: CORS_HEADERS });
		}
		if (configure || (url.pathname === "/api/state" && req.method === "POST")) {
			if (!checkAuth(API_KEY, req)) {
				return Response.json({ error: "Unauthorized" }, { status: 401, headers });
			}
			if (!rateLimiter.checkIp(ip)) {
				errorCount++;
				return Response.json({ error: "Rate limited" }, { status: 429, headers });
			}
			try {
				const text = await readLimited(req, MAX_MSG_BYTES);
				if (text === null) {
					errorCount++;
					return Response.json({ error: "Payload too large" }, { status: 413, headers });
				}
				const data = JSON.parse(text);
				if (configure || data.type === "appearance") {
					if (configure && typeof data.face === "string" && characters.has(data.face) && data.holdSeconds === undefined) {
						try {
							openSettings().run("INSERT OR REPLACE INTO appearance VALUES (1, ?)", [data.face]);
						} catch {
							return Response.json({ error: "Settings unavailable" }, { status: 503, headers });
						}
						savedFace = data.face;
						if (!remaining(hold)) publishAppearance();
						return Response.json({ ok: true, face: savedFace, config: {} }, { headers });
					}
					if (!configure && showTemporarily(data)) return Response.json({ ok: true }, { headers });
					return Response.json({ error: "Invalid appearance" }, { status: 400, headers });
				}
				const update = readUpdate(data);
				const ignored = update.ignored.length ? { ignored: update.ignored } : {};
				if (isUseless(update)) return Response.json({ error: "Nothing the face can use", ...ignored }, { status: 400, headers });
				handleStateUpdate(data);
				return Response.json({ ok: true, ...ignored, state: publicState(currentState) }, { headers });
			} catch {
				errorCount++;
				return Response.json({ error: "Invalid JSON" }, { status: 400, headers });
			}
		}

		// POST /api/audio — relay audio chunk to viewers
		// Accepts BOTH formats:
		//   - Raw binary WAV (Content-Type: audio/wav) — from Kokoro TTS
		//   - JSON {data: base64, seq?} (Content-Type: application/json) — from custom clients
		if (url.pathname === "/api/audio" && req.method === "POST") {
			if (!checkAuth(API_KEY, req)) return Response.json({ error: "Unauthorized" }, { status: 401, headers });
			if (!rateLimiter.checkIp(ip)) {
				errorCount++;
				return Response.json({ error: "Rate limited" }, { status: 429, headers });
			}
			try {
				const contentType = req.headers.get("content-type") || "";
				let b64: string;
				let bytes: Uint8Array;
				let seq = audioSeq;
				let durationMs = 0;

				if (contentType.includes("audio/") || contentType.includes("octet-stream")) {
					// Raw binary — convert to base64 for WebSocket broadcast
					const raw = await readLimitedBytes(req, MAX_AUDIO_BYTES);
					if (!raw) {
						return Response.json({ error: "Audio payload too large" }, { status: 413, headers });
					}
					bytes = raw;
					b64 = encodeBase64(raw);
					durationMs = binaryDurationMs(raw);
					log("AUDIO", `binary ${(raw.byteLength / 1024).toFixed(0)}KB seq=${seq} → ${viewers.size} viewers`);
				} else {
					// JSON with base64 data
					const text = await readLimited(req, MAX_AUDIO_B64_CHARS + MAX_SMALL_BODY_BYTES);
					if (text === null) return Response.json({ error: "Audio payload too large" }, { status: 413, headers });
					const body = JSON.parse(text) as { data?: string; seq?: number };
					if (typeof body?.data !== "string" || !body.data) return Response.json({ error: "data field required" }, { status: 400, headers });
					b64 = body.data;
					if (b64.length > MAX_AUDIO_B64_CHARS) {
						return Response.json({ error: "Audio payload too large" }, { status: 413, headers });
					}
					seq = readAudioSeq(body.seq, seq);
					bytes = SHARING.voice ? new Uint8Array(0) : decodeBase64(b64);
					durationMs = base64DurationMs(b64);
					log("AUDIO", `json ${(b64.length / 1024).toFixed(0)}KB seq=${seq} → ${viewers.size} viewers`);
				}

				// A viewer joining mid-line hasn't seen the sequence that superseded old clips.
				if (seq >= audioSeq) {
					playback.add(durationMs, Date.now(), seq);
					resetIdleTimer();
					const msg = viewerAudio(bytes, b64, seq, SHARING);
					if (msg) for (const ws of viewers) ws.send(msg);
				}
				return Response.json({ ok: true, seq }, { headers });
			} catch {
				return Response.json({ error: "Invalid request" }, { status: 400, headers });
			}
		}

		// POST /api/audio-done — signal end of audio stream
		if (url.pathname === "/api/audio-done" && req.method === "POST") {
			if (!checkAuth(API_KEY, req)) return Response.json({ error: "Unauthorized" }, { status: 401, headers });
			if (!rateLimiter.checkIp(ip)) {
				errorCount++;
				return Response.json({ error: "Rate limited" }, { status: 429, headers });
			}
			const fallback = audioSeq;
			let requested: unknown;
			try {
				const body = JSON.parse(await readLimited(req, MAX_SMALL_BODY_BYTES) ?? "") as { seq?: number };
				requested = body?.seq;
			} catch {
				// Body is optional; default to latest seq
			}
			const seq = readAudioSeq(requested, fallback);
			const msg = JSON.stringify({ type: "audio-done", seq });
			for (const ws of viewers) ws.send(msg);
			if (playback.finish(requested, audioSeq, currentState.state)) {
				if (playback.remaining() === 0) settle("idle", true);
				else resetIdleTimer();
			}
			log("AUDIO_DONE", `seq=${seq} → ${viewers.size} viewers`);
			return Response.json({ ok: true, seq }, { headers });
		}

		// POST /api/speak — atomic: set speaking state + increment audio seq
		if (url.pathname === "/api/speak" && req.method === "POST") {
			if (!checkAuth(API_KEY, req)) return Response.json({ error: "Unauthorized" }, { status: 401, headers });
			if (!rateLimiter.checkIp(ip)) {
				errorCount++;
				return Response.json({ error: "Rate limited" }, { status: 429, headers });
			}
			try {
				const text = await readLimited(req, MAX_MSG_BYTES);
				if (text === null) return Response.json({ error: "Payload too large" }, { status: 413, headers });
				const data = JSON.parse(text) as Record<string, unknown>;
				// A sequence bump always invalidates stale audio, but it does not prove
				// playable audio will follow. Callers with no audio provider say so, and
				// viewers then fall back to speech synthesis immediately instead of waiting.
				const expectAudio = data.expectAudio !== false;
				audioSeq = nextAudioSeq(audioSeq);
				data.state = data.state || "speaking";
				// The last line may have left the mouth open.
				data.amplitude ??= 0;
				// Release the previous line before viewers decide whether to speak this text.
				const seqMsg = JSON.stringify({ type: "audio-seq", seq: audioSeq, expectAudio });
				for (const ws of viewers) ws.send(seqMsg);
				handleStateUpdate(data, "http", audioSeq);
				log("SPEAK", `seq=${audioSeq} chars=${typeof data.text === "string" ? data.text.length : 0}`);
				const { ignored } = readUpdate(data, true);
				return Response.json({ ok: true, seq: audioSeq, ...(ignored.length && { ignored }), state: publicState(currentState) }, { headers });
			} catch {
				return Response.json({ error: "Invalid request" }, { status: 400, headers });
			}
		}

		// POST /api/chat — proxy user message to OpenClaw gateway
		if (url.pathname === "/api/chat" && req.method === "POST") {
			if (!checkAuth(API_KEY, req)) return Response.json({ error: "Unauthorized" }, { status: 401, headers });
			if (!rateLimiter.checkIp(ip)) {
				errorCount++;
				return Response.json({ error: "Rate limited" }, { status: 429, headers });
			}
			const text = await readLimited(req, MAX_CHAT_CHARS * 4 + MAX_SMALL_BODY_BYTES);
			if (text === null) return Response.json({ error: "message too long" }, { status: 413, headers });
			const reply = await relayChat({
				url: GATEWAY_URL, token: GATEWAY_TOKEN, sessionKey: GATEWAY_SESSION,
				timeoutMs: CHAT_TIMEOUT_MS, maxChars: MAX_CHAT_CHARS,
			}, new Request(req.url, { method: "POST", body: text }));
			log("CHAT", `gateway ${reply.status}`);
			return Response.json(reply.body, { status: reply.status, headers });
		}

		// GET /api/state
		if (url.pathname === "/api/state" && req.method === "GET") {
			const snapshot = { ...publicState(currentState), ...(!SHARING.captions && { text: null, detail: null }) };
			return Response.json(snapshot, { headers: CORS_HEADERS });
		}

		// GET /api/history — recent state history for late-joining viewers
		// It carries what the agent said, so it needs the key like a write does.
		if (url.pathname === "/api/history" && req.method === "GET") {
			if (!checkAuth(API_KEY, req)) return Response.json({ error: "Unauthorized" }, { status: 401, headers: CORS_HEADERS });
			return Response.json({ entries: stateHistory, count: stateHistory.length }, { headers: CORS_HEADERS });
		}

		// GET /health
		if (url.pathname === "/health") {
			return Response.json({
				ok: true,
				viewers: viewers.size,
				agents: agents.size,
				uptime: process.uptime(),
				state: currentState.state,
				lastStateChange: new Date(currentState._ts).toISOString(),
				messageRate: msgTimestamps.length,
				errorCount,
			}, { headers: CORS_HEADERS });
		}

		// Static files — serve the face viewer, dashboard, JS, face packs
		const PUBLIC_DIR = import.meta.dir + "/../public";
		const MIME: Record<string, string> = {
			".html": "text/html", ".js": "application/javascript",
			".json": "application/json", ".css": "text/css",
		};

		let filePath = url.pathname === "/" ? "/index.html" : url.pathname;
		// Try exact path, then with .html extension (so /dashboard works)
		let file = Bun.file(PUBLIC_DIR + filePath);
		if (!await file.exists() && !filePath.includes(".")) {
			file = Bun.file(PUBLIC_DIR + filePath + ".html");
			filePath = filePath + ".html";
		}
		if (await file.exists()) {
			const ext = filePath.substring(filePath.lastIndexOf("."));
			return new Response(file, {
				headers: { "Content-Type": MIME[ext] || "application/octet-stream", ...CORS_HEADERS },
			});
		}

		return new Response("Not found", { status: 404 });
	},

	websocket: {
		open(ws) {
			const { role } = ws.data;
			if (role === "viewer") {
				viewers.add(ws as unknown as WebSocket);
				// Send current state + history for late-joining viewers
				ws.send(JSON.stringify(viewerState(currentState, SHARING)));
				ws.send(JSON.stringify(appearance()));
				const history = viewerHistory(stateHistory, SHARING);
				if (history.length > 0) {
					ws.send(JSON.stringify({ type: "history", entries: history }));
				}
				log("VIEWER_CONNECT", `total=${viewers.size} history=${stateHistory.length}`);
			} else if (role === "agent") {
				agents.add(ws as unknown as WebSocket);
				ledBy("socket");
				if (currentState.state === "sleeping" && agents.size === 1) {
					currentState.state = "idle";
					currentState._ts = Date.now();
					broadcastState();
				}
				log("AGENT_CONNECT", `total=${agents.size}`);
			}
		},

		message(ws, message) {
			const { role } = ws.data;

			if (role === "viewer") {
				try {
					const data = JSON.parse(message as string);
					if (data.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
				} catch { /* ignore */ }
				return;
			}

			if (role === "agent") {
				if (typeof message === "string" && message.length > MAX_MSG_BYTES) return;
				if (!rateLimiter.checkWs(ws)) {
					errorCount++;
					ws.send(JSON.stringify({ type: "error", message: "Rate limited" }));
					return;
				}
				try {
					const data = JSON.parse(message as string);
					if (data.type === "ping") {
						ws.send(JSON.stringify({ type: "pong" }));
						return;
					}
					if (data.type === "appearance") {
						if (!showTemporarily(data)) ws.send(JSON.stringify({ type: "error", message: "Invalid appearance" }));
						return;
					}
					const update = readUpdate(data);
					if (update.ignored.length) {
						ws.send(JSON.stringify({ type: "error", message: `Ignored: ${update.ignored.join(", ")}`, ignored: update.ignored }));
					}
					if (!isUseless(update)) handleStateUpdate(data, "socket");
				} catch {
					errorCount++;
				}
			}
		},

		close(ws) {
			const { role } = ws.data;
			if (role === "viewer") {
				viewers.delete(ws as unknown as WebSocket);
				log("VIEWER_DISCONNECT", `total=${viewers.size}`);
			} else if (role === "agent") {
				agents.delete(ws as unknown as WebSocket);
				log("AGENT_DISCONNECT", `total=${agents.size}`);
				checkAgentPresence();
			}
		},
	},
});

const shown = HOST.includes(":") ? `[${HOST}]` : HOST;
log("START", `Agentface server listening on http://${shown}:${server.port}`);
log("START", `API:    http://127.0.0.1:${server.port}/api/state`);
log("START", `Health: http://127.0.0.1:${server.port}/health`);
log("START", `WS:     ws://127.0.0.1:${server.port}/ws/viewer`);
log("START", `Viewers get: the pose${SHARING.captions ? ", captions" : ""}${SHARING.voice ? ", voice" : ", a loudness track for the mouth"} (FACE_SHARE_CAPTIONS, FACE_SHARE_VOICE)`);
if (API_KEY) log("START", "API key auth enabled");
else log("START", "WARNING: No FACE_API_KEY set — API is open");
