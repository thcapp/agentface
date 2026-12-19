// @agentface/plugin — OpenClaw plugin for Agentface
//
// Drives the face from agent lifecycle events. Single authority model:
// - This plugin owns state transitions (thinking, working, speaking, idle)
// - TTS server owns audio delivery (chunks via /api/audio)
// - Viewer owns amplitude (extracted from audio waveform client-side)
//
// Install: see README.md. The built folder bundles @agentface/filter.

import { cleanForDisplay, detectFromText, blendEmotions, summarizeToolCall } from "@agentface/filter";

const DEFAULT_FACE_URL = "http://127.0.0.1:9999";
const DEFAULT_TTS_URL = "http://127.0.0.1:9200";
const PUSH_TIMEOUT_MS = 2500;
const STATE_PUSH_DEBOUNCE_MS = 5;
/** Servers return a quiet face to idle after 30 seconds, so refresh during long work. */
const WORK_REFRESH_MS = 20_000;
const WORK_REFRESH_LIMIT_MS = 30 * 60_000;

type Payload = Record<string, unknown>;

/** One POST. "retry": not handled yet. "refused": handled and rejected. null: no answer in time. */
async function postJson(url: string, headers: Record<string, string>, body: Payload): Promise<Payload | "retry" | "refused" | null> {
	try {
		const res = await fetch(url, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
		});
		if (res.status === 429 || res.status === 503) return "retry";
		return res.ok ? await res.json() as Payload : "refused";
	} catch (error) {
		// After a timeout the request may already have been handled.
		return error instanceof Error && error.name === "TimeoutError" ? null : "retry";
	}
}

async function postWithRetry(url: string, headers: Record<string, string>, body: Payload, stillWanted: () => boolean): Promise<Payload | null> {
	const first = await postJson(url, headers, body);
	if (first === "refused") return null;
	if (first !== "retry") return first;
	await new Promise((resolve) => setTimeout(resolve, 150));
	if (!stillWanted()) return null;
	const second = await postJson(url, headers, body);
	return typeof second === "string" ? null : second;
}

/**
 * Sends one request at a time, in order. Only the newest waiting state is kept,
 * so a slow or retried update can never land on top of a later one.
 */
function createPusher(faceUrl: string, apiKey: string) {
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
	let waiting: Payload | null = null;
	let tail: Promise<unknown> | null = null;

	const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
		const result = tail ? tail.then(job) : job();
		const settled: Promise<unknown> = result.catch(() => {}).then(() => {
			if (tail === settled) tail = null;
		});
		tail = settled;
		return result;
	};

	return {
		state(data: Payload) {
			const alreadyQueued = waiting !== null;
			waiting = data;
			if (alreadyQueued) return;
			void enqueue(async () => {
				const next = waiting;
				waiting = null;
				if (next) await postWithRetry(`${faceUrl}/api/state`, headers, next, () => waiting === null);
			});
		},
		speak(data: Payload, stillWanted: () => boolean): Promise<Payload | null> {
			waiting = null;
			return enqueue(async () => stillWanted() ? postWithRetry(`${faceUrl}/api/speak`, headers, data, stillWanted) : null);
		},
	};
}

/** Only hand the face key to a TTS server on this machine or over an encrypted connection. */
function mayReceiveKey(url: string): boolean {
	try {
		const { protocol, hostname } = new URL(url);
		return protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
	} catch {
		return false;
	}
}

/** Text that is never a reply, whoever started the turn. */
function isMachineText(text: string): boolean {
	return !text
		|| /^(HEARTBEAT_OK|NO_REPLY)\W*$/.test(text)
		|| /^\s*\{\s*"(name|type|tool_use_id)"\s*:/.test(text);
}

/** Short operational output. Only applied when nothing shows that a person is waiting for the reply. */
function isOperationalText(text: string): boolean {
	if (text.length > 80) return false;
	return /^\s*(ok|done|success|completed|finished|saved|updated|synced|sent|deleted|created)\.?\s*$/i.test(text)
		|| /token synced|token refreshed|\bcron\b|heartbeat|health check|\.sync-state|discord\/\.|memory_get|message_list/i.test(text)
		|| /no errors|ran cleanly|executed successfully|exit code/i.test(text);
}

const BACKGROUND_TRIGGERS = new Set(["cron", "heartbeat", "memory"]);

// Always-suppress tools — internal ops that shouldn't show on face
const SUPPRESS_TOOLS = new Set([
	"cron", "scheduled_task",
	"memory_get", "memory_set", "memory_delete", "memory_list",
	"message", "messages", "message_list", "message_read",
	"channel_list", "channel_info", "guild_list", "guild_info",
	"reaction_add", "reaction_remove", "typing_indicator",
	"http_request", "fetch", "sleep", "wait", "delay",
]);
const SUPPRESS_PATTERNS = /sync.*token|cron|heartbeat|health.check|scheduled|\.sync-state|discord\/\./i;

function isInternalTool(name: string, input: unknown): boolean {
	if (SUPPRESS_TOOLS.has(name)) return true;
	const str = typeof input === "string" ? input : JSON.stringify(input || "");
	return SUPPRESS_PATTERNS.test(str);
}

// ── Plugin registration ──

const plugin = {
	id: "openface",
	name: "Agentface",
	description: "Drives Agentface from agent lifecycle events",

	register(api: any) {
		const cfg = api.pluginConfig ?? api.config?.plugins?.entries?.openface?.config ?? {};
		const faceUrl = (cfg.face_url || DEFAULT_FACE_URL).replace(/\/+$/, "");
		const apiKey = cfg.face_api_key || "";
		const ttsUrl = (cfg.tts_url || DEFAULT_TTS_URL).replace(/\/+$/, "");
		const ttsEnabled = cfg.tts_enabled === true;
		// Faces are often public (OBS, hosted addresses): send the pose unless the owner opts in.
		const shareCaptions = cfg.share_captions === true;
		const shareActivity = cfg.share_activity === true;

		const push = createPusher(faceUrl, apiKey);
		let suppressedToolActive = false;
		let lastPushKey = "";
		// Every new turn invalidates timers and replies left over from the previous one.
		let turn = 0;
		let userIsWaiting = false;
		let idleTimer: ReturnType<typeof setTimeout> | null = null;
		let refreshTimer: ReturnType<typeof setInterval> | null = null;

		function stopTimers() {
			if (idleTimer) clearTimeout(idleTimer);
			if (refreshTimer) clearInterval(refreshTimer);
			idleTimer = null;
			refreshTimer = null;
		}

		function beginTurn() {
			turn++;
			stopTimers();
		}

		/** Keep a long thinking or working stretch from timing out on the server. */
		function keepWorking() {
			if (refreshTimer) return;
			const startedAt = Date.now();
			refreshTimer = setInterval(() => {
				if (Date.now() - startedAt > WORK_REFRESH_LIMIT_MS) return stopTimers();
				if (lastPushKey) push.state(JSON.parse(lastPushKey));
			}, WORK_REFRESH_MS);
			refreshTimer.unref?.();
		}

		function goIdle(emotion = "neutral") {
			lastPushKey = "";
			pushState("idle", { emotion }, true);
		}

		let pendingStatePayload: Record<string, unknown> | null = null;
		let pendingStateTimer: ReturnType<typeof setTimeout> | null = null;

		function flushStatePush() {
			if (!pendingStatePayload) return;
			const payload = pendingStatePayload;
			pendingStatePayload = null;
			const key = JSON.stringify(payload);
			if (key === lastPushKey) return;
			lastPushKey = key;
			push.state(payload);
		}

		function pushState(state: string, data: Record<string, unknown> = {}, immediate = false) {
			const payload = { state, ...data };
			if (immediate) {
				const pendingKey = pendingStatePayload ? JSON.stringify(pendingStatePayload) : "";
				const nextKey = JSON.stringify(payload);
				if (pendingKey && pendingKey !== nextKey) lastPushKey = "";
				if (pendingStateTimer) clearTimeout(pendingStateTimer);
				pendingStateTimer = null;
				pendingStatePayload = payload;
				flushStatePush();
				return;
			}
			pendingStatePayload = payload;
			if (pendingStateTimer) return;
			pendingStateTimer = setTimeout(() => {
				pendingStateTimer = null;
				flushStatePush();
			}, STATE_PUSH_DEBOUNCE_MS);
		}

		pushState("idle", { emotion: "neutral" }, true);

		// ── User sends message → listening ──
		api.on("message_received", async (event: any) => {
			beginTurn();
			userIsWaiting = true;
			let userText = "";
			try {
				const content = event?.content || event?.message?.content || event?.text || "";
				userText = typeof content === "string"
					? content
					: Array.isArray(content)
						? content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n")
						: "";
				userText = cleanForDisplay(userText);
			} catch {}
			pushState("listening", shareActivity && userText ? { detail: `User: ${userText.slice(0, 200)}` } : {});
		});

		// ── Agent starts processing → thinking ──
		api.on("before_agent_run", async (_event: any, ctx: any) => {
			beginTurn();
			if (BACKGROUND_TRIGGERS.has(ctx?.trigger)) userIsWaiting = false;
			else if (ctx?.trigger === "user") userIsWaiting = true;
			keepWorking();
			pushState("thinking");
		});

		// ── Tool execution → working (skip internal tools) ──
		api.on("before_tool_call", async (event: any) => {
			const name = event?.name || event?.tool?.name || event?.toolName || "";
			const input = event?.input || event?.arguments || event?.params || "";
			if (isInternalTool(name, input)) {
				suppressedToolActive = true;
				return { block: false };
			}
			suppressedToolActive = false;
			const toolInput = typeof input === "object" && input ? input as Record<string, unknown> : {};
			pushState("working", shareActivity ? { detail: summarizeToolCall({ name, input: toolInput }) } : {});
			return { block: false };
		});

		// ── Tool complete → back to thinking ──
		api.on("after_tool_call", async (event: any) => {
			const name = event?.name || event?.tool?.name || event?.toolName || "";
			if (suppressedToolActive || isInternalTool(name, null)) {
				suppressedToolActive = false;
				return;
			}
			pushState("thinking");
		});

		// ── Agent done — single authority for speaking transition ──
		api.on("agent_end", async (event: any, ctx: any) => {
			stopTimers();
			const thisTurn = turn;
			const current = () => turn === thisTurn;
			const toPerson = userIsWaiting && !BACKGROUND_TRIGGERS.has(ctx?.trigger);
			userIsWaiting = false;
			let rawContent = "";
			try {
				const messages = event?.messages || [];
				for (let i = messages.length - 1; i >= 0; i--) {
					const msg = messages[i];
					if (msg.role !== "assistant") continue;
					let text = "";
					if (typeof msg.content === "string") text = msg.content;
					else if (Array.isArray(msg.content)) {
						text = msg.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
					}
					if (!text || /^\s*\{\s*"name"\s*:/.test(text.trim())) continue;
					rawContent = text;
					break;
				}
			} catch {}

			if (!rawContent) rawContent = event?.response || event?.content || event?.output || "";
			const content = cleanForDisplay(typeof rawContent === "string" ? rawContent : "");

			if (isMachineText(content) || BACKGROUND_TRIGGERS.has(ctx?.trigger) || (!toPerson && isOperationalText(content))) {
				goIdle();
				return;
			}

			const blended = blendEmotions(detectFromText(content));
			const speakable = content
				.replace(/```[\s\S]*?```/g, "")
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 500);
			// Only promise audio when there is something for the TTS server to say.
			const expectAudio = ttsEnabled && /[\p{L}\p{N}]/u.test(speakable);

			if (pendingStateTimer) clearTimeout(pendingStateTimer);
			pendingStateTimer = null;
			pendingStatePayload = null;
			lastPushKey = "";
			const speakRes = await push.speak({
				...(shareCaptions && { text: content.replace(/```[\s\S]*?```/g, "[code]") }),
				expectAudio,
				emotion: blended.emotion,
				intensity: blended.intensity,
				...(blended.emotionSecondary && { emotionSecondary: blended.emotionSecondary, emotionBlend: blended.emotionBlend }),
			}, current);

			// A newer turn owns the face now.
			if (!current()) return;
			if (!speakRes?.ok) {
				goIdle();
				return;
			}

			if (expectAudio) {
				// Audio chunks must carry the sequence this reply was given.
				const tts = await postJson(`${ttsUrl}/tts/speak`, { "Content-Type": "application/json" }, {
					text: speakable,
					seq: speakRes.seq ?? null,
					faceUrl,
					...(apiKey && mayReceiveKey(ttsUrl) && { faceApiKey: apiKey }),
				});
				// A slow server may still be speaking. Only a clear refusal ends the turn here;
				// otherwise the viewer leaves the speaking state when the audio is done.
				if (typeof tts !== "string" || !current()) return;
			}
			idleTimer = setTimeout(() => {
				if (current()) goIdle(blended.emotion);
			}, 5000);
			idleTimer.unref?.();
		});

		// ── Session lifecycle ──
		api.on("session_start", async () => { pushState("idle", { emotion: "happy" }); });
		api.on("session_end", async () => {
			beginTurn();
			userIsWaiting = false;
			if (pendingStateTimer) clearTimeout(pendingStateTimer);
			pendingStateTimer = null;
			pendingStatePayload = null;
			pushState("sleeping", { emotion: "neutral" }, true);
			lastPushKey = "";
		});
		api.on("gateway_start", async () => { pushState("idle"); });
	},
};

export default plugin;
