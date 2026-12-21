import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { FaceRoomEnv } from "../src/durable-object.js";
import { fakeRoom } from "./fake-cloudflare.js";

// One conversation, run against the loopback Bun server and the edge relay.
interface Relay {
	post(path: string, body: unknown, type?: string): Promise<Response>;
	messages(): Promise<any[]>;
	reconnect(): Promise<void>;
	wait(ms: number): Promise<void>;
}

let gatewayMode = "ok";
const gateway = Bun.serve({
	hostname: "127.0.0.1", port: 0,
	async fetch() {
		if (gatewayMode === "reject") return Response.json({ error: "bad token" }, { status: 401 });
		if (gatewayMode === "empty") return new Response("");
		if (gatewayMode === "slow") await Bun.sleep(1500);
		return Response.json({ ok: true, id: "m1" });
	},
});
const gatewayUrl = `http://127.0.0.1:${gateway.port}`;

function edge(env: FaceRoomEnv = { OPENCLAW_GATEWAY_URL: gatewayUrl }): Relay {
	const sent: any[] = [];
	const viewers = [{ send: (message: string) => sent.push(JSON.parse(message)) }];
	// An agent using a private server's shared key, as the worker forwards it.
	// An owner who shares captions and voice, as the self-hosted relay does on this computer.
	const claim = { username: "alice", apiKey: "own-key", face: "default", createdAt: "now", config: { captions: true, voice: true } };
	const room = fakeRoom({ FACE_API_KEY: "test-key", ...env }, { viewer: viewers }, { claim, recordOwned: true });
	return {
		post: (path, body, type = "application/json") => room.fetch(new Request(`https://face.test${path}`, {
			method: "POST", headers: { "Content-Type": type, Authorization: "Bearer test-key", "X-Face-Username": "alice" }, body: type === "application/json" ? JSON.stringify(body) : body as BodyInit,
		})),
		messages: async () => sent,
		async wait(ms) { await Bun.sleep(ms); await room.ring(); },
		async reconnect() {
			viewers.length = sent.length = 0;
			await room.sleep();
			viewers.push({ send: message => sent.push(JSON.parse(message)) });
		},
	};
}

let server: typeof import("@agentface/server").server;
let base = "";
let socket: WebSocket;
const bunMessages: any[] = [];
beforeAll(async () => {
	// Exercise loopback defaults and keep operator settings out of the test relay.
	const settings = {
		FACE_HOST: "127.0.0.1", FACE_PORT: "0", FACE_SETTINGS_DB: ":memory:", FACE_RATE_LIMIT: "1000",
		FACE_CHAT_TIMEOUT: "400", FACE_IDLE_TIMEOUT: "300", OPENCLAW_GATEWAY_URL: gatewayUrl,
	};
	const previous = Object.entries(process.env).filter(([key]) => /^(FACE|OPENCLAW)_/.test(key));
	try {
		for (const [key] of previous) delete process.env[key];
		Object.assign(process.env, settings);
		({ server } = await import("@agentface/server"));
	} finally {
		for (const key of Object.keys(settings)) delete process.env[key];
		for (const [key, value] of previous) process.env[key] = value;
	}
	base = `http://127.0.0.1:${server.port}`;
	await connectViewer();
});
async function connectViewer() {
	socket?.close();
	bunMessages.length = 0;
	const viewer = new WebSocket(`ws://127.0.0.1:${server.port}/ws/viewer`);
	socket = viewer;
	await new Promise<void>((resolve, reject) => {
		viewer.onmessage = event => {
			if (socket !== viewer) return;
			const frame = JSON.parse(event.data);
			bunMessages.push(frame);
			if (frame.type === "state") resolve();
		};
		viewer.onerror = () => reject(new Error("Viewer could not connect to the test server"));
	});
}
afterAll(() => {
	socket?.close();
	server?.stop(true);
	gateway.stop(true);
});
function selfHosted(): Relay {
	bunMessages.length = 0;
	return {
		post: (path, body, type = "application/json") => fetch(base + path, {
			method: "POST", headers: { "Content-Type": type }, body: type === "application/json" ? JSON.stringify(body) : body as BodyInit,
		}),
		messages: async () => { await Bun.sleep(40); return bunMessages; },
		async wait(ms) { await Bun.sleep(ms); },
		reconnect: connectViewer,
	};
}

/** A silent 8 kHz, 8-bit WAV. */
function wav(ms: number): Uint8Array {
	const data = ms * 8;
	const bytes = new Uint8Array(44 + data).fill(128, 44);
	const view = new DataView(bytes.buffer);
	const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
	text(0, "RIFF"); view.setUint32(4, 36 + data, true); text(8, "WAVEfmt ");
	view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
	view.setUint32(24, 8000, true); view.setUint32(28, 8000, true);
	view.setUint16(32, 1, true); view.setUint16(34, 8, true); text(36, "data"); view.setUint32(40, data, true);
	return bytes;
}

const spec = await Bun.file(new URL("../../../protocol/v1/spec.md", import.meta.url)).text();
function example(heading: string) {
	const block = spec.split(`## ${heading}\n`)[1].match(/```json\n([\s\S]*?)\n```/);
	if (!block) throw new Error(`Missing protocol example: ${heading}`);
	return JSON.parse(block[1]);
}

for (const [name, open] of [["self-hosted", selfHosted], ["edge", edge]] as const) {
	describe(name, () => {
		test("the published state example reaches a viewer and does not repeat its text", async () => {
			const relay = open();
			const pose = example("State Message");
			expect((await relay.post("/api/state", pose)).ok).toBe(true);
			expect((await relay.post("/api/state", { lookAt: { x: 0 } })).ok).toBe(true);
			const frames = (await relay.messages()).filter(m => m.type === "state");
			expect(frames[0]).toMatchObject(pose);
			expect(frames[1]).toMatchObject({ ...pose, text: null, detail: null, lookAt: { x: 0, y: pose.lookAt.y } });
			await relay.post("/api/state", { type: "reset" });
			await relay.messages();
		});
		test("a timed line releases once, even after a gaze update", async () => {
			const relay = open();
			await relay.post("/api/speak", { text: "Solo", expectAudio: false, releaseAfterMs: 80 });
			await relay.post("/api/state", { lookAt: { x: 0.4 }, emotion: "happy" });
			await relay.wait(140);
			const frames = (await relay.messages()).filter(m => m.type === "state");
			expect(frames.map(m => m.state)).toEqual(["speaking", "speaking", "idle"]);
			expect(frames.at(-1).lookAt.x).toBe(0.4);
			expect(frames.at(-1).emotion).toBe("happy");
			expect(frames[0]).not.toHaveProperty("releaseAfterMs");
		});

		test("a new line starts with a closed mouth unless it sets one", async () => {
			const relay = open();
			await relay.post("/api/state", { state: "speaking", amplitude: 0.6 });
			await relay.post("/api/speak", { text: "Next", expectAudio: false });
			await relay.post("/api/speak", { text: "Shaped", expectAudio: false, amplitude: 0.3 });
			expect((await relay.messages()).filter(m => m.type === "state").map(m => m.amplitude)).toEqual([0.6, 0, 0.3]);
			await relay.post("/api/state", { type: "reset" });
			await relay.messages();
		});

		test("a typo is named, and only an update with nothing usable is refused", async () => {
			const relay = open();
			const mixed = await relay.post("/api/state", { state: "thinking", mood: "happy" });
			expect(mixed.status).toBe(200);
			expect(await mixed.json()).toMatchObject({ ok: true, ignored: ["mood"], state: { state: "thinking" } });
			const useless = await relay.post("/api/state", { state: "talking" });
			expect(useless.status).toBe(400);
			expect(await useless.json()).toEqual({ error: "Nothing the face can use", ignored: ["state"] });
			const line = await relay.post("/api/speak", { text: "Hi", mood: "happy", expectAudio: false, releaseAfterMs: 60_000 });
			expect(line.status).toBe(200);
			expect(await line.json()).toMatchObject({ ok: true, ignored: ["releaseAfterMs", "mood"] });
			const clean = await (await relay.post("/api/speak", { text: "Hi", expectAudio: false, releaseAfterMs: 80 })).json();
			expect(clean).not.toHaveProperty("ignored");
			expect((await relay.messages()).filter(m => m.type === "state").map(m => m.state)).toEqual(["thinking", "speaking", "speaking"]);
			await relay.post("/api/state", { type: "reset" });
			await relay.messages();
		});

		test("a finished line keeps its whole mood", async () => {
			const relay = open();
			const mood = { emotion: "sad", emotionSecondary: "surprised", emotionBlend: 0.6, intensity: 0.4 };
			await relay.post("/api/speak", { text: "Oh no", expectAudio: false, releaseAfterMs: 80, ...mood });
			await relay.wait(140);
			expect((await relay.messages()).filter(m => m.type === "state").at(-1)).toMatchObject({ state: "idle", ...mood });
			await relay.post("/api/state", { type: "reset" });
			await relay.messages();
		});

		for (const [label, path, body] of [
			["new line", "/api/speak", { text: "B", expectAudio: false, releaseAfterMs: 5000 }],
			["working", "/api/state", { state: "working" }],
			["same pose", "/api/state", { state: "speaking" }],
		] as const) {
			test(`a timed line cannot release a later writer: ${label}`, async () => {
				const relay = open();
				await relay.post("/api/speak", { text: "A", expectAudio: false, releaseAfterMs: 80 });
				await relay.post(path, body);
				await relay.wait(140);
				const states = (await relay.messages()).filter(m => m.type === "state").map(m => m.state);
				expect(states).toEqual(["speaking", label === "working" ? "working" : "speaking"]);
			});
		}

		test("voice release waits for both queued WAVs and fires just once", async () => {
			const relay = open();
			const { seq } = await (await relay.post("/api/speak", { expectAudio: true, releaseAfterMs: 5000 })).json() as { seq: number };
			await relay.post("/api/audio", { seq, data: Buffer.from(wav(180)).toString("base64") });
			await relay.post("/api/audio", wav(180), "audio/wav");
			await relay.post("/api/audio-done", { seq });
			await relay.wait(210);
			expect((await relay.messages()).filter(m => m.type === "state").at(-1).state).toBe("speaking");
			await relay.wait(210);
			await relay.post("/api/audio-done", { seq });
			expect((await relay.messages()).filter(m => m.type === "state").map(m => m.state)).toEqual(["speaking", "idle"]);
		});

		test("late voice completion releases now, but an older or missing sequence cannot", async () => {
			const relay = open();
			const voice = { expectAudio: true, releaseAfterMs: 5000 };
			const first = await (await relay.post("/api/speak", voice)).json() as { seq: number };
			const { seq } = await (await relay.post("/api/speak", voice)).json() as { seq: number };
			await relay.post("/api/audio", wav(40), "audio/wav");
			await relay.wait(80);
			for (const body of [{ seq: first.seq }, {}, { seq: "invalid" }]) await relay.post("/api/audio-done", body);
			await relay.wait(20);
			expect((await relay.messages()).some(m => m.state === "idle")).toBe(false);
			await relay.post("/api/audio-done", { seq });
			expect((await relay.messages()).filter(m => m.type === "state").at(-1).state).toBe("idle");
		});

		for (const state of ["working", "speaking"]) {
			test(`audio-done cannot release a newer ${state} command on the same sequence`, async () => {
				const relay = open();
				const { seq } = await (await relay.post("/api/speak", { expectAudio: true, releaseAfterMs: 5000 })).json() as { seq: number };
				await relay.post("/api/audio", wav(60), "audio/wav");
				await relay.post("/api/state", { state });
				await relay.post("/api/audio-done", { seq });
				await relay.wait(100);
				expect((await relay.messages()).filter(m => m.type === "state").map(m => m.state)).toEqual(["speaking", state]);
			});
		}

		test("ordinary audio-done never opts a line into release", async () => {
			const relay = open();
			const { seq } = await (await relay.post("/api/speak", { expectAudio: true })).json() as { seq: number };
			await relay.post("/api/audio", wav(40), "audio/wav");
			await relay.post("/api/audio-done", { seq });
			await relay.wait(80);
			expect((await relay.messages()).filter(m => m.type === "state").map(m => m.state)).toEqual(["speaking"]);
		});

		test("only a valid timed appearance reaches viewers", async () => {
			const relay = open();
			const change = example("Live appearance");
			expect((await relay.post("/api/state", { ...change, pack: "unknown" })).status).toBe(400);
			expect((await relay.post("/api/state", change)).ok).toBe(true);
			expect((await relay.messages()).filter(m => m.type === "appearance")).toEqual([change]);
		});

		test("the relay forwards one style choice, not a pose field or a new default", async () => {
			const relay = open();
			const plain = { type: "appearance", pack: "owl", holdSeconds: 5 };
			const blend = { ...plain, transition: { style: "blend", ms: 450 } };
			expect((await relay.post("/api/state", blend)).ok).toBe(true);
			for (const transition of [{ style: "unknown" }, { style: "trace", ms: 2001 }, "cut"]) {
				const rejected = await relay.post("/api/state", { ...plain, transition });
				expect(rejected.status).toBe(400);
			}
			expect((await relay.post("/api/state", plain)).ok).toBe(true);
			expect((await relay.messages()).filter(m => m.type === "appearance")).toEqual([blend, plain]);
		});

		test("sequences rise past the clock, so viewers survive a restart", async () => {
			const relay = open();
			const before = Date.now();
			const first = await (await relay.post("/api/speak", { text: "One" })).json() as { seq: number };
			const second = await (await relay.post("/api/speak", { text: "Two" })).json() as { seq: number };
			expect(first.seq).toBeGreaterThanOrEqual(before);
			expect(second.seq).toBeGreaterThan(first.seq);
			expect((await relay.messages()).filter(m => m.type === "audio-seq").map(m => m.seq)).toEqual([first.seq, second.seq]);
		});

		test("each sequence precedes its own text, including text-only interruptions", async () => {
			const relay = open();
			const speak = async (text: string, expectAudio: boolean) =>
				(await (await relay.post("/api/speak", { text, expectAudio })).json() as { seq: number }).seq;
			const a = await speak("A", true);
			const b = await speak("B", false);
			const frames = (await relay.messages()).filter(m => m.type === "audio-seq" || m.text);
			expect(frames).toMatchObject([
				{ type: "audio-seq", seq: a, expectAudio: true }, { type: "state", text: "A" },
				{ type: "audio-seq", seq: b, expectAudio: false }, { type: "state", text: "B" },
			]);
		});

		test("text is sent once and not repeated by later updates", async () => {
			const relay = open();
			await relay.post("/api/speak", { text: "Only once", detail: "note", expectAudio: false });
			await relay.post("/api/state", { amplitude: 0.5 });
			const states = (await relay.messages()).filter(m => m.type === "state");
			expect(states.map(m => m.text)).toEqual(["Only once", null]);
			expect(states.map(m => m.detail)).toEqual(["note", null]);
		});

		test("a rejoining viewer hears only current chunks, including unsequenced JSON and raw WAV", async () => {
			const relay = open();
			const speak = async () => (await (await relay.post("/api/speak", {})).json() as { seq: number }).seq;
			const first = await speak();
			const second = await speak();
			await relay.reconnect();
			const data = Buffer.from(wav(50)).toString("base64");
			for (const body of [{ data, seq: first }, { data, seq: second }, { data }]) {
				expect((await relay.post("/api/audio", body)).ok).toBe(true);
			}
			expect((await relay.post("/api/audio", wav(50), "audio/wav")).ok).toBe(true);
			const chunks = (await relay.messages()).filter(m => m.type === "audio" || m.type === "audio-level");
			expect(chunks.map(m => [m.type, m.seq])).toEqual(Array(3).fill(["audio", second]));
		});

		test("a late audio-done names the line it belongs to", async () => {
			const relay = open();
			const first = await (await relay.post("/api/speak", { text: "One" })).json() as { seq: number };
			await relay.post("/api/speak", { text: "Two" });
			await relay.post("/api/audio-done", { seq: first.seq });
			expect((await relay.messages()).find(m => m.type === "audio-done").seq).toBe(first.seq);
		});

		test("relays large binary audio intact and rejects oversized or malformed audio", async () => {
			const relay = open();
			const clip = wav(40_000);
			expect((await relay.post("/api/audio", clip, "audio/wav")).status).toBe(200);
			const relayed = (await relay.messages()).find(m => m.type === "audio");
			expect(Buffer.from(relayed.data, "base64").equals(Buffer.from(clip))).toBe(true);
			expect((await relay.post("/api/audio", new Uint8Array(1024 * 1024 + 1), "audio/wav")).status).toBe(413);
			expect((await relay.post("/api/audio", { data: 5 })).status).toBe(400);
		});

		test("chat reports gateway failures instead of success", async () => {
			const relay = open();
			const chat = async (mode: string, body: unknown = { message: "hello" }) => {
				gatewayMode = mode;
				const res = await relay.post("/api/chat", body);
				return [res.status, await res.json()];
			};
			expect(await chat("ok")).toEqual([200, { ok: true, id: "m1" }]);
			expect(await chat("empty")).toEqual([200, { ok: true }]);
			expect(await chat("reject")).toEqual([502, { error: "Gateway returned 401", gatewayStatus: 401 }]);
			expect((await chat("ok", { message: 5 }))[0]).toBe(400);
			expect((await chat("ok", null))[0]).toBe(400);
			expect((await chat("ok", { message: "x".repeat(4001) }))[0]).toBe(413);
		});
	});
}

test("a timed HTTP line cannot release a Bun socket's speaking pose after it leaves", async () => {
	const relay = selfHosted();
	const agent = new WebSocket(`${base.replace("http:", "ws:")}/ws/agent`);
	await new Promise<void>(resolve => { agent.onopen = () => resolve(); });
	await relay.post("/api/speak", { expectAudio: false, releaseAfterMs: 80 });
	agent.send(JSON.stringify({ state: "speaking", emotion: "happy" }));
	await new Promise<void>(resolve => { agent.onclose = () => resolve(); agent.close(); });
	await relay.wait(140);
	expect((await relay.messages()).filter(m => m.type === "state").at(-1)).toMatchObject({ state: "speaking", emotion: "happy" });
});

test("self-hosted chat stops waiting for a silent gateway", async () => {
	gatewayMode = "slow";
	expect((await selfHosted().post("/api/chat", { message: "hello" })).status).toBe(504);
});

test("the idle timeout waits for audio to finish, and never ends waiting", async () => {
	const relay = selfHosted();
	const state = async () => (await (await fetch(`${base}/api/state`)).json() as { state: string }).state;
	await relay.post("/api/speak", { text: "Long line" });
	await relay.post("/api/audio", wav(900), "audio/wav");
	await Bun.sleep(600);
	expect(await state()).toBe("speaking");
	await Bun.sleep(900);
	expect(await state()).toBe("idle");
	await relay.post("/api/state", { state: "waiting" });
	await Bun.sleep(500);
	expect(await state()).toBe("waiting");
});

test("a joining Bun viewer receives the hold and returns to the saved character", async () => {
	const saved = await fetch(`${base}/api/config`, { method: "PUT", body: JSON.stringify({ face: "classic" }) });
	expect(saved.ok).toBe(true);
	const transition = { style: "trace", ms: 850 };
	const change = { type: "appearance", pack: "owl", holdSeconds: 1, transition };
	expect((await selfHosted().post("/api/state", change)).ok).toBe(true);
	const viewer = new WebSocket(`${base.replace("http:", "ws:")}/ws/viewer`);
	const seen: unknown[] = [];
	try {
		viewer.onmessage = event => {
			const msg = JSON.parse(event.data);
			if (msg.type === "appearance") seen.push(msg);
		};
		for (let i = 0; i < 60 && seen.length < 2; i++) await Bun.sleep(50);
		expect(seen).toEqual([change, { type: "appearance", pack: "classic", transition }]);
	} finally {
		viewer.close();
	}
});

test("timing out to idle clears the second emotion, blend and strength too", async () => {
	const relay = selfHosted();
	await relay.post("/api/state", { state: "working", emotion: "neutral", emotionSecondary: "sad", emotionBlend: 0.8, intensity: 0.3 });
	await relay.wait(400);
	expect((await relay.messages()).filter(m => m.type === "state").at(-1)).toMatchObject({
		state: "idle", emotion: "neutral", emotionSecondary: "neutral", emotionBlend: 0, intensity: 1,
	});
});

test("both agent sockets send a timed transition only to viewers and reject invalid choices", async () => {
	const relay = selfHosted();
	const agent = new WebSocket(`${base.replace("http:", "ws:")}/ws/agent`);
	const heard: unknown[] = [];
	const hosted: unknown[] = [];
	const viewed: { type: string }[] = [];
	const socket = { send: (m: string) => hosted.push(JSON.parse(m)) };
	const { room } = fakeRoom({ FACE_API_KEY: "test-key" }, {
		agent: [socket], viewer: [{ send: (m: string) => viewed.push(JSON.parse(m)) }],
	});
	agent.onmessage = event => heard.push(JSON.parse(event.data));
	try {
		await new Promise<void>(resolve => { agent.onopen = () => resolve(); });
		const change = { type: "appearance", pack: "frog", holdSeconds: 2, transition: { style: "trace", ms: 625 } };
		for (const body of [change, { ...change, transition: { style: "spin" } }]) {
			const message = JSON.stringify(body);
			agent.send(message);
			await room.webSocketMessage(socket as unknown as WebSocket, message);
		}
		expect((await relay.messages()).filter(m => m.type === "appearance")).toEqual([change]);
		expect(viewed.filter(m => m.type === "appearance")).toEqual([change]);
		expect(heard).toEqual([{ type: "error", message: "Invalid appearance" }]);
		expect(hosted).toEqual(heard);
	} finally {
		await new Promise<void>(resolve => { agent.onclose = () => resolve(); agent.close(); });
	}
});

test("a socket sender is told which fields were ignored", async () => {
	const agent = new WebSocket(`${base.replace("http:", "ws:")}/ws/agent`);
	const heard: unknown[] = [];
	agent.onmessage = event => { heard.push(JSON.parse(event.data)); };
	await new Promise<void>(resolve => { agent.onopen = () => resolve(); });
	agent.send(JSON.stringify({ state: "listening" }));
	agent.send(JSON.stringify({ state: "listening", mood: "happy" }));
	agent.send(JSON.stringify({ state: "talking" }));
	await Bun.sleep(60);
	const hosted: unknown[] = [];
	const socket = { send: (message: string) => { hosted.push(JSON.parse(message)); } };
	const { room } = fakeRoom({ FACE_API_KEY: "test-key" }, { agent: [socket] });
	const receive = (update: unknown) => room.webSocketMessage(socket as unknown as WebSocket, JSON.stringify(update));
	await receive({ state: "listening" });
	await receive({ state: "listening", mood: "happy" });
	await receive({ state: "talking" });
	const expected = [
		{ type: "error", message: "Ignored: mood", ignored: ["mood"] },
		{ type: "error", message: "Ignored: state", ignored: ["state"] },
	];
	expect(heard).toEqual(expected);
	expect(hosted).toEqual(expected);
	await new Promise<void>(resolve => { agent.onclose = () => resolve(); agent.close(); });
	await selfHosted().post("/api/state", { type: "reset" });
});
