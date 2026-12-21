/**
 * A speaking rhythm for a line that has no audio.
 *
 * It only suggests speech: mouths open on vowels, meet on m, b and p, and rest
 * between words. It is not lip sync, so real sound always replaces it.
 */

export const TEXT_FRAME_MS = 50;
const CHAR_MS = 65;
/** Characters of silence after a comma or a full stop. */
const PAUSE = 4;
const MAX_LINE_MS = 30_000;
/** Moved instead of private words, so the mouth reveals nothing about them. */
const PRIVATE_LINE = "la tano remi sola, pelo dani ruta mira. ";

const VOWELS = new Map([["a", 0.85], ["e", 0.6], ["i", 0.5], ["o", 0.75], ["u", 0.5], ["y", 0.45]]);

function openings(text: string): number[] {
	const out: number[] = [];
	for (const char of text.normalize("NFD").toLowerCase()) {
		const vowel = VOWELS.get(char);
		if (vowel !== undefined) out.push(vowel);
		else if ("mbp".includes(char)) out.push(0);
		else if (/[a-z]/.test(char)) out.push(0.25);
		// Other scripts: alternate, as most of their characters are whole syllables.
		else if (/[\p{L}\p{N}]/u.test(char)) out.push(out.length % 2 ? 0.25 : 0.7);
		else if (/\s/.test(char)) out.push(0.1);
		else if (/[.,!?;:…。、！？]/.test(char)) out.push(...new Array<number>(PAUSE).fill(0));
		if (out.length * CHAR_MS >= MAX_LINE_MS) break;
	}
	return out;
}

/** Mouth openings, one every 50 ms. Null text means the words are private: move for `durationMs`. */
export function textLevels(text: string | null, durationMs: number): number[] {
	const spoken = text !== null && /[\p{L}\p{N}]/u.test(text);
	if (text !== null && !spoken) return [];
	const chars = openings(text ?? PRIVATE_LINE);
	const total = Math.min(MAX_LINE_MS, text === null ? durationMs : chars.length * CHAR_MS);
	const frames = Math.max(0, Math.floor(total / TEXT_FRAME_MS));
	return Array.from({ length: frames }, (_, i) =>
		i === frames - 1 ? 0 : chars[Math.floor(i * TEXT_FRAME_MS / CHAR_MS) % chars.length] ?? 0);
}
