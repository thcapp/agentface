import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Runs the published entry point over stdio against a stand-in face server.
let calls: { path: string; body: any }[] = [];
let state = "idle";
const face = Bun.serve({
	hostname: "127.0.0.1", port: 0,
	async fetch(request) {
		const path = new URL(request.url).pathname;
		if (request.method === "GET") {
			calls.push({ path, body: null });
			return Response.json({ state });
		}
		const body = await request.json() as any;
		calls.push({ path, body });
		if (path === "/api/speak") state = "speaking";
		else if (body.state) state = body.state;
		return Response.json({ ok: true, seq: 1 });
	},
});
const client = new Client({ name: "test", version: "1" });
beforeAll(() => client.connect(new StdioClientTransport({
	command: "bun", args: [`${import.meta.dir}/../src/index.ts`],
	env: { ...process.env as Record<string, string>, FACE_URL: `http://127.0.0.1:${face.port}`, FACE_API_KEY: "" },
})));
afterAll(async () => { await client.close(); face.stop(true); });
beforeEach(() => { calls = []; state = "idle"; });
const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

test("gaze uses the protocol's direction: positive y looks down", async () => {
	const { tools } = await client.listTools();
	const look = tools.find(t => t.name === "set_face_look")!;
	expect((look.inputSchema.properties as any).y.description).toContain("1 down");
	await call("set_face_look", { x: 0, y: 1 });
	expect(calls[0]).toEqual({ path: "/api/state", body: { lookAt: { x: 0, y: 1 } } });
});

for (const name of ["face_emote", "set_face_state"]) {
	test(`${name} replaces the entire previous mood when given a primary emotion`, async () => {
		const base = name === "set_face_state" ? { state: "thinking" } : {};
		const mixed = { ...base, emotion: "playful", emotionSecondary: "happy", emotionBlend: 1, intensity: 0 };
		await call(name, mixed);
		await call(name, { ...base, emotion: "concerned" });
		expect(calls[0].body).toEqual(mixed);
		expect(calls[1].body).toEqual({
			...base, emotion: "concerned", emotionSecondary: "neutral", emotionBlend: 0, intensity: 1,
		});
	});
}

test("state changes without a new primary keep partial mood patches partial", async () => {
	await call("set_face_state", { state: "thinking" });
	await call("set_face_state", { state: "working", emotionBlend: 0.2, intensity: 0 });
	expect(calls.map(c => c.body)).toEqual([
		{ state: "thinking" }, { state: "working", emotionBlend: 0.2, intensity: 0 },
	]);
});

test("face_speak delegates expiry without polling or writing idle over another speaker", async () => {
	await call("face_speak", { text: "Hello", duration: 500 });
	await Bun.sleep(800);
	expect(calls).toEqual([{ path: "/api/speak", body: {
		text: "Hello", textDuration: 500, expectAudio: false, releaseAfterMs: 500,
	} }]);
});

test("face_speak does not interrupt what the face does next", async () => {
	await call("face_speak", { text: "Hello", duration: 500 });
	await call("set_face_state", { state: "working" });
	await Bun.sleep(800);
	expect(calls.at(-1)!.body.state).toBe("working");
});
