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
