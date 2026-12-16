import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../src/index.js";

const realFetch = globalThis.fetch;
type Call = { path: string; body: any };
let calls: Call[] = [];
let host = 0; // Each plugin gets its own address, so leftover timers cannot leak between tests.
let answer: (call: Call) => Response | Promise<Response>;

beforeEach(() => {
	calls = [];
	answer = () => Response.json({ ok: true, seq: 7 });
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		if (new URL(url).hostname.endsWith(".face") && new URL(url).hostname !== `${host}.face`) return Response.json({});
		const call = { path: new URL(url).pathname, body: JSON.parse(init.body as string) };
		calls.push(call);
		return answer(call);
	}) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

function start(config: Record<string, unknown> = {}, target = plugin) {
	config = { face_url: `http://${++host}.face`, ...config };
	const handlers: Record<string, (event: unknown, ctx?: unknown) => Promise<void>> = {};
	target.register({ config: { plugins: { entries: { openface: { config } } } }, on: (name: string, fn: never) => { handlers[name] = fn; } });
	return (name: string, event: unknown = {}, ctx?: unknown) => handlers[name](event, ctx);
}
const reply = (content: string) => ({ messages: [{ role: "assistant", content }] });
const spoken = () => calls.filter(c => c.path === "/api/speak").map(c => c.body.text);
const states = () => calls.map(c => c.path === "/api/speak" ? "speak" : c.body.state);

for (const text of ["Yes.", "No", "Done.", "There are no errors.", "Your cron job runs at 9."]) {
	test(`speaks "${text}" to a waiting person`, async () => {
		const emit = start();
		await emit("message_received", { text: "?" });
		await emit("before_agent_start");
		await emit("agent_end", reply(text));
		expect(spoken()).toEqual([text]);
	});
}

test("a long answer that mentions operations is spoken even without a known sender", async () => {
	const emit = start();
	const text = "The build ran cleanly and I also moved the cron job to nine, because the backup was still using the disk at eight.";
	await emit("agent_end", reply(text));
	expect(spoken()).toEqual([text]);
});

test("background turns and silent markers stay quiet and end idle", async () => {
	const emit = start();
	await emit("before_agent_start", {}, { trigger: "cron" });
	await emit("agent_end", reply("Nightly report written to disk for review."), { trigger: "cron" });
	await emit("message_received", { text: "hi" });
	await emit("agent_end", reply("NO_REPLY"));
	await Bun.sleep(20);
	expect(spoken()).toEqual([]);
	expect(states().at(-1)).toBe("idle");
});

test("the second turn shows thinking again and is not sent back to idle by the first", async () => {
	const emit = start();
	await emit("before_agent_start");
	await Bun.sleep(15);
	await emit("agent_end", reply("First answer."));
	await emit("before_agent_start");
	await Bun.sleep(5200);
	expect(states()).toEqual(["idle", "thinking", "speak", "thinking"]);
	await emit("session_end");
}, 8000);

test("a retried update never lands after a newer one", async () => {
	let failures = 1;
	answer = (call) => {
		if (call.body.state === "thinking" && failures-- > 0) throw new TypeError("connection refused");
		return Response.json({ ok: true });
	};
	const emit = start();
	await emit("before_agent_start");
	await Bun.sleep(20);
	await emit("before_tool_call", { name: "web_search", input: {} });
	await Bun.sleep(300);
	expect(states()).toEqual(["idle", "thinking", "working"]);
	await emit("session_end");
});

test("a reply is not repeated when the server handled it but refused or answered late", async () => {
	answer = (call) => call.path === "/api/speak" ? new Response("{}", { status: 500 }) : Response.json({ ok: true });
	const emit = start();
	await emit("agent_end", reply("Only once, please."));
	await Bun.sleep(250);
	expect(spoken()).toHaveLength(1);
	expect(states().at(-1)).toBe("idle");
});

test("audio is promised only when there are words to say", async () => {
	const emit = start({ tts_enabled: true });
	await emit("agent_end", reply("👍"));
	expect(calls.find(c => c.path === "/api/speak")?.body.expectAudio).toBe(false);
	expect(calls.some(c => c.path === "/tts/speak")).toBe(false);
	await emit("agent_end", reply("Yes."));
	expect(calls.find(c => c.path === "/tts/speak")?.body).toMatchObject({ text: "Yes.", seq: 7 });
	await emit("session_end");
});

test("the face key goes to local or encrypted TTS servers only", async () => {
	for (const [tts_url, allowed] of [["http://127.0.0.1:9200", true], ["https://tts.example", true], ["http://tts.example", false]] as const) {
		calls = [];
		const emit = start({ tts_enabled: true, tts_url, face_api_key: "test-key" });
		await emit("agent_end", reply("Hello there."));
		expect("faceApiKey" in calls.find(c => c.path === "/tts/speak")!.body).toBe(allowed);
		await emit("session_end");
	}
});

test("the built folder works after being copied away from the repository", async () => {
	const root = join(import.meta.dir, "../../..");
	const built = Bun.spawnSync(["bun", join(root, "scripts/build-plugin.ts")], { cwd: root });
	expect(built.exitCode).toBe(0);
	const copy = join(await mkdtemp(join(tmpdir(), "openface-plugin-")), "openface");
	await cp(join(root, "packages/plugin/dist"), copy, { recursive: true });
	const { main } = await Bun.file(join(copy, "package.json")).json();
	const emit = start({}, (await import(join(copy, main))).default);
	await emit("agent_end", reply("**Standalone** and working."));
	expect(spoken()).toEqual(["Standalone and working."]);
});
