// @agentface/plugin — OpenClaw plugin for Agentface
//
// Drives the face from agent lifecycle events. Single authority model:
// - This plugin owns state transitions (thinking, working, speaking, idle)
// - TTS server owns audio delivery (chunks via /api/audio)
// - Viewer owns amplitude (extracted from audio waveform client-side)
//
// Install: see README.md. The built folder bundles @agentface/filter.

import { cleanForDisplay, detectFromText, blendEmotions } from "@agentface/filter";

const DEFAULT_FACE_URL = "http://127.0.0.1:9999";
const DEFAULT_TTS_URL = "http://127.0.0.1:9200";
const PUSH_TIMEOUT_MS = 2500;
const STATE_PUSH_DEBOUNCE_MS = 5;
const REPLY_DURATION_MS = 5000;
/** Servers return a quiet face to idle after 30 seconds, so refresh during long work. */
const WORK_REFRESH_MS = 20_000;
const WORK_REFRESH_LIMIT_MS = 30 * 60_000;

type Payload = Record<string, unknown>;

/** A whole mood: naming only the main emotion would leave an earlier blend behind. */
const NEUTRAL_MOOD = { emotion: "neutral", emotionSecondary: "neutral", emotionBlend: 0, intensity: 1 };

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
	let waiting: { data: Payload; accepted?: () => void } | null = null;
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
		/** `accepted` runs once the server has taken this update. A replaced or dropped one never calls it. */
		state(data: Payload, accepted?: () => void) {
			const alreadyQueued = waiting !== null;
			waiting = { data, accepted };
			if (alreadyQueued) return;
			void enqueue(async () => {
				const next = waiting;
				waiting = null;
				if (next && await postWithRetry(`${faceUrl}/api/state`, headers, next.data, () => waiting === null)) next.accepted?.();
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

type RunContext = { runId?: string; sessionKey?: string; sessionId?: string; trigger?: string };
type Run = RunContext & { turn: number; ambiguous?: boolean };

/** Never search past the final message: earlier text may belong to a tool step or another user turn. */
function finalReply(event: any): string {
	if (event?.success === false || event?.error) return "";
	const messages = event?.messages;
	if (!messages?.length) {
		// Older integrations can supply the answer directly instead of a transcript.
		const text = event?.response || event?.content || event?.output;
		return typeof text === "string" ? text : "";
	}
	const last = messages[messages.length - 1];
	if (last?.role !== "assistant" || last.stopReason === "aborted" || last.stopReason === "error") return "";
	if (typeof last.content === "string") return last.content;
	if (!Array.isArray(last.content) || last.content.some((part: any) => part?.type === "toolCall" || part?.type === "tool_use")) return "";
	return last.content.filter((part: any) => part?.type === "text" && typeof part.text === "string")
		.map((part: any) => part.text).join("\n");
}

/** Match starts before touching the current turn's timers or permission to speak. */
function createRunTracker() {
	const runs: Run[] = [];
	let startedTurn = -1;
	return {
		start(turn: number, { runId, sessionKey, sessionId, trigger }: RunContext) {
			startedTurn = turn;
			const previous = runId ? runs.findIndex(run => run.runId === runId) : -1;
			if (previous >= 0) runs.splice(previous, 1);
			// Bound metadata even when a runner omits end hooks. Never retain transcripts.
			if (runs.length >= 64) runs.shift();
			runs.push({ turn, runId, sessionKey, sessionId, trigger });
		},
		finish(turn: number, ctx: RunContext, eventId?: string) {
			if (eventId && ctx.runId && eventId !== ctx.runId) return;
			const runId = eventId || ctx.runId;
			const exact = runId ? runs.find(run => run.runId === runId) : undefined;
			const candidates = exact ? [exact] : runs.filter(run =>
				!(run.runId && runId) &&
				!(run.sessionKey && ctx.sessionKey && run.sessionKey !== ctx.sessionKey) &&
				!(run.sessionId && ctx.sessionId && run.sessionId !== ctx.sessionId));
			const run = candidates[0];
			if (!run) {
				// Some runners emit only agent_end. Don't mistake a duplicate end for one.
				if (startedTurn < 0 || (!runId && !runs.length && startedTurn !== turn)) return { speak: true };
				return;
			}
			// Drain indistinguishable completions silently unless a later ID proves ownership.
			if (candidates.length > 1) {
				for (const match of candidates) match.ambiguous = true;
			}
			runs.splice(runs.indexOf(run), 1);
			if (run.turn !== turn) return;
			return { speak: (!run.ambiguous || !!exact) && !BACKGROUND_TRIGGERS.has(run.trigger ?? "") };
		},
	};
}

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
	try {
		const str = typeof input === "string" ? input : JSON.stringify(input || "");
		return SUPPRESS_PATTERNS.test(str);
	} catch {
		return true;
	}
}

/** Only fixed labels are public. Even a custom tool's name can contain private text. */
function toolActivity(name: unknown): string {
	switch (typeof name === "string" ? name.toLowerCase() : "") {
		case "exec": case "bash": case "shell": return "Running a command";
		case "read": case "read_file": return "Reading a file";
		case "edit": case "write": case "write_file": case "apply_patch": return "Editing a file";
		case "grep": case "glob": case "file_search": return "Searching files";
		case "web_search": case "websearch": return "Searching the web";
		case "browser": case "web_fetch": case "webfetch": return "Browsing the web";
		default: return "Using a tool";
	}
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
		const runs = createRunTracker();
		let userIsWaiting = false;
		let refreshTimer: ReturnType<typeof setInterval> | null = null;

		function stopRefresh() {
			if (refreshTimer) clearInterval(refreshTimer);
			refreshTimer = null;
		}

		// The last reply's mood stays on the face until the server confirms it is cleared. Later
		// updates leave the mood alone, so one the agent sets itself lasts for its turn.
		let staleMood = 0;
		let clearedMood = 0;

		function sendState(payload: Payload) {
			const mood = staleMood;
			if (clearedMood === mood) return push.state(payload);
			push.state({ ...NEUTRAL_MOOD, ...payload }, () => { clearedMood = Math.max(clearedMood, mood); });
		}

		function beginTurn() {
			turn++;
			staleMood++;
			lastPushKey = "";
			stopRefresh();
		}

		/** Keep a long thinking or working stretch from timing out on the server. */
		function keepWorking() {
			if (refreshTimer) return;
			const startedAt = Date.now();
			refreshTimer = setInterval(() => {
				if (Date.now() - startedAt > WORK_REFRESH_LIMIT_MS) return stopRefresh();
				if (lastPushKey) sendState(JSON.parse(lastPushKey));
			}, WORK_REFRESH_MS);
			refreshTimer.unref?.();
		}

		function goIdle() {
			lastPushKey = "";
			pushState("idle", { emotion: "neutral" }, true);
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
			sendState(payload);
		}

		function pushState(state: string, data: Record<string, unknown> = {}, immediate = false) {
			const payload = data.emotion
				? { state, ...NEUTRAL_MOOD, ...data }
				: { state, ...data };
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
		api.on("message_received", async () => {
			beginTurn();
			userIsWaiting = true;
			pushState("listening", shareActivity ? { detail: "Message received" } : {});
		});

		// ── Agent starts processing → thinking ──
		api.on("before_agent_run", async (_event: any, ctx: RunContext = {}) => {
			beginTurn();
			runs.start(turn, ctx);
			if (BACKGROUND_TRIGGERS.has(ctx.trigger ?? "")) userIsWaiting = false;
			else if (ctx.trigger === "user") userIsWaiting = true;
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
			pushState("working", shareActivity ? { detail: toolActivity(name) } : {});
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
		api.on("agent_end", async (event: any, ctx: RunContext = {}) => {
			const run = runs.finish(turn, ctx, event?.runId);
			if (!run) return;
			stopRefresh();
			const thisTurn = turn;
			const current = () => turn === thisTurn;
			const toPerson = userIsWaiting;
			userIsWaiting = false;
			const content = run.speak ? cleanForDisplay(finalReply(event)) : "";

			if (isMachineText(content) || BACKGROUND_TRIGGERS.has(ctx.trigger ?? "") || (!toPerson && isOperationalText(content))) {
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
			staleMood++;
			const speakRes = await push.speak({
				...(shareCaptions && { text: content.replace(/```[\s\S]*?```/g, "[code]") }),
				expectAudio,
				releaseAfterMs: REPLY_DURATION_MS,
				emotion: blended.emotion,
				emotionSecondary: blended.emotionSecondary ?? "neutral",
				emotionBlend: blended.emotionBlend ?? 0,
				// No clear feeling scores 0, which would mute the next feeling someone sets.
				intensity: blended.emotion === "neutral" ? 1 : blended.intensity,
			}, current);

			// A newer turn owns the face now.
			if (!current()) return;
			if (!speakRes?.ok) {
				goIdle();
				return;
			}

			if (expectAudio) {
				// The relay owns the playback deadline, including missing or refused audio.
				await postJson(`${ttsUrl}/tts/speak`, { "Content-Type": "application/json" }, {
					text: speakable,
					seq: speakRes.seq ?? null,
					faceUrl,
					...(apiKey && mayReceiveKey(ttsUrl) && { faceApiKey: apiKey }),
				});
			}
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
