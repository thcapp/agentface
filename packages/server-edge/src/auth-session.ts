import { type Addresses, OFACE } from "./addresses.js";

export interface SessionData {
	githubUser: string;
	/** GitHub's account number. Unlike the login, it never changes or passes to someone else. Missing in sessions from before it was kept. */
	githubId?: number;
	githubAvatar: string;
	createdAt: string;
}

/** Who is signed in, as far as owning a name is concerned. */
export type Owner = Pick<SessionData, "githubUser" | "githubId">;

/** Does this signed-in account own the record? */
export function ownsRecord(record: { githubUser?: string; githubId?: number }, owner: Owner): boolean {
	if (record.githubId !== undefined) return owner.githubId === record.githubId;
	// Claimed before account numbers were kept: the login is all there is.
	return !!record.githubUser && record.githubUser === owner.githubUser;
}

export function oauthEnabled(env: { GITHUB_CLIENT_ID: string; GITHUB_CLIENT_SECRET: string }): boolean {
	return !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

/**
 * Admins are GitHub account numbers listed in the ADMIN_GITHUB_IDS setting, separated
 * by commas. There are none unless it is set.
 */
export function isAdmin(session: SessionData | null, env: { ADMIN_GITHUB_IDS?: string }): boolean {
	if (session?.githubId === undefined) return false;
	const ids = (env.ADMIN_GITHUB_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
	return ids.includes(String(session.githubId));
}

export function getSessionToken(request: Request): string | null {
	const cookie = request.headers.get("Cookie") || "";
	const match = cookie.match(/(?:^|;\s*)oface_session=([a-f0-9]{64})/);
	return match ? match[1] : null;
}

export async function getSession(token: string, env: { FACE_REGISTRY?: KVNamespace }): Promise<SessionData | null> {
	if (!env.FACE_REGISTRY || !token) return null;
	try {
		const data = await env.FACE_REGISTRY.get(`session:${token}`, "json") as SessionData | null;
		// Sessions from before account numbers were kept must sign in again, or they
		// could create names tied only to a login that can change hands.
		if (typeof data?.githubId !== "number") return null;
		return await isBanned(data.githubId, env) ? null : data;
	} catch {
		return null;
	}
}


// ── OAuth login hardening ──────────────────────────────────────────────────
//
// The login flow previously sent no `state`, so the callback accepted any code
// from anyone — a login-CSRF: an attacker could complete a flow with their own
// code and silently land a victim's browser in the attacker's account. The
// session cookie was also written by page script, so it could not be HttpOnly.

/** Short window between starting login and returning from GitHub. */
export const OAUTH_STATE_TTL_SECONDS = 600;
const SESSION_TTL_SECONDS = 604800;

export interface OAuthStateData {
	/** PKCE code verifier, kept server-side and never shown to the browser. */
	verifier: string;
	/** Where to send the browser once the session exists. Already allowlisted. */
	returnTo: string;
	createdAt: string;
}

/** Only redirect to origins we control — an open redirect here would leak the session. */
export function safeReturnTo(raw: string | null | undefined, { trusted, afterLogin }: Pick<Addresses, "trusted" | "afterLogin"> = OFACE): string {
	if (!raw) return afterLogin;
	try {
		return trusted.includes(new URL(raw).origin) ? raw : afterLogin;
	} catch {
		return afterLogin;
	}
}

function randomHex(byteLength: number): string {
	const bytes = new Uint8Array(byteLength);
	crypto.getRandomValues(bytes);
	return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 64 hex chars, matching the session/state cookie patterns. */
export function randomToken(): string {
	return randomHex(32);
}

/** S256 PKCE challenge for a verifier, base64url with no padding. */
export async function pkceChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	let binary = "";
	for (const b of new Uint8Array(digest)) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The browser-binding half of the state check — an HttpOnly cookie set at login. */
export function getOAuthStateCookie(request: Request): string | null {
	const cookie = request.headers.get("Cookie") || "";
	const match = cookie.match(/(?:^|;\s*)oface_oauth=([a-f0-9]{64})/);
	return match ? match[1] : null;
}

// SameSite=Lax is enough: the callback is a top-level GET navigation from GitHub,
// which Lax permits, and it keeps the cookie off cross-site subrequests.
export function buildOAuthStateCookie(state: string): string {
	return `oface_oauth=${state}; Path=/auth; Max-Age=${OAUTH_STATE_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearOAuthStateCookie(): string {
	return "oface_oauth=; Path=/auth; Max-Age=0; HttpOnly; Secure; SameSite=Lax";
}

// SameSite=None only for oface.io, which the earlier site called from another domain
// with credentials. agentface.app and its subdomains are one site. HttpOnly is safe because no page script reads this value.
export function buildSessionCookie(token: string, sameSite: Addresses["cookieSameSite"] = "None"): string {
	return `oface_session=${token}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=${sameSite}`;
}

export function clearSessionCookie(sameSite: Addresses["cookieSameSite"] = "None"): string {
	return `oface_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=${sameSite}`;
}

export async function putOAuthState(
	state: string,
	data: OAuthStateData,
	env: { FACE_REGISTRY?: KVNamespace },
): Promise<void> {
	if (!env.FACE_REGISTRY) return;
	await env.FACE_REGISTRY.put(`oauthstate:${state}`, JSON.stringify(data), {
		expirationTtl: OAUTH_STATE_TTL_SECONDS,
	});
}

/**
 * Read a pending state and delete it, so a captured callback URL cannot be replayed.
 * KV has no compare-and-delete, so two truly simultaneous replays could both read
 * before either delete lands; the browser-bound cookie and short TTL are what make
 * that window uninteresting rather than the delete alone.
 */
export async function consumeOAuthState(
	state: string,
	env: { FACE_REGISTRY?: KVNamespace },
): Promise<OAuthStateData | null> {
	if (!env.FACE_REGISTRY) return null;
	const key = `oauthstate:${state}`;
	try {
		const data = await env.FACE_REGISTRY.get(key, "json") as OAuthStateData | null;
		if (data) await env.FACE_REGISTRY.delete(key);
		return data;
	} catch {
		return null;
	}
}

// ── Ban list ────────────────────────────────────────────────────────────────
//
// Stored in KV as ban:<GitHub account number>. A banned account cannot sign in,
// and every session it already has stops working at its next request. KV can be
// up to a minute behind, so a ban can take that long to reach every location.

export interface Ban {
	githubId: number;
	githubUser?: string;
	reason?: string;
	bannedAt: string;
}

export async function isBanned(githubId: number, env: { FACE_REGISTRY?: KVNamespace }): Promise<boolean> {
	return !!(await env.FACE_REGISTRY?.get(`ban:${githubId}`));
}
