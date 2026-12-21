// The self-hosted relay over real HTTP and sockets: who can reach it and what it accepts.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { networkInterfaces } from "node:os";
import { RateLimiter } from "../src/rate-limit.js";

setDefaultTimeout(20_000);
const entry = import.meta.dir + "/../src/index.ts";
const running: { kill(): void }[] = [];
afterAll(() => { for (const proc of running) proc.kill(); });

interface Relay { url: string; port: number; output: () => string }

async function start(env: Record<string, string> = {}): Promise<Relay> {
	const proc = Bun.spawn(["bun", "--no-env-file", entry], {
		env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", FACE_PORT: "0", FACE_SETTINGS_DB: ":memory:", ...env },
		stdout: "pipe", stderr: "pipe",
	});
	running.push(proc);
	let text = "";
	const decoder = new TextDecoder();
	const reader = proc.stdout.getReader();
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const { value, done } = await reader.read();
		if (done) break;
		text += decoder.decode(value);
		const match = text.match(/listening on http:\/\/([^\s:]+|\[[^\]]+\]):(\d+)/);
		if (match) {
			const port = Number(match[2]);
			return { url: `http://127.0.0.1:${port}`, port, output: () => text };
		}
	}
	throw new Error("Relay did not start: " + text + await new Response(proc.stderr).text());
}

async function refusal(env: Record<string, string>): Promise<{ code: number; output: string }> {
	const proc = Bun.spawn(["bun", "--no-env-file", entry], {
		env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", FACE_PORT: "0", FACE_SETTINGS_DB: ":memory:", ...env },
		stdout: "pipe", stderr: "pipe",
	});
	running.push(proc);
	const timer = setTimeout(() => proc.kill(), 8000);
	const code = await proc.exited;
	clearTimeout(timer);
	return { code, output: await new Response(proc.stdout).text() + await new Response(proc.stderr).text() };
}

const json = (body: unknown, headers: Record<string, string> = {}) => ({
	method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
});

function lanAddress(): string | undefined {
	for (const list of Object.values(networkInterfaces())) {
		for (const item of list ?? []) if (item.family === "IPv4" && !item.internal) return item.address;
	}
}

describe("where the relay listens", () => {
	test("by default it answers on this computer only", async () => {
		const relay = await start();
		expect(relay.output()).toContain("listening on http://127.0.0.1:");
		expect((await fetch(relay.url + "/health")).ok).toBe(true);
		const lan = lanAddress();
		if (lan) await expect(fetch(`http://${lan}:${relay.port}/health`, { signal: AbortSignal.timeout(2000) })).rejects.toThrow();
	});

	test("it refuses to open to the network without an API key", async () => {
		const result = await refusal({ FACE_HOST: "0.0.0.0" });
		expect(result.code).not.toBe(0);
		expect(result.output).toContain("FACE_API_KEY");
	});

	test("opened to the network with a key, every write needs that key", async () => {
		const relay = await start({ FACE_HOST: "0.0.0.0", FACE_API_KEY: "test-key" });
		expect((await fetch(relay.url + "/api/state", json({ state: "thinking" }))).status).toBe(401);
		const ok = await fetch(relay.url + "/api/state", json({ state: "thinking" }, { Authorization: "Bearer test-key" }));
		expect(ok.status).toBe(200);
		expect((await fetch(relay.url + "/api/history")).status).toBe(401);
		expect((await fetch(relay.url + "/api/history", { headers: { Authorization: "Bearer test-key" } })).status).toBe(200);
	});

	test("Docker publishes the port on this computer only and requires a key", async () => {
		const compose = await Bun.file(import.meta.dir + "/../../../docker-compose.yml").text();
		expect(compose).toMatch(/-\s*"127\.0\.0\.1:9999:9999"/);
		expect(compose).toMatch(/FACE_HOST:\s*0\.0\.0\.0/);
		expect(compose).toMatch(/FACE_API_KEY:\s*\$\{FACE_API_KEY:\?/);
	});
});

describe("which web pages may drive it", () => {
	test("a page on another site cannot change the face or open an agent socket", async () => {
		const relay = await start();
		const evil = { Origin: "https://evil.example" };
		expect((await fetch(relay.url + "/api/state", json({ state: "alert" }, evil))).status).toBe(403);
		expect((await (await fetch(relay.url + "/api/state")).json()).state).not.toBe("alert");
		const preflight = await fetch(relay.url + "/api/state", { method: "OPTIONS", headers: { ...evil, "Access-Control-Request-Method": "POST" } });
		expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
		const socket = await fetch(relay.url + "/ws/agent", { headers: { ...evil, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" } });
		expect(socket.status).toBe(403);
	});

	test("a site whose name was pointed at this computer is still another site", async () => {
		const relay = await start();
		const rebound = `http://rebind.example:${relay.port}`;
		const res = await fetch(relay.url + "/api/state", json({ state: "alert" }, { Origin: rebound, Host: `rebind.example:${relay.port}` }));
		expect(res.status).toBe(403);
	});

	test("its own pages, scripts without an Origin and listed sites can", async () => {
		const relay = await start({ FACE_ALLOWED_ORIGINS: "https://studio.example" });
		expect((await fetch(relay.url + "/api/state", json({ state: "thinking" }, { Origin: relay.url }))).status).toBe(200);
		expect((await fetch(relay.url + "/api/state", json({ state: "working" }))).status).toBe(200);
		const listed = await fetch(relay.url + "/api/state", json({ state: "idle" }, { Origin: "https://studio.example" }));
		expect(listed.status).toBe(200);
		expect(listed.headers.get("access-control-allow-origin")).toBe("https://studio.example");
	});
});

describe("what it accepts", () => {
	test("oversized bodies are refused from their declared size, before reading", async () => {
		const relay = await start();
		const big = "x".repeat(64 * 1024);
		expect((await fetch(relay.url + "/api/state", json({ text: big }))).status).toBe(413);
		expect((await fetch(relay.url + "/api/speak", json({ text: big }))).status).toBe(413);
		expect((await fetch(relay.url + "/api/chat", json({ message: "x".repeat(2 * 1024 * 1024) }))).status).toBe(413);
	});

	test("chat reaches the gateway only for allowed callers", async () => {
		const received: unknown[] = [];
		const gateway = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
			received.push(await req.json());
			return Response.json({ ok: true });
		} });
		try {
			const relay = await start({ OPENCLAW_GATEWAY_URL: gateway.url.origin, FACE_API_KEY: "chat-key" });
			expect((await fetch(relay.url + "/api/chat", json({ message: "hi" }))).status).toBe(401);
			expect((await fetch(relay.url + "/api/chat", json({ message: "hi" }, { Authorization: "Bearer chat-key", Origin: "https://evil.example" }))).status).toBe(403);
			expect(received).toEqual([]);
			const ok = await fetch(relay.url + "/api/chat", json({ message: "hi" }, { Authorization: "Bearer chat-key" }));
			expect(ok.status).toBe(200);
			expect(received).toEqual([{ message: "hi", sessionKey: "agent:main" }]);
		} finally {
			gateway.stop(true);
		}
	});

	test("a forged forwarding header does not buy a fresh rate limit", async () => {
		const relay = await start({ FACE_RATE_LIMIT: "2" });
		const statuses = [];
		for (let i = 0; i < 4; i++) {
			statuses.push((await fetch(relay.url + "/api/state", json({ state: "idle" }, { "X-Forwarded-For": "10.0.0." + i }))).status);
		}
		expect(statuses.at(-1)).toBe(429);
	});
});

describe("rate buckets", () => {
	test("idle callers' buckets are forgotten", () => {
		const limiter = new RateLimiter(5);
		const t0 = 1_000_000;
		for (let i = 0; i < 100; i++) limiter.checkIp("10.0.0." + i, t0);
		expect(limiter.size).toBe(100);
		limiter.checkIp("10.0.1.1", t0 + 120_000);
		expect(limiter.size).toBe(1);
	});
});

/** A viewer socket that collects every message. */
async function viewer(relay: Relay): Promise<{ messages: any[]; close(): void }> {
	const messages: any[] = [];
	const socket = new WebSocket(`ws://127.0.0.1:${relay.port}/ws/viewer`);
	socket.onmessage = event => messages.push(JSON.parse(event.data as string));
	await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("viewer could not connect")); });
	await Bun.sleep(30);
	return { messages, close: () => socket.close() };
}

describe("who controls the sleep deadline", () => {
	async function agent(relay: Relay) {
		const socket = new WebSocket(`ws://127.0.0.1:${relay.port}/ws/agent`);
		await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
		return socket;
	}

	async function close(socket: WebSocket) {
		const closed = new Promise(resolve => { socket.onclose = resolve; });
		socket.close();
		await closed;
	}

	const pose = async (relay: Relay) => (await (await fetch(relay.url + "/api/state")).json()).state;

	test("HTTP takes over before or after disconnect; only a socket-led face sleeps and stays asleep", async () => {
		const [before, after, sleep, multiple, replacement] = await Promise.all(
			Array.from({ length: 5 }, () => start({ FACE_IDLE_TIMEOUT: "5400" })),
		);
		const drive = async (relay: Relay) => {
			const socket = await agent(relay);
			socket.send(JSON.stringify({ state: "thinking" }));
			for (let i = 0; i < 50 && await pose(relay) !== "thinking"; i++) await Bun.sleep(10);
			expect(await pose(relay)).toBe("thinking");
			return socket;
		};
		const first = await drive(before);
		await fetch(before.url + "/api/state", json({ state: "waiting" }));
		await close(first);
		await close(await drive(after));
		await fetch(after.url + "/api/state", json({ state: "waiting" }));
		await close(await drive(sleep));
		const other = await agent(multiple);
		await close(await drive(multiple));
		await close(await drive(replacement));
		const back = await agent(replacement);

		await Bun.sleep(5750);
		expect(await Promise.all([before, after, sleep, multiple, replacement].map(pose)))
			.toEqual(["waiting", "waiting", "sleeping", "idle", "idle"]);
		const wake = await agent(sleep);
		expect(await pose(sleep)).toBe("idle");
		other.close();
		back.close();
		wake.close();
	});
});

test("an unconfigured relay explicitly returns viewers to their local appearance", async () => {
	const relay = await start();
	const initial = await viewer(relay);
	const hold = async (pack: string, style: string) => {
		const res = await fetch(`${relay.url}/api/state`, json({ type: "appearance", pack, holdSeconds: 1, transition: { style } }));
		expect(res.ok).toBe(true);
	};
	const looks = (v: typeof initial) => v.messages.filter(m => m.type === "appearance").map(m => m.pack);
	await hold("owl", "blend");
	await hold("frog", "trace");
	const joining = await viewer(relay);
	expect(looks(joining)).toEqual(["frog"]);
	joining.close();
	for (let i = 0; i < 60 && looks(initial).at(-1) !== null; i++) await Bun.sleep(30);
	const rejoined = await viewer(relay);
	expect(looks(initial)).toEqual([null, "owl", "frog", null]);
	expect(initial.messages.filter(m => m.type === "appearance").map(m => m.transition?.style))
		.toEqual([undefined, "blend", "trace", "trace"]);
	expect(looks(rejoined)).toEqual([null]);
	expect(rejoined.messages.find(m => m.type === "appearance")).not.toHaveProperty("transition");
	const save = await fetch(relay.url + "/api/config", { ...json({ face: "default" }), method: "PUT" });
	expect(save.ok).toBe(true);
	const configured = await viewer(relay);
	expect(looks(configured)).toEqual(["default"]);
	expect(looks(rejoined)).toEqual([null, "default"]);
	initial.close();
	rejoined.close();
	configured.close();
});

/** A tenth of a second of 16-bit tone, with a marker no loudness track could contain. */
function clip(): Uint8Array {
	const samples = 1600;
	const bytes = new Uint8Array(44 + samples * 2);
	const view = new DataView(bytes.buffer);
	const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
	text(0, "RIFF"); view.setUint32(4, 36 + samples * 2, true); text(8, "WAVEfmt ");
	view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
	view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
	view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, samples * 2, true);
	for (let i = 0; i < samples; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i / 16000 * 2 * Math.PI * 200) * 6000), true);
	return bytes;
}

/** One spoken line with a tool call before it, as OpenClaw sends with captions and activity on. */
async function speakSecret(relay: Relay, key?: string) {
	const auth: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
	await fetch(relay.url + "/api/state", json({ state: "working", detail: "Calling: read_file ~/diary.txt" }, auth));
	await fetch(relay.url + "/api/speak", json({ text: "Your PIN is 4321", emotion: "happy" }, auth));
	await fetch(relay.url + "/api/audio", { method: "POST", headers: { "Content-Type": "audio/wav", ...auth }, body: clip() });
	await Bun.sleep(60);
}

describe("what public viewers receive", () => {
	test("an opened relay shows viewers the pose and moves the mouth, but keeps words and voice private", async () => {
		const relay = await start({ FACE_HOST: "0.0.0.0", FACE_API_KEY: "k" });
		const watcher = await viewer(relay);
		await speakSecret(relay, "k");
		const sent = JSON.stringify(watcher.messages);
		expect(sent).not.toContain("4321");
		expect(sent).not.toContain("diary");
		expect(watcher.messages.filter(m => m.type === "state").map(m => m.state)).toContain("speaking");
		expect(watcher.messages.some(m => m.type === "audio")).toBe(false);
		const track = watcher.messages.find(m => m.type === "audio-level");
		expect(track.frameMs).toBe(50);
		expect(track.levels.length).toBe(2);
		expect(track.levels[0]).toBeGreaterThan(0.2);

		// A viewer that joins later gets the moods from history, not the words.
		const late = await viewer(relay);
		expect(late.messages.find(m => m.type === "history")?.entries.map((e: any) => e.type) ?? []).not.toContain("text");
		expect(JSON.stringify(late.messages)).not.toContain("4321");
		expect(JSON.stringify(await (await fetch(relay.url + "/api/state")).json())).not.toContain("4321");
		watcher.close(); late.close();
	});

	test("the owner can share captions and voice on an opened relay", async () => {
		const relay = await start({ FACE_HOST: "0.0.0.0", FACE_API_KEY: "k", FACE_SHARE_CAPTIONS: "1", FACE_SHARE_VOICE: "1" });
		const watcher = await viewer(relay);
		await speakSecret(relay, "k");
		expect(watcher.messages.find(m => m.type === "state" && m.text)?.text).toBe("Your PIN is 4321");
		expect(watcher.messages.find(m => m.type === "state" && m.detail)?.detail).toContain("diary");
		expect(watcher.messages.find(m => m.type === "audio")?.data).toBe(Buffer.from(clip()).toString("base64"));
		watcher.close();
	});

	test("a relay on this computer shares by default, and can be told not to", async () => {
		const local = await start();
		const mine = await viewer(local);
		await speakSecret(local);
		expect(mine.messages.some(m => m.text === "Your PIN is 4321")).toBe(true);
		expect(mine.messages.some(m => m.type === "audio")).toBe(true);
		mine.close();

		const quiet = await start({ FACE_SHARE_CAPTIONS: "0", FACE_SHARE_VOICE: "0" });
		const theirs = await viewer(quiet);
		await speakSecret(quiet);
		expect(JSON.stringify(theirs.messages)).not.toContain("4321");
		expect(theirs.messages.some(m => m.type === "audio")).toBe(false);
		expect(theirs.messages.some(m => m.type === "audio-level")).toBe(true);
		theirs.close();
	});
});
