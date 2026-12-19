/** A new primary describes a whole expression. A state-only update is still a patch. */
export function withEmotionDefaults(fields: Record<string, unknown>) {
	if (fields.emotion === undefined) return fields;
	return { emotionSecondary: "neutral", emotionBlend: 0, intensity: 1, ...fields };
}
