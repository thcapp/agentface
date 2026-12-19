import { beforeEach, describe, expect, test } from "bun:test";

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
			levelLineHeard: false,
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
