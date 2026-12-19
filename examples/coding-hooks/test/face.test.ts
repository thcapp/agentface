import { describe, expect, test } from "bun:test";
import { driver, project, relay } from "../face";

const secret = "synthetic-private-marker";
const local = "http://127.0.0.1:9999/api/state";
const hosted = "https://live.agentface.app/alice/api/state";
const poses = {
	thinking: { state: "thinking", emotion: "neutral" },
	working: { state: "working", emotion: "determined" },
	approval: { state: "alert", emotion: "concerned" },
	failure: { state: "puzzled", emotion: "concerned" },
	done: { state: "reacting", emotion: "happy" },
	idle: { state: "idle", emotion: "neutral" },
};

function fixture(agent: string, remote: boolean) {
	const requests: { url: string; init: RequestInit }[] = [];
	const send = relay(
		remote ? "alice" : "local",
		remote ? "fixture-only" : undefined,
		async (url, init) => {
			requests.push({ url, init });
			return new Response(null);
		},
	);
	let now = 1_000_000;
	const face = driver(send);
	const id = agent === "claude" ? "prompt_id" : "turn_id";
	function event(name: string, extra = {}, time = now) {
		return project(
			agent,
			{
				hook_event_name: name,
				session_id: secret,
				[id]: secret,
				tool_name: secret,
				tool_input: { command: secret },
				tool_response: secret,
				prompt: secret,
				transcript_path: secret,
				last_assistant_message: secret,
				cwd: secret,
				error: secret,
				env: { AGENTFACE_API_KEY: secret },
				state: "speaking",
				...extra,
			},
			time,
		);
	}
	return {
		id,
		event,
		requests,
		async hook(name: string, extra = {}, age = 0) {
			const input = event(name, extra, now - age);
			if (input) {
				expect(JSON.stringify(input)).not.toContain(secret);
				face.accept(input, now);
			}
			await face.tick(now);
		},
		async advance(ms: number) {
			now += ms;
			await face.tick(now);
		},
		check(...expected: (keyof typeof poses)[]) {
			expect(requests.map(({ init }) => JSON.parse(String(init.body)))).toEqual(
				expected.map((p) => poses[p]),
			);
			for (const { url, init } of requests) {
				expect(url).toBe(remote ? hosted : local);
				expect(init.method).toBe("POST");
				expect(init.redirect).toBe("error");
				expect(init.signal).toBeInstanceOf(AbortSignal);
				expect(init.headers).toEqual({
					"Content-Type": "application/json",
					...(remote ? { Authorization: "Bearer fixture-only" } : {}),
				});
				expect(JSON.stringify(init)).not.toContain(secret);
			}
		},
	};
}

for (const agent of ["claude", "codex"]) {
	for (const remote of [false, true]) {
		describe(`${agent} to ${remote ? "hosted" : "local"}`, () => {
			const tool = { tool_use_id: secret };
			test("long tool, approval, completion and quiet disconnect are pose-only", async () => {
				const f = fixture(agent, remote);
				await f.hook("UserPromptSubmit");
				await f.hook("PreToolUse", tool);
				for (let i = 0; i < 4; i++) await f.advance(10_000);
				await f.hook("PermissionRequest");
				await f.advance(10_000);
				await f.hook("PostToolUse", tool);
				await f.hook("Stop");
				await f.advance(3000);
				await f.hook("SessionEnd");
				await f.advance(60_000);
				f.check(
					"thinking",
					"working",
					"working",
					"working",
					"working",
					"working",
					"approval",
					"approval",
					"thinking",
					"done",
					"idle",
				);
			});

			test("parallel tools, duplicate events, old turns, wrong owners and stale input", async () => {
				const f = fixture(agent, remote);
				await f.hook("UserPromptSubmit", {}, 60_000);
				await f.hook("PreToolUse", tool);
				f.check();
				await f.hook("UserPromptSubmit");
				await f.hook("PreToolUse", tool);
				await f.hook("PreToolUse", { tool_use_id: "parallel" });
				await f.hook("PostToolUse", tool);
				await f.hook("PreToolUse", tool);
				await f.hook("PostToolUse", { tool_use_id: "parallel" });
				const next = { [f.id]: "next" };
				await f.advance(1000);
				await f.hook("UserPromptSubmit", next);
				await f.hook("PermissionRequest", next);
				await f.hook("Stop", next, 500);
				await f.hook("Interrupt", next, -500);
				await f.hook("Stop");
				await f.hook("UserPromptSubmit");
				await f.hook("SessionEnd", { session_id: "other" });
				await f.hook("Stop", { ...next, agent_id: "child" });
				await f.hook("Interrupt", next);
				await f.hook("Stop", next);
				await f.hook("PermissionRequest", next);
				f.check("thinking", "working", "thinking", "approval", "idle");
			});

			test("explicit disconnect and missing end both stop heartbeats", async () => {
				const f = fixture(agent, remote);
				await f.hook("UserPromptSubmit");
				await f.hook("PermissionRequest");
				await f.hook("SessionEnd", { [f.id]: undefined });
				await f.hook("PostToolUse", tool);
				await f.advance(20_000);
				f.check("thinking", "approval", "idle");
				const abandoned = fixture(agent, remote);
				await abandoned.hook("UserPromptSubmit");
				await abandoned.hook("PreToolUse", tool);
				await abandoned.advance(600_000);
				await abandoned.hook("Stop");
				await abandoned.advance(30_000);
				abandoned.check("thinking", "working", "idle");
			});

			test("only documented failure signals, and old completion never idles a new turn", async () => {
				const f = fixture(agent, remote);
				await f.hook("UserPromptSubmit");
				await f.hook("PreToolUse", tool);
				if (agent === "claude") {
					await f.hook("PostToolUseFailure", tool);
					await f.hook("StopFailure");
					await f.hook("Stop");
				} else {
					await f.hook("PostToolUseFailure", tool);
					await f.hook("StopFailure");
					await f.hook("PostToolUse", { ...tool, tool_response: { exit_code: 1 } });
					await f.hook("PostModelRequest", { status: "failed" });
					await f.hook("PreModelRequest");
					await f.hook("Stop");
				}
				const next = { [f.id]: "next" };
				await f.hook("UserPromptSubmit", next);
				await f.hook("PreToolUse", { ...next, ...tool });
				await f.advance(3000);
				await f.hook("SessionEnd");
				if (agent === "claude")
					f.check("thinking", "working", "failure", "thinking", "working", "idle");
				else
					f.check(
						"thinking",
						"working",
						"thinking",
						"failure",
						"thinking",
						"done",
						"thinking",
						"working",
						"idle",
					);
			});
		});
	}
}

test("unknown or uncorrelated events and unsafe destinations fail closed", () => {
	for (const agent of ["codex", "claude"]) {
		const f = fixture(agent, false);
		expect(f.event("PreToolUse")).toBeNull();
		expect(f.event("Stop", { [f.id]: undefined })).toBeNull();
		expect(f.event("Notification")).toBeNull();
		expect(f.event("UserPromptSubmit", { session_id: {} })).toBeNull();
		expect(project(agent, null, 0)).toBeNull();
	}
	expect(() => relay("alice")).toThrow();
	expect(() => relay("alice/other", "fixture-only")).toThrow();
	expect(() => relay("https://invalid.example", "fixture-only")).toThrow();
});

test("relay failure: retry live work only, never replay a completed turn", async () => {
	for (const target of ["alice", "local"]) {
		const sent: unknown[] = [];
		const send = relay(target, "fixture-only", async (_url, init) => {
			if (target === "local") expect(init.headers).not.toHaveProperty("Authorization");
			sent.push(JSON.parse(String(init.body)));
			if (sent.length === 1) throw new Error("offline");
			return new Response(null, { status: 503 });
		});
		const face = driver(send);
		function input(hook_event_name: string, at: number) {
			const signal = project("codex", { hook_event_name, session_id: "s", turn_id: "t" }, at);
			if (!signal) throw new Error("Bad fixture");
			face.accept(signal, at);
		}
		input("UserPromptSubmit", 1);
		await face.tick(1);
		await face.tick(5000);
		await face.tick(10_001);
		input("Stop", 11_000);
		await face.tick(11_000);
		await face.tick(14_000);
		await face.tick(70_000);
		expect(sent).toEqual([poses.thinking, poses.thinking, poses.done, poses.idle]);
	}
});
