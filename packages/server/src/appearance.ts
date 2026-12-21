export interface Hold {
	pack: string;
	until: number;
	transition?: { style: "cut" | "blend" | "trace"; ms?: number };
}

export function parseHold(data: Record<string, unknown>, allowed: Set<string>): Hold | null {
	const { pack, holdSeconds } = data;
	if (typeof pack !== "string" || !allowed.has(pack) ||
		typeof holdSeconds !== "number" || !Number.isInteger(holdSeconds) || holdSeconds < 1 || holdSeconds > 3600) return null;
	const hold: Hold = { pack, until: Date.now() + holdSeconds * 1000 };
	const option = data.transition;
	if (option === undefined) return hold;
	if (!option || typeof option !== "object" || Array.isArray(option) ||
		Object.keys(option).some(key => key !== "style" && key !== "ms")) return null;
	const { style, ms } = option as Record<string, unknown>;
	if (style !== "cut" && style !== "blend" && style !== "trace") return null;
	if (ms !== undefined && (typeof ms !== "number" || !Number.isInteger(ms) || ms < 0 || ms > 2000)) return null;
	hold.transition = ms === undefined ? { style } : { style, ms };
	return hold;
}

export function remaining(hold: Hold | null, now = Date.now()) {
	if (!hold || hold.until <= now) return null;
	return {
		type: "appearance", pack: hold.pack, holdSeconds: Math.ceil((hold.until - now) / 1000),
		...(hold.transition && { transition: hold.transition }),
	};
}
