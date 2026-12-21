import { beforeEach, describe, expect, test } from "bun:test";
import type { AppearanceTransition, FaceDefinition } from "@agentface/renderer";
import { BUILTIN_FACES } from "../src/builtin-faces.js";

// element.ts declares `class OpenFaceElement extends HTMLElement`, so the base class
// must exist before the module is evaluated. Nothing else in it runs at import time
// (customElements.define lives in index.ts), so the real methods can be probed here.
(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = class {};

const { OpenFaceElement } = await import("../src/element.js");
// biome-ignore lint/suspicious/noExplicitAny: probing real prototype methods against stubs
const P = (OpenFaceElement as any).prototype;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("wsScheduleRetry lifecycle guard", () => {
	// `isConnected` is DOM attachment, not socket state. The guard was inverted, so
	// attached (visible) elements never reconnected and detached ones did.
	function countScheduled(opts: { serverUrl?: string; isConnected: boolean }): number {
		let scheduled = 0;
		const realSetTimeout = globalThis.setTimeout;
		// biome-ignore lint/suspicious/noExplicitAny: deliberate timer stub
		(globalThis as any).setTimeout = () => {
			scheduled++;
			return 1;
		};
		try {
			P.wsScheduleRetry.call({
				// `in` rather than `??` so an explicit undefined means "no server configured"
				serverUrl: "serverUrl" in opts ? opts.serverUrl : "wss://example.test/ws/viewer",
				isConnected: opts.isConnected,
				wsRetryTimer: null,
				wsRetryDelay: 1000,
			});
		} finally {
			globalThis.setTimeout = realSetTimeout;
		}
		return scheduled;
	}

	test("an attached element schedules a reconnect", () => {
		expect(countScheduled({ isConnected: true })).toBe(1);
	});

	test("a detached element does not schedule a reconnect", () => {
		expect(countScheduled({ isConnected: false })).toBe(0);
	});

	test("no configured server means no reconnect even when attached", () => {
		expect(countScheduled({ serverUrl: undefined, isConnected: true })).toBe(0);
	});
});

describe("audio playback lifecycle", () => {
	let spoken: string[];
	let stub: Record<string, unknown>;

	beforeEach(() => {
		spoken = [];
		const synth = {
			speak: (u: { text: string }) => spoken.push(u.text),
			cancel: () => {},
			getVoices: () => [{ name: "v", lang: "en-US", default: true }],
			addEventListener: () => {},
			speaking: false,
			pending: false,
		};
		// biome-ignore lint/suspicious/noExplicitAny: browser speech API stubs
		(globalThis as any).speechSynthesis = synth;
		// biome-ignore lint/suspicious/noExplicitAny: browser speech API stubs
		(globalThis as any).window = { speechSynthesis: synth };
		// biome-ignore lint/suspicious/noExplicitAny: browser event stub
		(globalThis as any).CustomEvent = class { constructor(readonly type: string) {} };
		// biome-ignore lint/suspicious/noExplicitAny: browser speech API stubs
		(globalThis as any).SpeechSynthesisUtterance = class {
			text: string;
			constructor(t: string) {
				this.text = t;
			}
		};

		stub = {
			ttsEnabled: true,
			ttsActivated: true,
			ttsSpeaking: false,
			ttsLastText: "",
			ttsPendingText: "",
			audioEnabled: true,
			audioSource: null,
			audioAuthoritative: false,
			audioPlaying: false,
			audioQueue: [],
			audioSeq: 0,
			audioStreamEnded: false,
			audioPhase: "idle",
			audioPendingTimer: null,
			audioPendingTimeoutMs: 10,
			audioDeferredText: null,
			levelTrack: [],
			levelRafId: null,
			audioLineReceived: false,
			audioEndings: 0,
			dispatchEvent(e: { type: string }) {
				if (e.type === "face-audio-ended") (this as { audioEndings: number }).audioEndings++;
			},
			stopLevelLoop: P.stopLevelLoop,
			chunks: [] as string[],
			getAttribute: () => null,
			ttsEnsureActivation() {},
			ttsPickVoice: () => null,
			handleAudioChunk(d: string) {
				(this as unknown as { chunks: string[] }).chunks.push(d);
			},
			// real implementations under test
			wsDisconnect: P.wsDisconnect,
			resetSpeech: P.resetSpeech,
			finishAudioIfDrained: P.finishAudioIfDrained,
			startTextMouth: P.startTextMouth,
			stopTextMouth: P.stopTextMouth,
			stopAmplitudeLoop: P.stopAmplitudeLoop,
			showText: P.showText,
			handleAudioMessage: P.handleAudioMessage,
			audioEnterPending: P.audioEnterPending,
			audioEnterActive: P.audioEnterActive,
			audioPendingExpired: P.audioPendingExpired,
			audioReleaseAuthority: P.audioReleaseAuthority,
			audioClearPendingTimer: P.audioClearPendingTimer,
			stopTts: P.stopTts,
			ttsSpeak: P.ttsSpeak,
		};
	});

	const call = (fn: string, ...args: unknown[]) => (stub[fn] as (...a: unknown[]) => void).call(stub, ...args);

	test("speaks normally when no audio sequence is announced", () => {
		call("ttsSpeak", "hello");
		expect(spoken).toEqual(["hello"]);
	});

	// The regression: a sequence announcement used to take authority permanently,
	// so a provider that never delivered a chunk left TTS silent forever.
	test("a sequence that never delivers audio falls back to TTS", async () => {
		call("handleAudioMessage", { type: "audio-seq", seq: 1 });
		expect(stub.audioPhase).toBe("pending");

		call("ttsSpeak", "fallback text");
		expect(spoken).toEqual([]); // held, not dropped

		await sleep(30);
		expect(stub.audioPhase).toBe("failed");
		expect(stub.audioAuthoritative).toBe(false);
		expect(spoken).toEqual(["fallback text"]);
	});

	test("later utterances still speak after a dead sequence", async () => {
		call("handleAudioMessage", { type: "audio-seq", seq: 1 });
		await sleep(30);
		call("ttsSpeak", "second");
		call("ttsSpeak", "third");
		expect(spoken).toContain("second");
		expect(spoken).toContain("third");
	});

	test("real audio takes authority and suppresses TTS", async () => {
		call("handleAudioMessage", { type: "audio-seq", seq: 1 });
		call("ttsSpeak", "should not be spoken");
		call("handleAudioMessage", { type: "audio", seq: 1, data: "chunk" });

		expect(stub.audioPhase).toBe("active");
		expect(stub.chunks).toEqual(["chunk"]);

		await sleep(30); // the pending timeout must not fire after audio arrived
		expect(spoken).toEqual([]);
		expect(stub.audioPhase).toBe("active");
	});

	test("audio-done releases authority", () => {
		call("handleAudioMessage", { type: "audio-seq", seq: 1 });
		call("handleAudioMessage", { type: "audio", seq: 1, data: "chunk" });
		call("handleAudioMessage", { type: "audio-done", seq: 1 });

		expect(stub.audioPhase).toBe("idle");
		expect(stub.audioAuthoritative).toBe(false);
		// The chunk may still be decoding: its playback reports the end, not audio-done.
		expect(stub.audioEndings).toBe(0);

		call("ttsSpeak", "after audio");
		expect(spoken).toEqual(["after audio"]);
	});

	// The plugin announces a sequence on every agent turn, even with TTS disabled.
	// Without the flag that meant a dead 1.5s wait before fallback, every turn.
	test("a sender that expects no audio does not hold back TTS at all", () => {
		call("handleAudioMessage", { type: "audio-seq", seq: 1, expectAudio: false });
		expect(stub.audioPhase).toBe("idle");
		expect(stub.audioAuthoritative).toBe(false);

		call("ttsSpeak", "immediate");
		expect(spoken).toEqual(["immediate"]); // no bounded wait
	});

	test("a sequence bump still invalidates stale audio when no audio is expected", () => {
		stub.audioQueue = ["stale"];
		call("handleAudioMessage", { type: "audio-seq", seq: 4, expectAudio: false });
		expect(stub.audioQueue).toEqual([]);
		expect(stub.audioSeq).toBe(4);
	});

	test("a new line cannot replay the previous line's pending browser speech", async () => {
		call("handleAudioMessage", { type: "audio-seq", seq: 1, expectAudio: true });
		call("ttsSpeak", "old");
		call("handleAudioMessage", { type: "audio-seq", seq: 2, expectAudio: true });
		await sleep(30);
		expect(spoken).toEqual([]);
	});

	test("loading browser voices cannot bring a superseded line back", () => {
		let ready!: () => void;
		Object.assign(window.speechSynthesis, {
			getVoices: () => [],
			addEventListener: (_: string, callback: () => void) => { ready = callback; },
		});
		stub.isConnected = true;
		call("handleAudioMessage", { type: "audio-seq", seq: 1, expectAudio: false });
		call("ttsSpeak", "old");
		call("handleAudioMessage", { type: "audio-seq", seq: 2, expectAudio: false });
		Object.assign(window.speechSynthesis, { getVoices: () => [{}] });
		call("ttsSpeak", "replacement");
		ready();
		expect(spoken).toEqual(["replacement"]);
	});

	test("a scheduled browser utterance is cancelled even before onstart", () => {
		call("handleAudioMessage", { type: "audio-seq", seq: 1, expectAudio: false });
		call("ttsSpeak", "old");
		const voice = stub.ttsUtterance as SpeechSynthesisUtterance;
		expect(stub.ttsSpeaking).toBe(false);
		call("handleAudioMessage", { type: "audio-seq", seq: 2, expectAudio: false });
		expect(voice.onstart).toBeNull();
		expect(stub.ttsUtterance).toBeNull();
		call("ttsSpeak", "replacement");
		expect(spoken).toEqual(["old", "replacement"]);
	});

	for (const expectAudio of [false, true]) {
		test("active WAV stops before replacement " + (expectAudio ? "audio" : "text"), () => {
			call("handleAudioMessage", { type: "audio-seq", seq: 1 });
			call("handleAudioMessage", { type: "audio", seq: 1, data: "one" });
			let stopped = false;
			const source = { onended: () => {}, stop() { stopped = true; } };
			stub.audioSource = source;
			stub.audioQueue = ["queued"];
			call("handleAudioMessage", { type: "audio-seq", seq: 2, expectAudio });
			expect(stopped).toBe(true);
			expect(source.onended).toBeNull();
			expect(stub.audioSource).toBeNull();
			expect(stub.audioQueue).toEqual([]);
			expect(stub.audioEndings).toBe(0);
			call("ttsSpeak", "two");
			if (expectAudio) call("handleAudioMessage", { type: "audio", seq: 2, data: "two" });
			expect(spoken).toEqual(expectAudio ? [] : ["two"]);
			expect(stub.chunks).toEqual(expectAudio ? ["one", "two"] : ["one"]);
		});
	}

	// A legacy sender can announce its first sequence after sending the text.
	test("an utterance cut off by a sequence is resumed when no audio arrives", async () => {
		call("ttsSpeak", "the agent reply");
		stub.ttsSpeaking = true;
		expect(spoken).toEqual(["the agent reply"]);

		call("handleAudioMessage", { type: "audio-seq", seq: 1 });
		await sleep(30);

		expect(spoken).toEqual(["the agent reply", "the agent reply"]);
	});

	test("an utterance cut off by a sequence is not resumed when audio does arrive", async () => {
		call("ttsSpeak", "the agent reply");
		stub.ttsSpeaking = true;
		call("handleAudioMessage", { type: "audio-seq", seq: 1 });
		call("handleAudioMessage", { type: "audio", seq: 1, data: "chunk" });
		await sleep(30);

		expect(spoken).toEqual(["the agent reply"]); // external audio supersedes it
	});

	// audio and audio-done are gated on audioEnabled, so without it no chunk can ever
	// arrive to release authority — a second way the flag used to latch on forever.
	test("a viewer that cannot play audio never waits on a sequence", () => {
		stub.audioEnabled = false;
		call("handleAudioMessage", { type: "audio-seq", seq: 3 });
		expect(stub.audioPhase).toBe("idle");

		call("ttsSpeak", "immediate");
		expect(spoken).toEqual(["immediate"]);
	});

	test("stale chunks from an older sequence are ignored", () => {
		call("handleAudioMessage", { type: "audio-seq", seq: 5 });
		call("handleAudioMessage", { type: "audio", seq: 2, data: "stale" });
		expect(stub.chunks).toEqual([]);
	});

	test("a chunk still decoding after a reconnect cannot join the new stream", async () => {
		let finish!: (value: unknown) => void;
		const decoding = new Promise(resolve => { finish = resolve; });
		Object.assign(stub, {
			ws: { readyState: 3 }, audioSeq: 4,
			audioCtx: { decodeAudioData: () => decoding }, ensureAudioCtx() {},
			audioPlaying: true,
		});
		const pending = P.handleAudioChunk.call(stub, "AA==");
		// The next socket may even announce the same sequence number.
		stub.ws = { readyState: 1 };
		finish({});
		await pending;
		expect(stub.audioQueue).toEqual([]);
	});

	test("losing the socket interrupts queued speech and releases fallback without audio-done", () => {
		let stopped = false;
		const source = { onended: () => {}, stop() { stopped = true; } };
		call("handleAudioMessage", { type: "audio-seq", seq: 42 });
		call("handleAudioMessage", { type: "audio", seq: 42, data: "wav" });
		stub.audioQueue = ["next"];
		stub.audioSource = source;
		call("wsDisconnect");
		expect(stopped).toBe(true);
		expect(source.onended).toBeNull();
		expect(stub.audioSource).toBeNull();
		expect(stub.audioQueue).toEqual([]);
		expect(stub.audioPhase).toBe("idle");
		call("ttsSpeak", "new connection");
		expect(spoken).toEqual(["new connection"]);
		call("handleAudioMessage", { type: "audio", seq: 1, data: "fresh" });
		expect(stub.chunks).toEqual(["wav", "fresh"]);
	});

	test("a cancelled browser voice can't override the disconnected pose", () => {
		call("ttsSpeak", "interrupted");
		const voice = stub.ttsUtterance as SpeechSynthesisUtterance;
		expect(typeof voice.onend).toBe("function");
		call("wsDisconnect");
		expect(voice.onend).toBeNull();
		expect(voice.onboundary).toBeNull();
		expect(stub.ttsUtterance).toBeNull();
	});

	// A face that keeps its voice private sends viewers how loud it is, not the recording.
	describe("loudness track", () => {
		let now: number;
		let amplitudes: number[];
		let ended: number;
		beforeEach(() => {
			now = 1000;
			amplitudes = [];
			ended = 0;
			Object.assign(stub, {
				audioEnabled: false,
				levelTrack: [],
				levelFrameMs: 50,
				levelStartedAt: 0,
				levelRafId: null,
				levelNow: () => now,
				startLevelLoop() {},
				stopLevelLoop: P.stopLevelLoop,
				queueLevels: P.queueLevels,
				tickLevels: P.tickLevels,
				renderer: { setState: (s: { amplitude?: number }) => { if (s.amplitude !== undefined) amplitudes.push(s.amplitude); } },
				dispatchEvent: (e: { type: string }) => { if (e.type === "face-audio-ended") ended++; },
			});
		});
		const tick = (at: number) => { now = at; return call("tickLevels", at); };

		test("a silent viewer moves the mouth in time with the voice", () => {
			call("handleAudioMessage", { type: "audio-seq", seq: 1 });
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: [0.2, 0.8, 0.4] });
			expect(stub.audioPhase).toBe("active");
			tick(1000); tick(1060); tick(1120);
			expect(amplitudes).toEqual([0.2, 0.8, 0.4]);
			// The track ran out before audio-done: the mouth closes and waits.
			tick(1160);
			expect(amplitudes.at(-1)).toBe(0);
			expect(stub.audioPhase).toBe("active");
			call("handleAudioMessage", { type: "audio-done", seq: 1 });
			expect(stub.audioPhase).toBe("idle");
			expect(ended).toBe(1);
		});

		test("audio-done during the track waits for the track to finish", () => {
			call("handleAudioMessage", { type: "audio-seq", seq: 1 });
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: [0.5, 0.5] });
			call("handleAudioMessage", { type: "audio-done", seq: 1 });
			expect(stub.audioPhase).toBe("active");
			tick(1060);
			expect(amplitudes).toEqual([0.5]);
			tick(1100);
			expect(amplitudes.at(-1)).toBe(0);
			expect(stub.audioPhase).toBe("idle");
			expect(ended).toBe(1);
		});

		test("clips of one line play back to back", () => {
			call("handleAudioMessage", { type: "audio-seq", seq: 1 });
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: [0.1, 0.2] });
			now = 1030;
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: [0.9] });
			tick(1010); tick(1060); tick(1110);
			expect(amplitudes).toEqual([0.1, 0.2, 0.9]);
		});

		test("a new line replaces the old one, and older tracks are ignored", () => {
			call("handleAudioMessage", { type: "audio-seq", seq: 1 });
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: [0.3, 0.3, 0.3] });
			tick(1000);
			call("handleAudioMessage", { type: "audio-seq", seq: 2 });
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: [0.9] });
			expect(stub.levelTrack).toEqual([]);
			now = 1200;
			call("handleAudioMessage", { type: "audio-level", seq: 2, frameMs: 50, levels: [0.6] });
			tick(1210);
			expect(amplitudes).toEqual([0.3, 0, 0.6]);
		});

		test("a malformed track can't break the face", () => {
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: "loud" });
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 0, levels: [0.5] });
			expect(stub.levelTrack).toEqual([]);
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: [Number.NaN, 7, -1, "x", 0.5] });
			expect(stub.levelTrack).toEqual([0, 1, 0, 0, 0.5]);
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: new Array(20_000).fill(0.5) });
			expect((stub.levelTrack as number[]).length).toBeLessThanOrEqual(12_000);
		});

		test("losing the socket closes the mouth and drops the track", () => {
			call("handleAudioMessage", { type: "audio-seq", seq: 1 });
			call("handleAudioMessage", { type: "audio-level", seq: 1, frameMs: 50, levels: [0.7, 0.7] });
			call("wsDisconnect");
			expect(stub.levelTrack).toEqual([]);
			expect(stub.audioPhase).toBe("idle");
		});
	});
});

// Real element queue and callbacks, with controllable Web Audio decode and playback.
function playback() {
	const played: number[] = [];
	const events: number[] = [];
	const pending = new Map<number, PromiseWithResolvers<{ id: number }>>();
	const el = Object.assign(Object.create(P), {
		audioEnabled: true, volumeValue: 0, audioSource: null, audioSeq: 0, audioQueue: [], maxAudioQueue: 120,
		levelTrack: [], levelRafId: null, levelNow: () => 0,
		startLevelLoop() {}, startAmplitudeLoop() {},
		audioCtx: {
			decodeAudioData(bytes: ArrayBuffer) {
				const id = new DataView(bytes).getUint8(0);
				const job = Promise.withResolvers<{ id: number }>();
				pending.set(id, job);
				return job.promise;
			},
			createBufferSource: () => ({
				buffer: { id: 0 }, connect() {}, stop() {},
				start() { played.push(this.buffer.id); },
			}),
		},
		dispatchEvent(event: Event) {
			if (event.type === "face-audio-ended") events.push(el.audioSeq);
		},
	});
	return {
		el, played, events,
		line: (seq: number) => el.handleAudioMessage({ type: "audio-seq", seq }),
		chunk: (id: number, seq: number) => el.handleAudioMessage({ type: "audio", data: btoa(String.fromCharCode(id)), seq }),
		done: (seq: number) => el.handleAudioMessage({ type: "audio-done", seq }),
		async decode(id: number, fail = false) {
			const job = pending.get(id);
			if (!job) throw new Error(`No pending WAV ${id}`);
			if (fail) job.reject(new Error("unreadable WAV"));
			else job.resolve({ id });
			await Promise.resolve();
		},
		finish: () => el.audioSource.onended(),
	};
}

function blockedPlayback() {
	const p = playback();
	const gestures = new EventTarget();
	const ctx = Object.assign(new EventTarget(), p.el.audioCtx, {
		state: "suspended", requests: 0,
		resume() {
			this.requests++;
			return Promise.reject(new Error("activation required"));
		},
	});
	Object.assign(p.el, {
		volumeValue: 1, audioCtx: ctx, ownerDocument: new EventTarget(),
		addEventListener: gestures.addEventListener.bind(gestures),
	});
	return { ...p, ctx, allow() {
		ctx.state = "running";
		ctx.dispatchEvent(new Event("statechange"));
	} };
}

test("a blocked line shares one activation wait and keeps decode order", async () => {
	const p = blockedPlayback();
	p.ctx.state = "interrupted";
	p.line(1);
	p.chunk(1, 1);
	p.chunk(2, 1);
	p.done(1);
	await p.decode(2);
	await p.decode(1);
	expect(p.ctx.requests).toBe(1);
	expect(p.played).toEqual([]);
	p.allow();
	p.finish();
	p.finish();
	expect(p.played).toEqual([1, 2]);
	expect(p.events).toEqual([1]);
	expect(p.el.cancelAudioUnlock).toBeNull();
});

test("hiding a blocked viewer drops late decodes and releases local lip sync even without done", async () => {
	const p = blockedPlayback();
	p.line(1);
	p.chunk(1, 1);
	p.el.ownerDocument.hidden = true;
	p.el.ownerDocument.dispatchEvent(new Event("visibilitychange"));
	expect(p.el.cancelAudioUnlock).toBeNull();
	expect(p.el.audioAuthoritative).toBe(false);
	expect(p.el.audioQueue).toEqual([]);
	p.allow();
	await p.decode(1);
	p.done(1);
	expect(p.played).toEqual([]);
	expect(p.events).toEqual([]);
});

test("a line the browser never lets sound moves the mouth silently to its end", async () => {
	const p = blockedPlayback();
	const clip = { length: 800, sampleRate: 8000, numberOfChannels: 1, getChannelData: () => new Float32Array(800).fill(0.2) };
	p.ctx.decodeAudioData = async () => clip as never;
	const realSetTimeout = globalThis.setTimeout;
	let expire = () => {};
	globalThis.setTimeout = ((run: () => void) => { expire = run; return 1; }) as never;
	try {
		p.line(1);
		p.chunk(1, 1);
	} finally {
		globalThis.setTimeout = realSetTimeout;
	}
	await Promise.resolve();
	await Promise.resolve();
	expect(p.el.levelTrack).toEqual([]);
	expire();
	expect(p.el.cancelAudioUnlock).toBeNull();
	expect(p.el.levelTrack).toHaveLength(2);
	// The rest of the line stays silent, even if the page is unlocked halfway through.
	p.ctx.state = "running";
	p.chunk(2, 1);
	await Promise.resolve();
	await Promise.resolve();
	expect(p.el.levelTrack).toHaveLength(4);
	p.done(1);
	p.el.tickLevels(1000);
	expect(p.played).toEqual([]);
	expect(p.events).toEqual([1]);
	// The next line gets its own chance to be heard.
	p.line(2);
	expect(p.el.lineMuted).toBe(false);
});

test("a failed decode releases activation without losing the normal drain notification", async () => {
	const p = blockedPlayback();
	p.line(1);
	p.chunk(1, 1);
	p.done(1);
	await p.decode(1, true);
	expect(p.el.cancelAudioUnlock).toBeNull();
	p.allow();
	p.done(1);
	expect(p.events).toEqual([1]);
	expect(p.played).toEqual([]);
});

test("silent WAV levels include the right channel and a partial final frame", () => {
	const p = playback();
	const channels = [new Float32Array(600), new Float32Array(600).fill(0.5, 400)];
	p.el.queueSilentWav({
		length: 600, sampleRate: 8000, numberOfChannels: channels.length,
		getChannelData: (i: number) => channels[i],
	});
	expect(p.el.levelTrack).toEqual([0, 1]);
	expect(p.played).toEqual([]);
});

test("parallel WAV decodes play in arrival order and finish once after the last source", async () => {
	const p = playback();
	p.line(1);
	p.chunk(1, 1);
	p.chunk(2, 1);
	p.done(1);
	await p.decode(2);
	expect(p.played).toEqual([]);
	expect(p.events).toEqual([]);
	expect(p.el.audioPhase).toBe("active");
	await p.decode(1);
	expect(p.played).toEqual([1]);
	p.finish();
	expect(p.played).toEqual([1, 2]);
	expect(p.events).toEqual([]);
	p.finish();
	p.done(1);
	expect(p.events).toEqual([1]);
	expect(p.el.audioPhase).toBe("idle");
});

test("a gap between chunks is not the end; a late done finishes the muted line once", async () => {
	const p = playback();
	p.line(1);
	for (const id of [1, 2]) {
		p.chunk(id, 1);
		await p.decode(id);
		p.finish();
		expect(p.events).toEqual([]);
	}
	p.done(1);
	p.done(1);
	expect(p.played).toEqual([1, 2]);
	expect(p.events).toEqual([1]);
});

test("failed decodes skip their slots, including a failed tail or a wholly unreadable line", async () => {
	const p = playback();
	p.line(1);
	for (const id of [1, 2, 3]) p.chunk(id, 1);
	p.done(1);
	await p.decode(2);
	await p.decode(1, true);
	expect(p.played).toEqual([2]);
	p.finish();
	expect(p.events).toEqual([]);
	await p.decode(3, true);
	expect(p.events).toEqual([1]);
	p.line(2);
	p.chunk(4, 2);
	p.done(2);
	await p.decode(4, true);
	p.done(2);
	expect(p.events).toEqual([1, 2]);
	expect(p.el.audioPhase).toBe("idle");
});

test("interrupting all pending decodes leaves the next line free to play and drain", async () => {
	const p = playback();
	p.line(1);
	p.chunk(1, 1);
	p.chunk(2, 1);
	p.done(1);
	p.line(2);
	p.chunk(3, 2);
	await p.decode(3);
	expect(p.played).toEqual([3]);
	p.chunk(4, 2);
	p.done(2);
	p.finish();
	await p.decode(2, true);
	await p.decode(1);
	p.done(1);
	expect(p.events).toEqual([]);
	await p.decode(4);
	p.finish();
	expect(p.played).toEqual([3, 4]);
	expect(p.events).toEqual([2]);
});

test("a late ended callback cannot complete the replacement source", async () => {
	const p = playback();
	p.line(1);
	p.chunk(1, 1);
	await p.decode(1);
	const staleEnd = p.el.audioSource.onended;
	p.line(2);
	p.chunk(2, 2);
	await p.decode(2);
	p.done(2);
	staleEnd();
	expect(p.events).toEqual([]);
	p.finish();
	expect(p.events).toEqual([2]);
});

test("a line with both mouth frames and muted WAVs waits for both to drain", async () => {
	const p = playback();
	p.line(1);
	p.chunk(1, 1);
	p.el.handleAudioMessage({ type: "audio-level", seq: 1, levels: [0.5, 0.3], frameMs: 50 });
	p.done(1);
	p.el.tickLevels(100);
	expect(p.events).toEqual([]);
	await p.decode(1);
	p.finish();
	expect(p.events).toEqual([1]);
});

test("an explicit caption clear removes the former line before the overlay fades", () => {
	const classes = new Set<string>();
	const textOverlay = {
		textContent: "",
		classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
	};
	const el = Object.assign(Object.create(P), { textOverlay });
	el.setText("former owner");
	expect(classes.has("visible")).toBe(true);
	el.setText(null);
	expect(classes.has("visible")).toBe(false);
	expect(el.textHideTimer).toBeNull();
	expect(textOverlay.textContent).toBe("");
});

function appearanceScreen() {
	const drawing = (name: string) => ({ ...BUILTIN_FACES.default, meta: { name } });
	const attrs = new Map<string, string>();
	const rendered: string[] = [];
	const transitions: (AppearanceTransition | undefined)[] = [];
	const el = Object.assign(Object.create(P), {
		faceLoadRequestId: 0,
		faceDefCache: new Map([["robot", drawing("Robot")], ["owl", drawing("Owl")]]),
		renderer: { loadFace(def: FaceDefinition, transition?: AppearanceTransition) {
			rendered.push(def.meta.name);
			transitions.push(transition);
		} },
		getAttribute: (k: string) => attrs.get(k) ?? null,
		setAttribute(k: string, v: string) {
			const old = attrs.get(k);
			attrs.set(k, v);
			el.attributeChangedCallback(k, old, v);
		},
		removeAttribute(k: string) {
			const old = attrs.get(k);
			if (attrs.delete(k)) el.attributeChangedCallback(k, old, null);
		},
	});
	el.setAttribute("face", "robot");
	return { el, drawing, rendered, transitions };
}

test("a hold and its return each load the pack and outfit together with their own motion", () => {
	const { el, drawing, rendered, transitions } = appearanceScreen();
	const blend = { style: "blend", ms: 400 };
	const trace = { style: "trace" };
	el.setAttribute("outfit", "snow");
	el.loadFaceDefinition(drawing("Local"), blend);
	const count = rendered.length;
	el.applyAppearance({ pack: "owl", holdSeconds: 5, transition: trace });
	el.applyAppearance({ pack: null, transition: trace });
	expect(rendered.slice(count)).toEqual(["Owl", "Local"]);
	expect(el.getAttribute("outfit")).toBe("snow");
	el.applyAppearance({ pack: drawing("Saved"), outfit: "snow", transition: blend });
	el.applyAppearance({ pack: "default" });
	el.setAttribute("face", "robot");
	expect(transitions.slice(count - 1)).toEqual([blend, trace, trace, blend, { style: "cut" }, undefined]);
});

test("each pending catalog request retains its own transition and only the newest can apply", async () => {
	const { el, drawing, rendered, transitions } = appearanceScreen();
	const { faceRequests } = OpenFaceElement as unknown as { faceRequests: Map<string, Promise<FaceDefinition>> };
	const slow = Promise.withResolvers<FaceDefinition>();
	const fast = Promise.withResolvers<FaceDefinition>();
	faceRequests.set("slow", slow.promise);
	faceRequests.set("fast", fast.promise);
	try {
		el.applyAppearance({ pack: "slow", transition: { style: "trace" } });
		el.applyAppearance({ pack: "fast", transition: { style: "blend" } });
		fast.resolve(drawing("Fast"));
		await fast.promise;
		slow.resolve(drawing("Slow"));
		await slow.promise;
		expect(rendered).toEqual(["Robot", "Fast"]);
		expect(transitions).toEqual([undefined, { style: "blend" }]);
		expect(el.getAttribute("loaded-face")).toBe("fast");
	} finally {
		faceRequests.delete("slow");
		faceRequests.delete("fast");
	}
});

test("a local hold restores a directly loaded drawing over an earlier face attribute", () => {
	const { el, drawing, rendered } = appearanceScreen();
	el.loadFaceDefinition(drawing("My drawing"));
	expect(rendered.at(-1)).toBe("My drawing");
	expect(el.getAttribute("face")).toBe("robot");
	el.applyAppearance({ pack: "owl", holdSeconds: 10 });
	expect(rendered.at(-1)).toBe("Owl");
	el.applyAppearance({ pack: null });
	expect(rendered.at(-1)).toBe("My drawing");
	expect(el.getAttribute("loaded-face")).toBe("custom");
});

test("an ordinary local hold restores the named pack and outfit, not an inline copy", () => {
	const { el, rendered } = appearanceScreen();
	el.setAttribute("outfit", "snow");
	el.applyAppearance({ pack: "owl", holdSeconds: 10 });
	expect(el.getAttribute("outfit")).toBeNull();
	el.applyAppearance({ pack: null });
	expect(rendered.at(-1)).toBe("Robot");
	expect(el.getAttribute("face")).toBe("robot");
	expect(el.getAttribute("loaded-face")).toBe("robot");
	expect(el.getAttribute("outfit")).toBe("snow");
});

test("reconnect after repeated local holds restores the first inline drawing and outfit once", () => {
	const { el, drawing, rendered } = appearanceScreen();
	el.resetSpeech = () => {};
	el.loadFaceDefinition(drawing("First"));
	el.setAttribute("outfit", "snow");
	el.applyAppearance({ pack: "owl", holdSeconds: 10 });
	el.wsDisconnect();
	el.applyAppearance({ pack: "owl", holdSeconds: 4 }); // reconnect during the hold
	el.applyAppearance({ pack: "robot", holdSeconds: 5 });
	expect(rendered.at(-1)).toBe("Robot");
	el.wsDisconnect();
	el.applyAppearance({ pack: null }); // reconnect after missing expiry
	expect(rendered.at(-1)).toBe("First");
	expect(el.getAttribute("outfit")).toBe("snow");
	const count = rendered.length;
	el.applyAppearance({ pack: null });
	expect(rendered).toHaveLength(count);
});

test("a saved appearance at hold expiry wins over the local inline drawing", () => {
	const { el, drawing, rendered } = appearanceScreen();
	el.loadFaceDefinition(drawing("First"));
	el.applyAppearance({ pack: "owl", holdSeconds: 10 });
	el.applyAppearance({ pack: "default" });
	el.applyAppearance({ pack: null });
	expect(rendered.at(-1)).toBe(BUILTIN_FACES.default.meta.name);
	expect(el.getAttribute("face")).toBe("default");
});

test("a new inline drawing during a local hold supersedes the pending return", () => {
	const { el, drawing, rendered } = appearanceScreen();
	el.loadFaceDefinition(drawing("First"));
	el.applyAppearance({ pack: "owl", holdSeconds: 10 });
	el.loadFaceDefinition(drawing("Second"));
	el.applyAppearance({ pack: null });
	expect(rendered.at(-1)).toBe("Second");
	expect(el.getAttribute("loaded-face")).toBe("custom");
	el.applyAppearance({ pack: "robot", holdSeconds: 5 });
	el.applyAppearance({ pack: null });
	expect(rendered.at(-1)).toBe("Second");
});

test("an explicit face selection resets an inline drawing and any pending return", () => {
	const { el, drawing, rendered } = appearanceScreen();
	el.loadFaceDefinition(drawing("My drawing"));
	el.setAttribute("face", "owl");
	el.applyAppearance({ pack: "robot", holdSeconds: 10 });
	el.applyAppearance({ pack: null });
	expect(el.getAttribute("loaded-face")).toBe("owl");
	el.applyAppearance({ pack: "robot", holdSeconds: 10 });
	el.setAttribute("face", "default");
	el.applyAppearance({ pack: null });
	expect(el.getAttribute("loaded-face")).toBe("default");
	expect(rendered.at(-1)).toBe(BUILTIN_FACES.default.meta.name);
});

test("appearance applies the selected face, ignoring unsafe references", () => {
	const attrs = new Map();
	const el = { setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k) };
	P.applyAppearance.call(el, { pack: "owl", outfit: "snow" });
	P.applyAppearance.call(el, { pack: "../other" });
	expect(attrs.get("face")).toBe("owl");
	expect(attrs.get("outfit")).toBe("snow");
	P.applyAppearance.call(el, { pack: "classic" });
	expect(attrs.has("outfit")).toBe(false);
});

describe("body attribute", () => {
	function bodyScreen() {
		const attrs = new Map<string, string>();
		const loaded: Array<{ geometry: { body?: { enabled?: boolean; shape?: string; head?: string }; head?: { shape?: string } }; accessories?: unknown[] }> = [];
		const pack = structuredClone(BUILTIN_FACES.default);
		const el = Object.assign(Object.create(P), {
			faceLoadRequestId: 0,
			faceDefCache: new Map(),
			renderer: { loadFace: (def: (typeof loaded)[number]) => loaded.push(def) },
			getAttribute: (k: string) => attrs.get(k) ?? null,
			setAttribute(k: string, v: string) {
				const old = attrs.get(k);
				attrs.set(k, v);
				el.attributeChangedCallback(k, old, v);
			},
			removeAttribute(k: string) {
				const old = attrs.get(k);
				if (attrs.delete(k)) el.attributeChangedCallback(k, old, null);
			},
		});
		el.applyDefinition(pack);
		return { el, pack, loaded };
	}

	test("a named shape shows that body, and removing it restores the pack untouched", () => {
		const { el, pack, loaded } = bodyScreen();
		const before = JSON.stringify(pack);
		el.setAttribute("body", "rover");
		expect(loaded.at(-1)?.geometry.body).toEqual({ enabled: true, shape: "rover", head: "circle" });
		el.removeAttribute("body");
		expect(loaded.at(-1)).toBe(pack);
		expect(JSON.stringify(pack)).toBe(before);
	});

	test("none hides a pack's body and an unknown value keeps it", () => {
		const { el, pack, loaded } = bodyScreen();
		pack.geometry.body = { shape: "blob" };
		el.setAttribute("body", "none");
		expect(loaded.at(-1)?.geometry.body).toEqual({ shape: "blob", enabled: false });
		el.setAttribute("body", "Blob");
		expect(loaded.at(-1)).toBe(pack);
	});

	test("the round head belongs to the kit and can be switched off", () => {
		const { el, loaded } = bodyScreen();
		el.setAttribute("body", "capsule");
		expect(loaded.at(-1)?.geometry.head?.shape ?? "fullscreen").toBe("fullscreen");
		expect(loaded.at(-1)?.geometry.body?.head).toBe("circle");
		el.setAttribute("round-head", "");
		expect(loaded.at(-1)?.geometry.body?.head).toBe("circle");
		el.setAttribute("round-head", "false");
		expect(loaded.at(-1)?.geometry.body?.head).toBeUndefined();
	});

	test("an outfit dresses the chosen body, not the pack's", () => {
		const { el, loaded } = bodyScreen();
		el.setAttribute("body", "hoodie");
		el.setAttribute("outfit", "snow");
		expect(loaded.at(-1)?.geometry.body).toEqual({ enabled: true, shape: "hoodie", head: "circle" });
		expect(loaded.at(-1)?.accessories?.length).toBeGreaterThan(0);
	});
});
