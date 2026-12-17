// Audio relay rules shared by the Bun server and the edge relay.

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
		return wavDurationMs(Uint8Array.from(atob(data.slice(0, 64)), c => c.charCodeAt(0)), data.length * 0.75);
	} catch {
		return 0;
	}
}

/** Spreading a whole clip into one call overflows the stack, so encode in blocks. */
export function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

/** Tracks how long queued speech will keep playing, so the idle timeout can wait for it. */
export class PlaybackClock {
	/** When the queued audio runs out. Pass a saved value to carry on from it. */
	constructor(public endsAt = 0) {}
	restart(): void { this.endsAt = 0; }
	add(durationMs: number, now = Date.now()): void { this.endsAt = Math.min(now + MAX_CLIP_MS, Math.max(this.endsAt, now) + durationMs); }
	remaining(now = Date.now()): number { return Math.max(0, this.endsAt - now); }
}
