import { expect, test } from "bun:test";
import { audioLevels, encodeBase64 } from "../src/audio.js";
import { readSharing, viewerAudio, viewerHistory, viewerState } from "../src/sharing.js";
import { createDefaultState } from "../src/state.js";

/** A mono 16-bit WAV: each entry is [milliseconds, peak 0..1] of a 200 Hz tone. */
function tone(parts: [number, number][], rate = 16_000, channels = 1): Uint8Array {
	const samples: number[] = [];
	for (const [ms, peak] of parts) {
		for (let i = 0; i < rate * ms / 1000; i++) samples.push(Math.round(Math.sin(i / rate * 2 * Math.PI * 200) * peak * 32767));
	}
	const data = samples.length * 2 * channels;
	const bytes = new Uint8Array(44 + data);
	const view = new DataView(bytes.buffer);
	const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
	text(0, "RIFF"); view.setUint32(4, 36 + data, true); text(8, "WAVEfmt ");
	view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
	view.setUint32(24, rate, true); view.setUint32(28, rate * 2 * channels, true);
	view.setUint16(32, 2 * channels, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, data, true);
	samples.forEach((s, i) => { for (let c = 0; c < channels; c++) view.setInt16(44 + (i * channels + c) * 2, s, true); });
	return bytes;
}

test("a loudness track follows the voice, frame by frame", () => {
	const track = audioLevels(tone([[200, 0], [200, 0.2], [100, 0]]))!;
	expect(track.frameMs).toBe(50);
	expect(track.levels).toHaveLength(10);
	// Silence, then a tone at 0.2 peak (RMS 0.141, scaled by 3 as the viewer does), then silence.
	expect(track.levels.slice(0, 4)).toEqual([0, 0, 0, 0]);
	for (const level of track.levels.slice(4, 8)) expect(level).toBeCloseTo(0.42, 1);
	expect(track.levels.slice(8)).toEqual([0, 0]);
});

test("loud speech is capped and stereo is read too", () => {
	const track = audioLevels(tone([[100, 0.9]], 22_050, 2))!;
	expect(track.levels).toEqual([1, 1]);
});

test("audio that is not PCM WAV gives no track", () => {
	expect(audioLevels(new Uint8Array(100))).toBeNull();
	expect(audioLevels(new TextEncoder().encode("RIFF....WAVEfmt nonsense"))).toBeNull();
});

test("hosted faces share nothing until the owner turns it on", () => {
	expect(readSharing(undefined)).toEqual({ captions: false, voice: false });
	expect(readSharing({ captions: "yes", voice: 1 })).toEqual({ captions: false, voice: false });
	expect(readSharing({ captions: true, voice: true })).toEqual({ captions: true, voice: true });
});

test("without captions, viewers see the pose but not the words", () => {
	const state = { ...createDefaultState(), state: "speaking", emotion: "happy", text: "my bank PIN is 1234", detail: "Calling: read_file ~/secrets" };
	const hidden = viewerState(state, { captions: false, voice: false });
	expect(hidden).toMatchObject({ type: "state", state: "speaking", emotion: "happy", text: null, detail: null });
	expect(JSON.stringify(hidden)).not.toContain("1234");
	expect(viewerState(state, { captions: true, voice: false })).toMatchObject({ text: "my bank PIN is 1234", detail: "Calling: read_file ~/secrets" });
	// The live state is not changed for the agent's own replies.
	expect(state.text).toBe("my bank PIN is 1234");
});

test("without captions, replayed history keeps the moods and drops the words", () => {
	const entries = [
		{ type: "state", ts: 1, data: { state: "thinking", prev: "idle", emotion: "neutral" } },
		{ type: "text", ts: 2, data: { text: "secret reply", state: "speaking", emotion: "happy" } },
		{ type: "detail", ts: 3, data: { detail: "secret tool" } },
	];
	expect(viewerHistory(entries, { captions: false, voice: false }).map(e => e.type)).toEqual(["state"]);
	expect(viewerHistory(entries, { captions: true, voice: false })).toEqual(entries);
});

test("without voice, viewers get the loudness track instead of the recording", () => {
	const clip = tone([[100, 0.2]]);
	const silent = JSON.parse(viewerAudio(clip, encodeBase64(clip), 7, { captions: true, voice: false })!);
	expect(silent).toEqual({ type: "audio-level", seq: 7, frameMs: 50, levels: expect.any(Array) });
	expect(silent.levels).toHaveLength(2);
	expect(JSON.stringify(silent)).not.toContain(encodeBase64(clip).slice(60, 100));
	const heard = JSON.parse(viewerAudio(clip, encodeBase64(clip), 7, { captions: false, voice: true })!);
	expect(heard).toEqual({ type: "audio", data: encodeBase64(clip), format: "wav", seq: 7 });
	// Unreadable audio is not forwarded to a face that keeps its voice private.
	expect(viewerAudio(new Uint8Array(10), encodeBase64(new Uint8Array(10)), 7, { captions: false, voice: false })).toBeNull();
});
