import manifest from "../../../faces/index.json";
import { slugify } from "./gallery-utils.js";

export type UsernameCheckReason = "invalid" | "reserved" | "blocked";

const RESERVED = new Set([
	// System paths
	"api", "health", "dashboard", "open-face.js", "faces", "_headers",
	"index.html", "favicon.ico", "robots.txt",
	// App routes
	"account", "admin", "app", "auth", "billing", "blog", "cdn", "claim", "config",
	"default", "demo", "dev", "docs", "face", "gallery", "help", "info", "login",
	"logout", "new", "null", "open", "openface", "ping", "public",
	"register", "root", "settings", "signup", "static", "status",
	"support", "system", "test", "undefined", "user", "users", "www", "ws",
	// Common names people would squat
	"agent", "ai", "assistant", "bot", "chat", "claude", "gpt", "gemini",
	"copilot", "siri", "alexa", "cortana", "jarvis", "hal", "samantha",
	"god", "jesus", "satan", "devil", "hitler", "nazi",
	"fuck", "shit", "ass", "dick", "porn", "sex", "xxx",
	"official", "verified", "staff", "mod", "moderator", "owner",
	"openai", "anthropic", "google", "microsoft", "apple", "meta", "facebook",
	"twitter", "x", "instagram", "tiktok", "youtube", "twitch", "discord",
	"github", "gitlab", "npm", "cloudflare",
]);

/**
 * Names that read as ours but are no route of ours. Refused to new claims only:
 * the worker still routes them, so a face claimed before they were listed keeps
 * its viewer, settings, agent and owner routes. Add a name here, not to RESERVED,
 * unless the worker itself answers it.
 */
const NOT_FOR_NEW_CLAIMS = new Set([
	"agentface", "agent-face", "oface", "open-face", "my", "live", "lab",
	"builder", "use-cases", "privacy", "terms", "security", "abuse", "report", "oauth", "callback",
	// The pack id and the name on its gallery card can differ (frog / Pond Pop).
	...[...manifest.official, ...manifest.community].flatMap(({ id, name }) => [
		id, slugify(name), normalizeUsername(name),
	]),
]);

const BLOCKED_SUBSTRINGS = [
	"fuck", "shit", "cunt", "nigger", "nigga", "faggot", "retard", "porn", "hentai", "cock", "pussy", "bitch",
];

/**
 * Whether text contains a blocked word, ignoring case, spaces and punctuation.
 * One list covers face names and everything published to the Gallery.
 */
export function containsBlockedWord(text: string): boolean {
	const letters = text.toLowerCase().replace(/[^a-z0-9]/g, "");
	return BLOCKED_SUBSTRINGS.some((word) => letters.includes(word));
}

export function isReservedPathSegment(segment: string): boolean {
	return RESERVED.has(segment);
}

export function normalizeUsername(input: unknown): string {
	return typeof input === "string" ? input.toLowerCase().replace(/[^a-z0-9-]/g, "") : "";
}

export type UsernameValidation =
	| { ok: true; username: string }
	| { ok: false; status: 400 | 409; error: string; reason: UsernameCheckReason };

function nameOnHold(username: string, holds?: string): boolean {
	// Compare with the validated slug verbatim: never turn a malformed entry into a hold on a different name.
	return holds?.split(",").some((name) => name.trim().toLowerCase() === username) ?? false;
}

/** A name a new claim may take. */
export function validateClaimUsername(raw: string | undefined | null, holds?: string): UsernameValidation {
	if (typeof raw !== "string" || !/^[a-z0-9-]{2,32}$/i.test(raw)) {
		return { ok: false, status: 400, error: "Use 2-32 letters, numbers or hyphens", reason: "invalid" };
	}
	const valid = validateFaceAddress(raw);
	if (valid.ok && (NOT_FOR_NEW_CLAIMS.has(valid.username) || nameOnHold(valid.username, holds))) {
		return { ok: false, status: 409, error: "Username is reserved", reason: "reserved" };
	}
	return valid;
}

/** A name that can hold a face, claimed now or before a name was reserved for new claims. */
export function validateFaceAddress(raw: string | undefined | null): UsernameValidation {
	const username = normalizeUsername(raw);
	if (!username || username.length < 2 || username.length > 32) {
		return {
			ok: false,
			status: 400,
			error: "Username must be 2-32 chars, lowercase alphanumeric + hyphens",
			reason: "invalid",
		};
	}
	if (isReservedPathSegment(username)) {
		return { ok: false, status: 409, error: "Username is reserved", reason: "reserved" };
	}
	if (containsBlockedWord(username)) {
		return { ok: false, status: 400, error: "Username not allowed", reason: "blocked" };
	}
	if (username.startsWith("-") || username.endsWith("-") || username.includes("--")) {
		return {
			ok: false,
			status: 400,
			error: "Username cannot start/end with hyphens or contain double hyphens",
			reason: "invalid",
		};
	}
	return { ok: true, username };
}

