// Lines without audio: the viewer moves the mouth itself, and gives way to anything real.
import { beforeEach, describe, expect, test } from "bun:test";
import { textLevels } from "../src/text-mouth.js";

(globalThis as unknown as { HTMLElement: unknown }).HTMLElement ??= class {};
const { OpenFaceElement } = await import("../src/element.js");
// biome-ignore lint/suspicious/noExplicitAny: probing real prototype methods against stubs
const P = (OpenFaceElement as any).prototype;

describe("the rhythm of a line", () => {
	test("opens on vowels, closes on m, b and p, and rests between sentences", () => {
		const levels = textLevels("Mama. Papa.", 3000);
		expect(Math.max(...levels)).toBeGreaterThan(0.6);
		expect(levels[0]).toBe(0);
		expect(levels.join()).toContain("0,0,0");
		expect(levels.at(-1)).toBe(0);
		expect(levels.every(level => level >= 0 && level <= 1)).toBe(true);
	});

	test("a longer line moves for longer, up to a limit", () => {
		const short = textLevels("Yes.", 3000).length;
		expect(textLevels("Yes, I have moved the meeting to Thursday.", 3000).length).toBeGreaterThan(short * 3);
		expect(textLevels("word ".repeat(10_000), 3000).length).toBeLessThanOrEqual(600);
	});

	test("works for other scripts and stays shut when there is nothing to say", () => {
		expect(Math.max(...textLevels("こんにちは", 3000))).toBeGreaterThan(0.4);
		expect(Math.max(...textLevels("Élan", 3000))).toBeGreaterThan(0.4);
		expect(textLevels("👍", 3000)).toEqual([]);
	});

	test("private words give a rhythm set only by the caption time", () => {
		expect(textLevels(null, 2000)).toHaveLength(40);
		expect(Math.max(...textLevels(null, 2000))).toBeGreaterThan(0.4);
	});
});

describe("a viewer showing a line without audio", () => {
	let now: number;
	let amplitude: number;
	// biome-ignore lint/suspicious/noExplicitAny: a viewer built from the real methods
	let el: any;
	let ended: number;
	beforeEach(() => {
		now = 0;
		amplitude = 0;
		ended = 0;
		el = Object.assign(Object.create(P), {
			audioEnabled: true, volumeValue: 1, audioSource: null, audioSeq: 0, audioQueue: [], maxAudioQueue: 120,
			levelTrack: [], levelRafId: null, levelNow: () => now, startLevelLoop() {},
			ttsEnabled: false, handleAudioChunk() {},
			renderer: {
				getState: () => ({ amplitude }),
				setState: (update: { amplitude?: number }) => { amplitude = update.amplitude ?? amplitude; },
			},
			dispatchEvent: () => { ended++; },
		});
	});
	const send = (data: Record<string, unknown>) => {
		if (data.type === "state") el.renderer.setState(data);
		el.handleAudioMessage(data);
	};
	const say = (text: string | null, extra = {}, seq = 1) => {
		send({ type: "audio-seq", seq, expectAudio: false });
		send({ type: "state", state: "speaking", amplitude: 0, text, textDuration: 3000, ...extra });
	};
	const peak = (from: number, to: number) => {
		let most = 0;
		for (now = from; now < to; now += 25) {
			if (el.levelTrack.length) el.tickLevels(now);
			most = Math.max(most, amplitude);
		}
		return most;
	};

	test("the mouth moves, then closes when the words run out", () => {
		say("Hello there, how are you?");
		expect(peak(0, 1000)).toBeGreaterThan(0.4);
		peak(1000, 6000);
		expect(amplitude).toBe(0);
		expect(ended).toBe(0);
	});

	test("it moves when the words are private too", () => {
		say(null);
		expect(peak(0, 1000)).toBeGreaterThan(0.4);
	});

	test("a gaze update during the line does not restart or stop it", () => {
		say("Hello there, how are you today?");
		const track = el.levelTrack;
		now = 500;
		send({ type: "state", state: "speaking", amplitude: 0, text: null, lookAt: { x: 0.4, y: 0 } });
		expect(el.levelTrack).toBe(track);
		expect(el.levelStartedAt).toBe(0);
	});

	test("leaving speech, a new line or a lost socket ends it", () => {
		for (const interrupt of [
			() => send({ type: "state", state: "listening", amplitude: 0, text: null }),
			() => send({ type: "audio-seq", seq: 2, expectAudio: true }),
			() => el.resetSpeech(0),
		]) {
			el.audioSeq = 0;
			say("Hello there, how are you?");
			expect(peak(0, 300)).toBeGreaterThan(0);
			interrupt();
			amplitude = 0;
			expect(el.levelTrack).toEqual([]);
			expect(peak(300, 900)).toBe(0);
			el.audioReleaseAuthority();
		}
	});

	test("real loudness replaces it instead of queueing behind it", () => {
		say("Hello there, how are you?");
		now = 200;
		send({ type: "audio-level", seq: 1, frameMs: 50, levels: [0.11, 0.22] });
		expect(el.levelTrack).toEqual([0.11, 0.22]);
		expect(el.levelStartedAt).toBe(200);
	});

	test("a late recording replaces it", () => {
		say("Hello there, how are you?");
		send({ type: "audio", seq: 1, data: "AA==" });
		expect(el.levelTrack).toEqual([]);
		expect(el.audioPhase).toBe("active");
	});

	test("a sender or page moving the mouth itself is left alone", () => {
		say("Hello there", { amplitude: 0.7 });
		expect(el.levelTrack).toEqual([]);
		say("Hello again", {}, 2);
		send({ type: "state", state: "speaking", amplitude: 0.3, text: null });
		expect(el.levelTrack).toEqual([]);
		expect(amplitude).toBe(0.3);
		say("Once more", {}, 3);
		el.amplitude = 0.5;
		expect(el.levelTrack).toEqual([]);
		el.detachLevels = () => {};
		say("From the page's own audio", {}, 4);
		expect(el.levelTrack).toEqual([]);
	});

	describe("when the page takes over", () => {
		const post = (data: Record<string, unknown>) => el.applyPageState({ type: "face-state", ...data });
		beforeEach(() => {
			el.setAttribute = () => {};
			el.updateAriaLabel = () => {};
			// Like the real renderer, skip an opening that is not a number.
			el.renderer.setState = (update: { amplitude?: unknown }) => {
				if (typeof update.amplitude === "number") amplitude = update.amplitude;
			};
			say("Someone would like to take over from this text.");
			expect(peak(0, 300)).toBeGreaterThan(0);
			expect(el.levelTrack.length).toBeGreaterThan(0);
		});

		for (const [name, leave] of [
			["the state property", () => { el.state = "listening"; }],
			["the state attribute", () => { el.attributeChangedCallback("state", null, "listening"); }],
			["a trusted message", () => { post({ state: "listening" }); }],
		] as const) {
			test(`leaving speech through ${name} closes the mouth for good`, () => {
				leave();
				expect(amplitude).toBe(0);
				expect(peak(300, 900)).toBe(0);
			});
		}

		for (const opening of [0.33, 0]) {
			test(`a trusted message that opens the mouth to ${opening} keeps it there`, () => {
				post({ state: "speaking", amplitude: opening });
				peak(300, 900);
				expect(amplitude).toBe(opening);
			});
		}

		test("changes that leave the mouth alone do not stop the line", () => {
			post({ emotion: "happy" });
			post({ state: "speaking" });
			post({ state: "not-a-state", amplitude: "wide" });
			el.state = "speaking";
			expect(el.levelTrack.length).toBeGreaterThan(0);
		});

		test("a lip shape takes over only if the face can draw it", () => {
			let shape: string | null = null;
			el.renderer.getState = () => ({ amplitude, viseme: shape });
			el.renderer.setViseme = () => {};
			el.viseme = "aa";
			expect(el.levelTrack.length).toBeGreaterThan(0);
			el.renderer.setViseme = (value: string) => { shape = value; };
			el.viseme = "wide";
			expect(el.levelTrack).toEqual([]);
			expect(amplitude).toBe(0);
		});
	});

	test("broken loudness or a bare state leaves the mouth shut, not half open", () => {
		for (const broken of [
			{ type: "audio-level", seq: 1, frameMs: 50, levels: "loud" },
			{ type: "state", state: "listening" },
		]) {
			el.audioSeq = 0;
			say("Hello there, how are you?");
			for (now = 0; amplitude < 0.4; now += 25) el.tickLevels(now);
			send(broken);
			expect(amplitude).toBe(0);
		}
	});

	test("a browser voice that is about to speak keeps the mouth to itself", () => {
		el.ttsUtterance = { text: "Hello there" };
		send({ type: "state", state: "speaking", amplitude: 0, text: "Hello there" });
		el.textLine = true;
		send({ type: "state", state: "speaking", amplitude: 0, text: null });
		expect(el.levelTrack).toEqual([]);
	});

	test("it stays still for people who asked for less motion", () => {
		el.reducedMotionMql = { matches: true };
		say("Hello there, how are you?");
		expect(el.levelTrack).toEqual([]);
	});

	test("nothing moves when audio was promised, or when speaking was set without a line", () => {
		send({ type: "state", state: "speaking", amplitude: 0, text: "No line" });
		expect(el.levelTrack).toEqual([]);
		send({ type: "audio-seq", seq: 5, expectAudio: true });
		send({ type: "state", state: "speaking", amplitude: 0, text: "Audio follows" });
		expect(el.levelTrack).toEqual([]);
		el.audioReleaseAuthority();
	});
});
