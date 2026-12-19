/**
 * Which address is this, and what may it do?
 *
 * `live` shows a face to anyone, so it takes no part in accounts. `my` is where its
 * owner signs in; the session cookie is set there alone and never reaches `live`.
 * oface.io, and a local server, do both jobs themselves.
 */
export interface Addresses {
	role: "live" | "my" | "both";
	/** Origin that shows faces and takes agent updates. */
	live: string;
	/** Origin that holds the session cookie. */
	my: string;
	/** Origins whose pages may act for a signed-in visitor. */
	trusted: string[];
	/** Where to go after sign-in when no allowed page was asked for. */
	afterLogin: string;
	/** Where an unclaimed name sends people. */
	claim: string;
	/** Where the bare address leads; null serves the bundled page. */
	home: string | null;
	/** The site and the cookie's address are different sites only for oface.io. */
	cookieSameSite: "Lax" | "None";
	/** Whether pages served from this computer (http://localhost, http://127.0.0.1) may act. */
	loopback: boolean;
}

const SITE = "https://agentface.app";
const agentface = {
	live: "https://live.agentface.app",
	my: "https://my.agentface.app",
	trusted: [SITE, "https://my.agentface.app"],
	afterLogin: `${SITE}/account`,
	claim: SITE,
	cookieSameSite: "Lax",
	loopback: false,
} as const;

export const OFACE: Addresses = {
	role: "both",
	live: "https://oface.io",
	my: "https://oface.io",
	trusted: ["https://openface.live", "https://oface.io"],
	afterLogin: "https://agentface.app/account",
	claim: "https://agentface.app/#claim",
	home: null,
	cookieSameSite: "None",
	loopback: true,
};

const isLocal = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1";

/**
 * `RETIRED_ORIGINS`: origins that no longer act for signed-in visitors, comma
 * separated, for example the earlier site. `loopback` retires pages served from
 * the visitor's own computer, except on a server that is itself on this computer.
 * Unset, nothing changes. Viewers are never affected: they need no trust.
 */
export function retiredOrigins(raw: string | undefined): { origins: Set<string>; loopback: boolean } {
	const origins = new Set<string>();
	let loopback = false;
	for (const entry of (raw ?? "").split(",").map(item => item.trim()).filter(Boolean)) {
		if (entry === "loopback") loopback = true;
		else {
			try { origins.add(new URL(entry).origin); } catch { /* not an address: ignored */ }
		}
	}
	return { origins, loopback };
}

function addressesBefore(url: URL): Addresses {
	if (url.hostname === "my.agentface.app") return { ...agentface, trusted: [...agentface.trusted], role: "my", home: agentface.afterLogin };
	// Any other name under the domain can do no more than show a face.
	if (url.hostname === "agentface.app" || url.hostname.endsWith(".agentface.app")) return { ...agentface, trusted: [], role: "live", home: `${SITE}/` };
	if (isLocal(url.hostname)) return { ...OFACE, live: url.origin, my: url.origin };
	return { ...OFACE, trusted: [...OFACE.trusted] };
}

export function addressesFor(url: URL, retired?: string): Addresses {
	const addresses = addressesBefore(url);
	const { origins, loopback } = retiredOrigins(retired);
	addresses.trusted = addresses.trusted.filter(origin => !origins.has(origin));
	if (loopback && !isLocal(url.hostname)) addresses.loopback = false;
	return addresses;
}

/**
 * May this origin send the visitor's session? Local pages may, except to agentface.app
 * and wherever RETIRED_ORIGINS retires loopback.
 * Compared whole: a prefix test on "http://localhost" also matches the registrable
 * http://localhost.attacker.example.
 */
export function isTrustedOrigin(addresses: Addresses, origin: string): boolean {
	if (addresses.trusted.includes(origin)) return true;
	return addresses.loopback && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

/** How a face is shown. Anything else in a private link, such as a key, stays private. */
const DISPLAY_OPTIONS = ["bg", "audio", "captions", "tts", "tts-voice", "tts-rate", "tts-pitch"];

/** The public address of a face, keeping the display choices from this one. */
export function liveFace(addresses: Addresses, username: string, from: URLSearchParams): string {
	const options = new URLSearchParams([...from].filter(([name]) => DISPLAY_OPTIONS.includes(name)));
	return `${addresses.live}/${username}${options.size ? `?${options}` : ""}`;
}

/** The socket a viewer of this face connects to. */
export function viewerSocket(origin: string, username: string): string {
	return `${origin.replace(/^http/, "ws")}/${username}/ws/viewer`;
}
