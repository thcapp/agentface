export interface Hold {
	pack: string;
	until: number;
}

export function parseHold(data: Record<string, unknown>, allowed: Set<string>): Hold | null {
	const { pack, holdSeconds } = data;
	if (typeof pack !== "string" || !allowed.has(pack) ||
		typeof holdSeconds !== "number" || !Number.isInteger(holdSeconds) || holdSeconds < 1 || holdSeconds > 3600) return null;
	return { pack, until: Date.now() + holdSeconds * 1000 };
}

export function remaining(hold: Hold | null) {
	if (!hold || hold.until <= Date.now()) return null;
	return { type: "appearance", pack: hold.pack, holdSeconds: Math.ceil((hold.until - Date.now()) / 1000) };
}
