// Audio relay rules shared by the Bun server and the edge relay.

import { VALID_STATES } from "./state.js";

export const DEFAULT_MAX_AUDIO_BYTES = 1024 * 1024;
export const DEFAULT_MAX_AUDIO_B64_CHARS = 2 * 1024 * 1024;

/**
 * Next speech sequence. Viewers ignore anything older than the newest sequence
 * they have seen, so a counter that restarted at 1 would silence every viewer
 * that stayed connected across a server restart. The clock keeps it rising.
 */
export function nextAudioSeq(previous: number, now = Date.now()): number {
	return Math.max(previous + 1, now);
}

/** Optional client sequence, falling back to the current one. */
export function readAudioSeq(value: unknown, current: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : current;
}

/** A clip cannot hold the face longer than this, whatever its header claims. */
const MAX_CLIP_MS = 10 * 60_000;

/** Playing time from a PCM WAV header, or 0 when it cannot be read. */
function wavDurationMs(header: Uint8Array, totalBytes: number): number {
	if (header.length < 32 || String.fromCharCode(...header.subarray(0, 4)) !== "RIFF") return 0;
	const bytesPerSecond = new DataView(header.buffer, header.byteOffset).getUint32(28, true);
	return bytesPerSecond > 0 ? Math.min(MAX_CLIP_MS, Math.max(0, totalBytes - 44) / bytesPerSecond * 1000) : 0;
}

export function binaryDurationMs(bytes: Uint8Array): number {
	return wavDurationMs(bytes, bytes.length);
}

export function base64DurationMs(data: string): number {
	try {
		const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
		const bytes = Math.floor(data.length * 0.75) - padding;
		return wavDurationMs(Uint8Array.from(atob(data.slice(0, 64)), c => c.charCodeAt(0)), bytes);
	} catch {
		return 0;
	}
}

/** How often a loudness track samples the voice. */
export const LEVEL_FRAME_MS = 50;

/**
 * How loud a WAV clip is, every 50 ms, from 0 to 1. This is enough to move a
 * mouth, and is all a viewer gets when the owner keeps the voice private.
 * Scaled as <agent-face> scales its own analyser, so both look the same.
 * Returns null for anything but 8-bit, 16-bit or float PCM.
 */
export function audioLevels(bytes: Uint8Array): { frameMs: number; levels: number[] } | null {
	const text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
	if (bytes.length < 44 || text(0) !== "RIFF" || text(8) !== "WAVE") return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let format = 0, channels = 0, rate = 0, bits = 0, start = -1, end = 0;
	for (let at = 12; at + 8 <= bytes.length;) {
		const id = text(at);
		const size = view.getUint32(at + 4, true);
		if (id === "fmt " && size >= 16 && at + 24 <= bytes.length) {
			format = view.getUint16(at + 8, true);
			channels = view.getUint16(at + 10, true);
			rate = view.getUint32(at + 12, true);
			bits = view.getUint16(at + 22, true);
			// WAVE_FORMAT_EXTENSIBLE keeps the real format in its sub-format GUID.
			if (format === 0xfffe && size >= 26 && at + 34 <= bytes.length) format = view.getUint16(at + 32, true);
		} else if (id === "data") {
			start = at + 8;
			end = Math.min(bytes.length, start + size);
			break;
		}
		at += 8 + size + (size & 1);
	}
	const reader: ((at: number) => number) | null =
		format === 1 && bits === 16 ? at => view.getInt16(at, true) / 32768
		: format === 1 && bits === 8 ? at => (bytes[at]! - 128) / 128
		: format === 3 && bits === 32 ? at => view.getFloat32(at, true)
		: null;
	if (!reader || start < 0 || channels < 1 || rate < 1) return null;

	const step = bits / 8;
	const frameBytes = step * channels;
	const total = Math.floor((end - start) / frameBytes);
	const perLevel = Math.max(1, Math.round(rate * LEVEL_FRAME_MS / 1000));
	const levels: number[] = [];
	for (let first = 0; first < total; first += perLevel) {
		const last = Math.min(total, first + perLevel);
		let sum = 0;
		for (let i = first; i < last; i++) {
			let sample = 0;
			for (let c = 0; c < channels; c++) sample += reader(start + i * frameBytes + c * step);
			sample /= channels;
			sum += sample * sample;
		}
		const level = Math.min(1, Math.sqrt(sum / (last - first)) * 3);
		levels.push(Math.round(level * 100) / 100);
	}
	return { frameMs: LEVEL_FRAME_MS, levels };
}

/** Spreading a whole clip into one call overflows the stack, so encode in blocks. */
export function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

export interface LineRelease {
	seq: number;
	at: number;
	/** Extra wait after the queue drains, until the sender confirms the last clip. */
	audioGraceMs?: number;
}

/** Tracks playback and, only for lines that request it, permission to release the pose. */
export class PlaybackClock {
	constructor(public endsAt = 0, public release: LineRelease | null = null) {}
	restart(): void {
		this.endsAt = 0;
		this.release = null;
	}

	/** Only /api/speak supplies a sequence. A fresh speaking pose can replace it without one. */
	control(update: Record<string, unknown>, seq?: number): void {
		if (seq === undefined) {
			if (this.release && (update.type === "reset" || VALID_STATES.has(update.state as string) || typeof update.text === "string")) {
				this.restart();
			}
			return;
		}
		this.restart();
		const ms = update.releaseAfterMs;
		if (update.state === "speaking" && update.type !== "reset" && typeof ms === "number" && ms >= 1 && ms <= 30_000) {
			const delay = Math.ceil(ms);
			this.release = { seq, at: Date.now() + delay };
			if (update.expectAudio !== false) this.release.audioGraceMs = delay;
		}
	}

	releaseAt(seq: number, state: string): number | null {
		if (state !== "speaking" || this.release?.seq !== seq) return null;
		const grace = this.release.audioGraceMs ?? 0;
		return Math.max(this.release.at, Math.ceil(this.endsAt) + grace);
	}

	/** Legacy done messages may notify viewers, but only an explicit match can release a line. */
	finish(requested: unknown, seq: number, state: string): boolean {
		if (requested !== seq || !this.endsAt || !this.release?.audioGraceMs || this.releaseAt(seq, state) === null) return false;
		this.release = { seq, at: Math.ceil(this.endsAt) };
		return true;
	}

	add(durationMs: number, now = Date.now(), seq?: number): void {
		if (!(durationMs > 0) || (this.release && seq !== undefined && seq !== this.release.seq)) return;
		this.endsAt = Math.min(now + MAX_CLIP_MS, Math.max(this.endsAt, now) + durationMs);
	}
	remaining(now = Date.now()): number { return Math.max(0, this.endsAt - now); }
}
