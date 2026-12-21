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
		// Plugins started by earlier tests (in this file or another) may still have timers
		// running; only calls made for this test's own face, or to a TTS server, count.
		const { hostname, pathname } = new URL(url);
		if (hostname !== `${host}.face` && pathname !== "/tts/speak") return Response.json({});
		const call = { path: new URL(url).pathname, body: JSON.parse(init.body as string) };
		calls.push(call);
		return answer(call);
	}) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

function start(config: Record<string, unknown> = {}, target = plugin) {
	// Turn logic is easiest to read from the captions; privacy.test.ts covers the default.
	config = { face_url: `http://${++host}.face`, share_captions: true, ...config };
	const handlers: Record<string, (event: unknown, ctx?: unknown) => Promise<void>> = {};
	target.register({ pluginConfig: config, on: (name: string, fn: never) => { handlers[name] = fn; } });
	return (name: string, event: unknown = {}, ctx?: unknown) => handlers[name](event, ctx);
}
const reply = (content: string) => ({ messages: [{ role: "assistant", content }] });
const spoken = () => calls.filter(c => c.path === "/api/speak").map(c => c.body.text);
const states = () => calls.map(c => c.path === "/api/speak" ? "speak" : c.body.state);

for (const text of ["Yes.", "No", "Done.", "There are no errors.", "Your cron job runs at 9."]) {
	test(`speaks "${text}" to a waiting person`, async () => {
		const emit = start();
		await emit("message_received", { text: "?" });
		await emit("before_agent_run");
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
	await emit("before_agent_run", {}, { trigger: "cron" });
	await emit("agent_end", reply("Nightly report written to disk for review."), { trigger: "cron" });
	await emit("message_received", { text: "hi" });
	await emit("agent_end", reply("NO_REPLY"));
	await Bun.sleep(20);
	expect(spoken()).toEqual([]);
	expect(states().at(-1)).toBe("idle");
});

const earlier = { role: "assistant", content: "An earlier answer." };
const question = { role: "user", content: "What about today?" };
const tool = { role: "assistant", content: [{ type: "toolCall", name: "lookup" }] };

for (const [label, event] of Object.entries({
	failed: { success: false, messages: [earlier, question, tool], response: "Not a reply." },
	error: { error: "Failed", ...reply("Partial answer.") },
	cancelled: { messages: [{ ...earlier, stopReason: "aborted" }] },
	unanswered: { success: true, messages: [earlier, question] },
	"tool only": { success: true, messages: [earlier, question, tool] },
	"tool result": { messages: [question, earlier, { role: "toolResult", content: "Result" }] },
	"empty assistant": { messages: [question, earlier, { role: "assistant", content: [] }] },
})) {
	test(`no captions or voice for a non-reply: ${label}`, async () => {
		const emit = start({ tts_enabled: true });
		await emit("before_agent_run", {}, { trigger: "user" });
		await Bun.sleep(15);
		await emit("agent_end", event);
		await Bun.sleep(15);
		expect(spoken()).toEqual([]);
		expect(calls.some(c => c.path === "/tts/speak")).toBe(false);
		expect(states().at(-1)).toBe("idle");
	});
}

test("a real final answer after tools is still spoken", async () => {
	const emit = start();
	await emit("before_agent_run", {}, { runId: "a", trigger: "user" });
	await emit("agent_end", { runId: "a", success: true, messages: [
		earlier, question, tool, { role: "toolResult", content: "Result" },
		{ role: "assistant", content: [{ type: "text", text: "Done." }] },
	] });
	expect(spoken()).toEqual(["Done."]);
});

for (const [label, a, b] of [
	["run ID", { sessionKey: "same", runId: "a" }, { sessionKey: "same", runId: "b" }],
	["session key", { sessionKey: "a" }, { sessionKey: "b" }],
	["session ID", { sessionId: "a" }, { sessionId: "b" }],
] as const) {
	test(`late completion cannot take over a newer turn by ${label}`, async () => {
		const emit = start({ tts_enabled: true });
		await emit("before_agent_run", {}, a);
		await emit("before_agent_run", {}, { ...b, trigger: "user" });
		await Bun.sleep(15);
		await emit("agent_end", reply("Late answer."), a);
		await Bun.sleep(15);
		expect(states()).toEqual(["idle", "thinking"]);
		await emit("agent_end", reply("Done."), b);
		expect(spoken()).toEqual(["Done."]);
		expect(calls.filter(c => c.path === "/tts/speak").map(c => c.body.text)).toEqual(["Done."]);
	});
}

test("a late event.runId after the newer reply cannot replay or idle it", async () => {
	const emit = start();
	await emit("before_agent_run", {}, { runId: "a" });
	await emit("before_agent_run", {}, { runId: "b" });
	await emit("agent_end", { runId: "b", ...reply("Current answer.") });
	await emit("agent_end", { runId: "a", ...reply("Stale answer.") });
	await Bun.sleep(15);
	expect(spoken()).toEqual(["Current answer."]);
	expect(states().at(-1)).toBe("speak");
});

test("repeated starts for the same run still allow just one completion", async () => {
	const emit = start();
	const ctx = { runId: "same" };
	await emit("before_agent_run", {}, ctx);
	await emit("before_agent_run", {}, ctx);
	await emit("agent_end", reply("Final answer."), ctx);
	await emit("agent_end", reply("Duplicate."), ctx);
	expect(spoken()).toEqual(["Final answer."]);
});

test("a missing end context does not turn a background run into a reply", async () => {
	const emit = start();
	await emit("before_agent_run", {}, { trigger: "heartbeat", runId: "timer" });
	await emit("agent_end", { runId: "timer", ...reply("Background report.") });
	expect(spoken()).toEqual([]);
});

test("an unidentifiable completion cannot consume a later, identified reply", async () => {
	const emit = start();
	await emit("before_agent_run", {}, { runId: "a" });
	await emit("before_agent_run", {}, { runId: "b" });
	await emit("agent_end", reply("Cannot confirm this one."));
	await emit("agent_end", { runId: "b", ...reply("Confirmed.") });
	expect(spoken()).toEqual(["Confirmed."]);
});

test("a new message invalidates the previous run even before processing starts", async () => {
	const emit = start();
	await emit("before_agent_run", {}, { runId: "old" });
	await emit("message_received", { content: "Next question" });
	await emit("agent_end", { runId: "old", ...reply("Too late.") });
	await Bun.sleep(15);
	expect(states().at(-1)).toBe("listening");
	expect(spoken()).toEqual([]);
});

test("a duplicate identified end after the next message is not a standalone reply", async () => {
	const emit = start();
	const event = { runId: "past", ...reply("First reply.") };
	await emit("before_agent_run", {}, { runId: "past" });
	await emit("agent_end", event);
	await emit("message_received", { content: "Next question" });
	await emit("agent_end", event);
	await Bun.sleep(15);
	expect(spoken()).toEqual(["First reply."]);
	expect(states().at(-1)).toBe("listening");
});

test("indistinguishable overlapping runs stay silent, then a single run works", async () => {
	const emit = start({ tts_enabled: true });
	await emit("before_agent_run");
	await emit("before_agent_run");
	await emit("agent_end", reply("Could be either."));
	await emit("agent_end", reply("Still ambiguous."));
	await emit("before_agent_run");
	await emit("agent_end", reply("Fresh reply."));
	expect(spoken()).toEqual(["Fresh reply."]);
	expect(calls.filter(c => c.path === "/tts/speak").map(c => c.body.text)).toEqual(["Fresh reply."]);
});

test("pose-only speech delegates its five-second release without a delayed idle write", async () => {
	const emit = start({ share_captions: false });
	await emit("agent_end", reply("Short reply."));
	await Bun.sleep(5200);
	expect(states()).toEqual(["idle", "speak"]);
	expect(calls[1].body).toMatchObject({ expectAudio: false, releaseAfterMs: 5000 });
	expect(calls[1].body).not.toHaveProperty("text");
}, 8000);

test("the second turn shows thinking again and is not sent back to idle by the first", async () => {
	const emit = start();
	await emit("before_agent_run");
	await Bun.sleep(15);
	await emit("agent_end", reply("First answer."));
	await emit("before_agent_run");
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
	await emit("before_agent_run");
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

test("fresh classifications replace the entire previous mood on the face", async () => {
	const emit = start();
	await emit("agent_end", reply("Error, but fixed."));
	await emit("agent_end", reply("Warning."));
	const [mixed, single] = calls.filter(c => c.path === "/api/speak").map(c => c.body);
	expect(mixed.emotionSecondary).toBe("happy");
	expect(mixed.emotionBlend).toBeGreaterThan(0);
	expect({ ...mixed, ...single }).toMatchObject({
		emotion: "concerned", emotionSecondary: "neutral", emotionBlend: 0,
	});
	await emit("session_end");
	await Bun.sleep(15);
	expect(calls.at(-1)?.body).toMatchObject({
		state: "sleeping", emotion: "neutral", emotionSecondary: "neutral", emotionBlend: 0,
	});
});

test("audio is promised only when there are words to say", async () => {
	const emit = start({ tts_enabled: true });
	await emit("agent_end", reply("👍"));
	expect(calls.find(c => c.path === "/api/speak")?.body.expectAudio).toBe(false);
	expect(calls.some(c => c.path === "/tts/speak")).toBe(false);
	await emit("agent_end", reply("Yes."));
	expect(calls.filter(c => c.path === "/api/speak").at(-1)?.body).toMatchObject({ expectAudio: true, releaseAfterMs: 5000 });
	expect(calls.find(c => c.path === "/tts/speak")?.body).toMatchObject({ text: "Yes.", seq: 7 });
	await emit("session_end");
});

test("a TTS refusal cannot send delayed idle over another writer", async () => {
	answer = call => call.path === "/tts/speak" ? new Response(null, { status: 400 }) : Response.json({ ok: true, seq: 7 });
	const emit = start({ tts_enabled: true });
	await emit("agent_end", reply("Voice unavailable."));
	await Bun.sleep(5200);
	expect(calls.map(c => c.path)).toEqual(["/api/state", "/api/speak", "/tts/speak"]);
	expect(calls[1].body.releaseAfterMs).toBe(5000);
}, 8000);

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
	const copy = join(await mkdtemp(join(tmpdir(), "agentface-plugin-")), "openface");
	await cp(join(root, "packages/plugin/dist"), copy, { recursive: true });
	const { main, openclaw } = await Bun.file(join(copy, "package.json")).json();
	expect(openclaw.extensions).toEqual([`./${main}`]);
	const manifest = await Bun.file(join(copy, "openclaw.plugin.json")).json();
	expect(manifest.id).toBe("openface");
	expect(manifest.contracts.conversationAccess).toEqual(["read"]);
	expect(manifest.configSchema).toMatchObject({
		type: "object",
		additionalProperties: false,
		properties: {
			face_url: { type: "string", default: "http://127.0.0.1:9999" },
			face_api_key: { type: "string", default: "" },
			tts_enabled: { type: "boolean", default: false },
			share_activity: { type: "boolean", default: false },
			share_captions: { type: "boolean", default: false },
			tts_url: { type: "string", default: "http://127.0.0.1:9200" },
		},
	});
	expect(manifest.uiHints.face_api_key.sensitive).toBe(true);
	const installed = (await import(join(copy, openclaw.extensions[0]))).default;
	expect(installed.id).toBe(manifest.id);
	const emit = start({}, installed);
	await emit("agent_end", reply("**Standalone** and working."));
	expect(spoken()).toEqual(["Standalone and working."]);
});

const NEUTRAL = { emotion: "neutral", emotionSecondary: "neutral", emotionBlend: 0, intensity: 1 };
/** What the relay holds after merging every update it accepted. */
const face = () => Object.assign({}, ...calls.filter(c => c.path !== "/tts/speak").map(c => c.body));
const happy = () => reply("Great news, it is fixed!");

test("a new message clears the mood of the last reply before the face listens", async () => {
	const emit = start();
	await emit("agent_end", happy());
	expect(face().emotion).toBe("happy");
	await emit("message_received", { text: "My dog died this morning" });
	await Bun.sleep(20);
	expect(face()).toMatchObject({ state: "listening", ...NEUTRAL });
});

test("the mood still clears when thinking replaces listening before it is sent", async () => {
	const emit = start();
	await emit("agent_end", happy());
	await emit("message_received", { text: "hi" });
	await emit("before_agent_run");
	await emit("before_tool_call", { name: "Read" });
	await Bun.sleep(20);
	expect(states().at(-1)).toBe("working");
	expect(face()).toMatchObject(NEUTRAL);
	await emit("session_end");
});

test("the mood still clears when the runner reports only a tool, not the start of a turn", async () => {
	const emit = start();
	await emit("agent_end", happy());
	await emit("before_tool_call", { name: "Read" });
	await Bun.sleep(20);
	expect(face()).toMatchObject({ state: "working", ...NEUTRAL });
});

test("the mood still clears when the server was busy and a newer update took its place", async () => {
	let busy = 0;
	answer = (call) => call.body.state === "listening" && busy++ < 1 ? new Response("", { status: 503 }) : Response.json({ ok: true, seq: 7 });
	const emit = start();
	await emit("agent_end", happy());
	calls = [];
	await emit("message_received", { text: "hi" });
	await Bun.sleep(20);
	await emit("before_agent_run");
	await Bun.sleep(250);
	expect(busy).toBe(1);
	expect(calls.at(-1)?.body).toMatchObject({ state: "thinking", ...NEUTRAL });
	await emit("session_end");
});

test("a mood chosen during a turn survives the plugin's later updates", async () => {
	const emit = start();
	await emit("message_received", { text: "hi" });
	await emit("before_agent_run");
	await Bun.sleep(20);
	calls = [];
	await emit("before_tool_call", { name: "Read" });
	await Bun.sleep(20);
	await emit("after_tool_call", { name: "Read" });
	await Bun.sleep(20);
	expect(states()).toEqual(["working", "thinking"]);
	for (const { body } of calls) expect(body).not.toHaveProperty("emotion");
	await emit("session_end");
});

test("a reply with no clear feeling does not turn later feelings off", async () => {
	const emit = start();
	await emit("agent_end", reply("The meeting is on Tuesday."));
	expect(face()).toMatchObject(NEUTRAL);
});
