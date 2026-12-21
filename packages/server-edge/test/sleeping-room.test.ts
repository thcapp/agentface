// A room that sleeps costs nothing, so it must be able to sleep at any time
// and wake up as the same face. Time is moved by hand.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { fakeCloudflare, fakeRoom, PACK } from "./fake-cloudflare.js";

const START = new Date("2026-12-17T12:00:00Z").getTime();
let timers: typeof setTimeout;
beforeEach(() => {
	setSystemTime(START);
	timers = globalThis.setTimeout;
	// A pending timer keeps a room in memory, and billed.
	globalThis.setTimeout = (() => { throw new Error("A room must not hold a timer"); }) as unknown as typeof setTimeout;
});
afterEach(() => {
	globalThis.setTimeout = timers;
	setSystemTime();
});
const at = (ms: number) => setSystemTime(START + ms);

function open() {
	const sent: any[] = [];
	const agent = { readyState: 1, close() {}, send() {} };
	const agents: object[] = [];
	const fake = fakeRoom({ FACE_API_KEY: "test-key" }, { viewer: [{ send: (m: string) => sent.push(JSON.parse(m)) }], agent: agents });
	// An agent using a private server's shared key, as the worker forwards it.
	const headers = { Authorization: "Bearer test-key", "X-Face-Username": "milo" };
	const call = async (path: string, body?: unknown) => (await fake.fetch(new Request(`https://face.test${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) }))).json() as Promise<any>;
	return { fake, sent, agent, agents, push: (body: unknown) => call("/api/state", body), call, state: async () => (await call("/api/state")).state };
}

test("a screen missing the return alarm drops its expired hold even if the Gallery look disappeared", async () => {
	const cloud = fakeCloudflare({ "gallery:paper": { id: "paper", pack: PACK } });
	const { apiKey: key } = cloud.seedFace({ username: "alice", config: { pack: "gallery:paper" } });
	const { socket } = await cloud.connectViewer("alice");
	const body = { type: "appearance", pack: "owl", holdSeconds: 10 };
	expect((await cloud.call("POST", "/alice/api/state", { key, body })).status).toBe(200);
	expect(socket?.sent.at(-1)).toEqual(body);
	socket?.close();
	cloud.kv.delete("gallery:paper");
	const watching = cloud.watch("alice");
	await cloud.sleep("alice");
	at(11_000);
	expect(await cloud.room("alice").room.ring()).toBe(true);
	const fallback = { type: "appearance", pack: "default" };
	expect(watching).toContainEqual(fallback);
	const rejoined = await cloud.connectViewer("alice");
	expect(rejoined.status).toBe(101);
	expect(rejoined.socket?.sent).toContainEqual(fallback);
});

test("a room wakes up as the face it was", async () => {
	const { fake, push, call } = open();
	await push({ state: "waiting", emotion: "playful", color: "#FF00AA", progress: 0.4, text: "Said once" });
	await fake.sleep();
	expect(await call("/api/state")).toMatchObject({ state: "waiting", emotion: "playful", color: "#FF00AA", progress: 0.4, text: null });
});

test("a face goes idle on time even if the room slept", async () => {
	const { fake, push, state, sent } = open();
	await push({ state: "working" });
	await fake.sleep();
	at(29_000);
	expect(await fake.ring()).toBe(false);
	expect(await state()).toBe("working");
	at(30_000);
	expect(await fake.ring()).toBe(true);
	expect(await state()).toBe("idle");
	expect(sent.at(-1)).toMatchObject({ type: "state", state: "idle" });
	expect(fake.alarm).toBe(null);
});

test("each update moves the timeout, and waiting has none", async () => {
	const { fake, push, state } = open();
	await push({ state: "working" });
	at(20_000);
	await push({ state: "working" });
	at(30_000);
	await fake.ring();
	expect(await state()).toBe("working");
	at(50_000);
	await fake.ring();
	expect(await state()).toBe("idle");
	await push({ state: "working" });
	await push({ state: "waiting" });
	at(500_000);
	await fake.ring();
	expect(await state()).toBe("waiting");
});

test("a timed line survives eviction and releases at its own deadline", async () => {
	const { fake, call, state, sent } = open();
	await call("/api/speak", { expectAudio: false, releaseAfterMs: 500 });
	await fake.sleep();
	at(499);
	expect(await fake.ring()).toBe(false);
	expect(await state()).toBe("speaking");
	at(500);
	expect(await fake.ring()).toBe(true);
	expect(await state()).toBe("idle");
	await fake.sleep();
	expect(fake.alarm).toBeNull();
	expect(sent.filter(m => m.state === "idle")).toHaveLength(1);
});

test("a replacement's later expiry wins after an early alarm and another eviction", async () => {
	const { fake, call, state } = open();
	await call("/api/speak", { expectAudio: false, releaseAfterMs: 500 });
	at(100);
	await call("/api/speak", { expectAudio: false, releaseAfterMs: 5000 });
	await fake.sleep();
	at(500);
	await fake.ring();
	expect(await state()).toBe("speaking");
	await fake.sleep();
	at(5100);
	await fake.ring();
	expect(await state()).toBe("idle");
});

test("a socket superseding a timed line can leave and put the room to sleep", async () => {
	const { fake, call, agent, agents, state } = open();
	await call("/api/speak", { expectAudio: false, releaseAfterMs: 500 });
	agents.push(agent);
	await fake.room.webSocketMessage(agent as never, JSON.stringify({ state: "speaking" }));
	await fake.room.webSocketClose(agent as never, 1000);
	agents.length = 0;
	await fake.sleep();
	at(500);
	await fake.ring();
	expect(await state()).toBe("speaking");
	at(5000);
	await fake.ring();
	expect(await state()).toBe("sleeping");
});

/** Silent 8 kHz, 8-bit WAV, including Base64 padding for short chunks. */
function clip(ms: number) {
	const size = ms * 8;
	const wav = Buffer.alloc(44 + size, 128);
	wav.write("RIFF", 0); wav.writeUInt32LE(36 + size, 4); wav.write("WAVEfmt ", 8);
	wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
	wav.write("data", 36); wav.writeUInt32LE(size, 40);
	return wav.toString("base64");
}

test("short voice clips and the draining deadline survive separate evictions", async () => {
	const { fake, call, state } = open();
	const { seq } = await call("/api/speak", { expectAudio: true, releaseAfterMs: 5000 });
	await call("/api/audio", { data: clip(100), seq });
	await fake.sleep();
	at(50);
	await call("/api/audio", { data: clip(100), seq });
	await fake.sleep();
	await call("/api/audio-done", { seq });
	await fake.sleep();
	at(199);
	expect(await fake.ring()).toBe(false);
	expect(await state()).toBe("speaking");
	at(200);
	expect(await fake.ring()).toBe(true);
	expect(await state()).toBe("idle");
	expect(fake.alarm).toBeNull();
});

test("missing audio and missing audio-done both have bounded fallbacks", async () => {
	const { fake, call, state } = open();
	await call("/api/speak", { expectAudio: true, releaseAfterMs: 5000 });
	await fake.sleep();
	at(5000);
	await fake.ring();
	expect(await state()).toBe("idle");
	const { seq } = await call("/api/speak", { expectAudio: true, releaseAfterMs: 5000 });
	await call("/api/audio", { data: clip(6000), seq });
	await fake.sleep();
	at(10_000);
	await fake.ring();
	expect(await state()).toBe("speaking");
	at(11_000);
	await fake.ring();
	expect(await state()).toBe("speaking");
	at(16_000);
	await fake.ring();
	expect(await state()).toBe("idle");
});

test("a draining voice cannot settle a replacement after sleep", async () => {
	const { fake, call, push, state } = open();
	const { seq } = await call("/api/speak", { expectAudio: true, releaseAfterMs: 5000 });
	await call("/api/audio", { data: clip(100), seq });
	await call("/api/audio-done", { seq });
	at(20);
	await push({ state: "speaking" });
	await fake.sleep();
	at(100);
	await fake.ring();
	await call("/api/audio-done", { seq });
	expect(await state()).toBe("speaking");
});

test("speech keeps its time through a sleep", async () => {
	const { fake, call, state } = open();
	const { seq } = await call("/api/speak", { text: "A long line" });
	await call("/api/audio", { data: clip(40_000), seq });
	await fake.sleep();
	at(35_000);
	await call("/api/state", { amplitude: 0.5 });
	at(69_000);
	await fake.ring();
	expect(await state()).toBe("speaking");
	at(71_000);
	await fake.ring();
	expect(await state()).toBe("idle");
	expect((await call("/api/audio-done", {})).seq).toBe(seq);
});

test("a face sleeps soon after its last agent leaves, and stays asleep", async () => {
	const { fake, agent, agents, state, sent } = open();
	agents.push(agent);
	await fake.room.webSocketMessage(agent as never, JSON.stringify({ state: "working" }));
	// Cloudflare may still list the socket that is closing.
	await fake.room.webSocketClose(agent as never, 1000, "", true);
	agents.length = 0;
	await fake.sleep();
	at(5_000);
	await fake.ring();
	expect(await state()).toBe("sleeping");
	expect(sent.at(-1)).toMatchObject({ state: "sleeping" });
	at(60_000);
	await fake.ring();
	expect(await state()).toBe("sleeping");
});

test("an agent that comes straight back does not put the face to sleep", async () => {
	const { fake, agent, agents, state } = open();
	agents.push(agent);
	await fake.room.webSocketMessage(agent as never, JSON.stringify({ state: "working" }));
	await fake.room.webSocketClose(agent as never, 1000, "", true);
	agents[0] = { ...agent };
	at(5_000);
	await fake.ring();
	expect(await state()).toBe("working");
});

test("an open page's pings are answered without waking the room", () => {
	const { fake } = open();
	// Exactly what <agent-face> sends; Cloudflare compares the text.
	expect(fake.autoResponse).toMatchObject({ request: JSON.stringify({ type: "ping" }), response: JSON.stringify({ type: "pong" }) });
});

test("lip movement and repeated updates do not each cost a write", async () => {
	const { fake, push } = open();
	await push({ state: "speaking" });
	const { writes, alarms } = fake.counts;
	for (let i = 1; i <= 100; i++) {
		at(i * 33);
		await push({ amplitude: i / 100, lookAt: { x: i / 100, y: 0 } });
	}
	expect(fake.counts.writes - writes).toBeLessThanOrEqual(4);
	expect(fake.counts.alarms - alarms).toBe(0);
});

test("a room does not wake with its mouth or eyes stuck mid-movement", async () => {
	const { fake, push, call } = open();
	await push({ state: "waiting", amplitude: 0.84, lookAt: { x: 1, y: -1 } });
	at(300);
	await push({ amplitude: 0, lookAt: { x: 0, y: 0 } });
	await fake.sleep();
	expect(await call("/api/state")).toMatchObject({ state: "waiting", amplitude: 0, lookAt: { x: 0, y: 0 } });
});

for (const [order, httpAt, closeAt] of [["after", 3_200, 1_000], ["before", 1_000, 3_200]] as const) {
	test(`HTTP control that starts ${order} an old socket closes keeps the face awake`, async () => {
		const { fake, agent, agents, push, state } = open();
		agents.push(agent);
		await fake.room.webSocketMessage(agent as never, JSON.stringify({ state: "working" }));
		const steps = [
			[httpAt, () => push({ state: "waiting" })],
			[closeAt, async () => { agents.length = 0; await fake.room.webSocketClose(agent as never, 1006); }],
		] as const;
		for (const [ms, step] of [...steps].sort((a, b) => a[0] - b[0])) { at(ms); await step(); await fake.sleep(); }
		at(60_000);
		await fake.ring();
		expect(await state()).toBe("waiting");
	});
}

test("releasing a name leaves a fresh face that its old agent cannot put to sleep", async () => {
	const { fake, agent, agents, call, state } = open();
	expect(await call("/internal/claim", { username: "milo" })).toMatchObject({ ok: true });
	agents.push(agent);
	await fake.room.webSocketMessage(agent as never, JSON.stringify({ state: "working" }));
	await fake.fetch(new Request("https://face.test/internal/record", { method: "POST", body: JSON.stringify({ action: "release", username: "milo", actor: { kind: "admin" } }) }));
	agents.length = 0;
	await fake.room.webSocketClose(agent as never, 4001);
	at(60_000);
	await fake.ring();
	expect(await state()).toBe("idle");
});

test("saved looks broadcast without private settings, and a timed appearance survives sleep", async () => {
	const sent: any[] = [];
	const record = { username: "milo", face: "default", apiKey: "test-key", config: { private: "hidden" } };
	const fake = fakeRoom({ FACE_REGISTRY: { put: async () => {} } },
		{ viewer: [{ send: (s: string) => sent.push(JSON.parse(s)) }] }, { claim: record });
	const post = (path: string, body: unknown) => fake.fetch(new Request("https://face.test" + path, {
		method: "POST", headers: { Authorization: "Bearer test-key", "X-Face-Username": "milo" }, body: JSON.stringify(body),
	}));
	const save = (face: string) => post("/internal/record", {
		action: "configure", username: "milo", actor: { kind: "key", key: "test-key" }, updates: { face },
	});
	expect((await save("classic")).status).toBe(200);
	expect(sent).toEqual([{ type: "appearance", pack: "classic" }]);
	const transition = { style: "trace", ms: 650 };
	const hold = (pack: string, holdSeconds: number) => post("/api/state", { type: "appearance", pack, holdSeconds, transition });
	expect((await hold("not-real", 10)).status).toBe(400);
	expect((await hold("owl", -1)).status).toBe(400);
	expect((await hold("owl", 10)).status).toBe(200);
	expect(sent.at(-1)).toEqual({ type: "appearance", pack: "owl", holdSeconds: 10, transition });
	expect((await post("/api/state", { type: "appearance", pack: "robot", holdSeconds: 2, transition: {} })).status).toBe(400);
	await fake.sleep();
	at(4000);
	expect(await fake.room.viewerAppearance()).toMatchObject({ pack: "owl", holdSeconds: 6, transition });
	await save("zen");
	expect(sent.at(-1).pack).toBe("owl");
	at(10000);
	expect(await fake.ring()).toBe(true);
	expect(sent.at(-1)).toEqual({ type: "appearance", pack: "zen", transition });
	expect(await fake.room.viewerAppearance()).toEqual({ type: "appearance", pack: "zen" });
});

test("resting clears the whole mood, not only the main emotion", async () => {
	const mood = { emotion: "happy", emotionSecondary: "sad", emotionBlend: 0.8, intensity: 0.3 };
	const rested = { emotion: "neutral", emotionSecondary: "neutral", emotionBlend: 0, intensity: 1 };
	const idle = open();
	await idle.push({ state: "working", ...mood });
	at(31_000);
	await idle.fake.ring();
	expect(idle.sent.at(-1)).toMatchObject({ state: "idle", ...rested });
	await idle.fake.sleep();
	expect(await idle.call("/api/state")).toMatchObject({ state: "idle", ...rested });
});
