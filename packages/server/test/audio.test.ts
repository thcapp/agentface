import { expect, test } from "bun:test";
import { PlaybackClock, base64DurationMs, binaryDurationMs, encodeBase64, nextAudioSeq } from "../src/audio.js";

function wav(bytesPerSecond: number, dataBytes: number): Uint8Array {
	const bytes = new Uint8Array(44 + dataBytes);
	bytes.set([82, 73, 70, 70]);
	new DataView(bytes.buffer).setUint32(28, bytesPerSecond, true);
	return bytes;
}

test("reads the same playing time from binary and base64", () => {
	const clip = wav(16_000, 32_000);
	expect(binaryDurationMs(clip)).toBe(2000);
	expect(base64DurationMs(encodeBase64(clip))).toBeCloseTo(2000, 0);
});

test("unreadable audio adds no time", () => {
	expect(binaryDurationMs(new Uint8Array(10))).toBe(0);
	expect(binaryDurationMs(wav(0, 100))).toBe(0);
	expect(base64DurationMs("not base64!")).toBe(0);
});

test("a misleading header cannot hold the face or overflow a timer", () => {
	const clock = new PlaybackClock();
	for (let i = 0; i < 5; i++) clock.add(binaryDurationMs(wav(1, 1_000_000)), 1000);
	expect(clock.remaining(1000)).toBe(600_000);
});

test("queued clips add up and a new line starts over", () => {
	const clock = new PlaybackClock();
	clock.add(2000, 1000);
	clock.add(3000, 1500);
	expect(clock.remaining(1500)).toBe(4500);
	clock.restart();
	expect(clock.remaining(1500)).toBe(0);
});

test("only /api/speak can grant a timed release, for that sequence and pose only", () => {
	const clock = new PlaybackClock();
	const line = { state: "speaking", releaseAfterMs: 500 };
	clock.control(line);
	expect(clock.releaseAt(1, "speaking")).toBeNull();
	for (const releaseAfterMs of [null, "500", false, -1, 0, Infinity, NaN, 30_001]) {
		clock.control({ ...line, releaseAfterMs }, 1);
		expect(clock.releaseAt(1, "speaking")).toBeNull();
	}
	for (const patch of [{ state: "speaking" }, { type: "reset" }, { text: "New speech" }]) {
		clock.control(line, 2);
		expect(clock.releaseAt(2, "speaking")).toBeNumber();
		expect(clock.releaseAt(1, "speaking")).toBeNull();
		expect(clock.releaseAt(2, "working")).toBeNull();
		clock.control(patch);
		expect(clock.releaseAt(2, "speaking")).toBeNull();
	}
});

test("completion requires timed audio belonging to an opted-in voice line", () => {
	const clock = new PlaybackClock();
	const line = { state: "speaking", releaseAfterMs: 5000 };
	clock.control({ ...line, expectAudio: false }, 7);
	clock.add(100, Date.now(), 7);
	expect(clock.finish(7, 7, "speaking")).toBe(false);

	clock.control({ ...line, expectAudio: true }, 8);
	const now = Date.now();
	clock.add(0, now, 8);
	clock.add(3000, now, 9);
	expect(clock.finish(8, 8, "speaking")).toBe(false);
	clock.add(100, now, 8);
	expect(clock.releaseAt(8, "speaking")).toBe(now + 5100);
	expect(clock.finish(8, 8, "working")).toBe(false);
	expect(clock.finish(8, 9, "speaking")).toBe(false);
	expect(clock.finish(8, 8, "speaking")).toBe(true);
	expect(clock.finish(8, 8, "speaking")).toBe(false);
	expect(clock.releaseAt(8, "speaking")).toBe(now + 100);
});

test("sequences keep rising when the clock moves backwards", () => {
	expect(nextAudioSeq(0, 500)).toBe(500);
	expect(nextAudioSeq(900, 500)).toBe(901);
});
