// A face can be public (an OBS link, a hosted address), so by default the plugin sends
// only the pose: what the person typed, which tools ran and what the agent said stay private.
import { afterEach, beforeEach, expect, test } from "bun:test";
import plugin from "../src/index.js";

const realFetch = globalThis.fetch;
type Call = { path: string; body: any };
let calls: Call[] = [];
let host = 1000;

beforeEach(() => {
	calls = [];
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		const { hostname, pathname } = new URL(url);
		if (hostname !== `${host}.face` && pathname !== "/tts/speak") return Response.json({});
		calls.push({ path: pathname, body: JSON.parse(init.body as string) });
		return Response.json({ ok: true, seq: 3 });
	}) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

function start(config: Record<string, unknown> = {}) {
	const handlers: Record<string, (event: unknown, ctx?: unknown) => Promise<unknown>> = {};
	plugin.register({ pluginConfig: { face_url: `http://${++host}.face`, ...config }, on: (name: string, fn: never) => { handlers[name] = fn; } });
	return (name: string, event: unknown = {}, ctx?: unknown) => handlers[name](event, ctx);
}

const SECRET_PROMPT = "my bank password is hunter2";
const SECRET_PATH = "/home/me/private/taxes.pdf";
const SECRET_REPLY = "Your balance is 4,210 dollars and the transfer went through.";

async function turn(emit: ReturnType<typeof start>) {
	await emit("message_received", { text: SECRET_PROMPT });
	await Bun.sleep(20); // let each pose go out rather than be replaced within the debounce
	await emit("before_agent_run", {}, { trigger: "user" });
	await Bun.sleep(20);
	await emit("before_tool_call", { name: "read_file", input: { path: SECRET_PATH } });
	await Bun.sleep(20);
	await emit("after_tool_call", { name: "read_file" });
	await emit("agent_end", { messages: [{ role: "assistant", content: SECRET_REPLY }] }, { trigger: "user" });
	await Bun.sleep(20);
}

const faceTraffic = () => JSON.stringify(calls.filter(c => c.path.startsWith("/api/")));

test("by default the face gets the pose and none of the conversation", async () => {
	await turn(start());
	const sent = faceTraffic();
	for (const secret of ["hunter2", "taxes.pdf", "read_file", "4,210"]) expect(sent).not.toContain(secret);
	const posed = calls.map(c => c.path === "/api/speak" ? "speaking" : c.body.state);
	for (const state of ["listening", "thinking", "working", "speaking"]) expect(posed).toContain(state);
	expect(calls.find(c => c.path === "/api/speak")!.body.emotion).toBeString();
});

test("a local voice still hears the reply when captions are off", async () => {
	await turn(start({ tts_enabled: true, tts_url: "http://127.0.0.1:9200" }));
	expect(faceTraffic()).not.toContain("4,210");
	const tts = calls.find(c => c.path === "/tts/speak");
	expect(tts!.body.text).toContain("4,210");
	expect(calls.find(c => c.path === "/api/speak")!.body.expectAudio).toBe(true);
});

test("captions are sent only when the owner turns them on", async () => {
	await turn(start({ share_captions: true }));
	const sent = faceTraffic();
	expect(sent).toContain("4,210");
	expect(sent).not.toContain("hunter2");
	expect(sent).not.toContain("taxes.pdf");
});

test("activity alone shares categories, not incoming text, tool names, arguments or replies", async () => {
	await turn(start({ share_activity: true }));
	const sent = faceTraffic();
	expect(calls.filter(c => c.body.detail).map(c => c.body.detail)).toEqual(["Message received", "Reading a file"]);
	for (const secret of ["hunter2", "taxes.pdf", "read_file", "4,210"]) expect(sent).not.toContain(secret);
});

test("uninspectable tool input is suppressed without blocking the tool", async () => {
	const emit = start({ share_activity: true });
	const params: Record<string, unknown> = { command: "PRIVATE_COMMAND" };
	params.self = params;
	expect(await emit("before_tool_call", { toolName: "exec", params })).toEqual({ block: false });
	await Bun.sleep(15);
	expect(calls.some(c => c.body.state === "working")).toBe(false);
	expect(faceTraffic()).not.toContain("PRIVATE_COMMAND");
});

test("activity summaries never copy tool inputs or unknown tool names, even with captions", async () => {
	const emit = start({ share_activity: true, share_captions: true });
	await emit("message_received", { content: SECRET_PROMPT });
	await Bun.sleep(15);
	for (const [event, label] of [
		[{ name: "Bash", input: { command: "echo PRIVATE_COMMAND" } }, "Running a command"],
		[{ toolName: "exec", params: { command: "echo PRIVATE_COMMAND" } }, "Running a command"],
		[{ name: "Grep", arguments: { pattern: "PRIVATE_PATTERN" } }, "Searching files"],
		[{ name: "Edit", input: { file_path: SECRET_PATH } }, "Editing a file"],
		[{ tool: { name: "WebFetch" }, input: { url: "https://private.invalid/secret" } }, "Browsing the web"],
		[{ name: "WebSearch", input: { query: "PRIVATE_QUERY" } }, "Searching the web"],
		[{ toolName: "PRIVATE_TOOL", params: { arbitrary: { text: "PRIVATE_ARGUMENT" } } }, "Using a tool"],
		[{ name: "mcp_call", input: { name: "PRIVATE_TOOL" } }, "Using a tool"],
		[{ name: "constructor", input: {} }, "Using a tool"],
	] as const) {
		await emit("before_tool_call", event);
		await Bun.sleep(15);
		expect(calls.at(-1)?.body).toEqual({ state: "working", detail: label });
		await emit("after_tool_call", event);
		await Bun.sleep(15);
	}
	await emit("agent_end", { messages: [{ role: "assistant", content: "Public answer." }] });
	expect(calls.at(-1)?.body.text).toBe("Public answer.");
	const sent = faceTraffic();
	for (const privateText of ["hunter2", "PRIVATE_", "private.invalid", "taxes.pdf"]) expect(sent).not.toContain(privateText);
});
