import { parsePackRef, resolvePack, type ResolveResult } from "@agentface/renderer/pack-resolver";
import manifest from "../../../faces/index.json";
import type { ClaimRecord } from "./face-record.js";

export const characters = new Set([...manifest.official, ...manifest.community].map(item => item.id));

export interface SavedAppearance {
	type: "appearance";
	pack: string | Extract<ResolveResult, { ok: true }>["pack"];
	outfit?: string;
}

/** Only send public appearance fields. Gallery records contain other metadata. */
export async function savedAppearance(record: ClaimRecord | null, registry?: KVNamespace): Promise<SavedAppearance | null> {
	const ref = parsePackRef(record?.config?.pack ?? record?.face ?? "default");
	if (!ref) return null;
	const outfit = record?.config?.outfit;
	const base = { type: "appearance" as const, ...(typeof outfit === "string" && { outfit }) };
	if (ref.kind === "builtin") return characters.has(ref.id) ? { ...base, pack: ref.id } : null;
	const result = await resolvePack(ref, {
		builtin: async () => null,
		gallery: async id => registry?.get("gallery:" + id, "json") ?? null,
	});
	return result.ok ? { ...base, pack: result.pack } : null;
}
