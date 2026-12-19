/** Negative Canvas radii throw mid-paint, leaving the eye clip active on the next frame. */
export function specularSizeErrors(eyes: Record<string, unknown>): string[] {
	const errors: string[] = [];
	for (const layer of ["specular", "leftOverride", "rightOverride"]) {
		const config = eyes[layer];
		if (!config || typeof config !== "object") continue;
		const key = layer === "specular" ? "size" : "specularSize";
		const size = (config as Record<string, unknown>)[key];
		if (size !== undefined && (typeof size !== "number" || !Number.isFinite(size) || size < 0)) {
			errors.push(`geometry.eyes.${layer}.${key} must be a finite non-negative number`);
		}
	}
	return errors;
}
