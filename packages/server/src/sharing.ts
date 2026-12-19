/**
 * What an owner lets viewers see and hear, shared by both relays.
 *
 * A viewer link is public: it goes into OBS scenes, streams and screenshots. So
 * by default viewers get the pose (state, mood, gaze) and nothing the agent said.
 * Captions add the reply text and activity details. Voice adds the recording;
 * without it, viewers get a loudness track that is enough to move the mouth.
 * Agents and key holders always get the full state back.
 */

import { audioLevels } from "./audio.js";
import type { FaceStateData } from "./state.js";

export interface Sharing {
	captions: boolean;
	voice: boolean;
}

/** Read from a saved face's settings. Anything but `true` keeps it private. */
export function readSharing(config: unknown): Sharing {
	const settings = (typeof config === "object" && config !== null ? config : {}) as Record<string, unknown>;
	return { captions: settings.captions === true, voice: settings.voice === true };
}

/** The state message a viewer receives. */
export function viewerState(state: FaceStateData, sharing: Sharing): Record<string, unknown> {
	const message: Record<string, unknown> = { type: "state", ...state };
	if (!sharing.captions) {
		message.text = null;
		message.detail = null;
	}
	return message;
}

interface HistoryEntry { type: string; ts: number; data: Record<string, unknown> }

/** History replayed to a late viewer. Without captions, only the moods. */
export function viewerHistory<T extends HistoryEntry>(entries: T[], sharing: Sharing): T[] {
	return sharing.captions ? entries : entries.filter(entry => entry.type !== "text" && entry.type !== "detail");
}

/**
 * The audio message a viewer receives for one clip, or null for none.
 * Unreadable audio is dropped rather than forwarded when the voice is private.
 */
export function viewerAudio(bytes: Uint8Array, base64: string, seq: number, sharing: Sharing): string | null {
	if (sharing.voice) return JSON.stringify({ type: "audio", data: base64, format: "wav", seq });
	const track = audioLevels(bytes);
	return track ? JSON.stringify({ type: "audio-level", seq, ...track }) : null;
}

/** Decode base64 audio for reading its loudness. Returns an empty clip if it is not base64. */
export function decodeBase64(data: string): Uint8Array {
	try {
		return Uint8Array.from(atob(data), c => c.charCodeAt(0));
	} catch {
		return new Uint8Array(0);
	}
}
