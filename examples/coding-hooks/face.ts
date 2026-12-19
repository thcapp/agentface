import { createHash } from "node:crypto";

const poses = {
	thinking: { state: "thinking", emotion: "neutral" },
	working: { state: "working", emotion: "determined" },
	approval: { state: "alert", emotion: "concerned" },
	failure: { state: "puzzled", emotion: "concerned" },
	done: { state: "reacting", emotion: "happy" },
	idle: { state: "idle", emotion: "neutral" },
};
type Pose = keyof typeof poses;
type Post = (url: string, init: RequestInit) => Promise<Response>;

export function relay(target: string, key?: string, post: Post = fetch) {
	const local = target === "local";
	if (!local && (!/^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/.test(target) || !key?.trim())) {
		throw new Error("Expected local or a hosted name and an Agentface key");
	}
	const url = local
		? "http://127.0.0.1:9999/api/state"
		: `https://live.agentface.app/${target}/api/state`;
	return async (pose: Pose) => {
		const response = await post(url, {
			method: "POST",
			redirect: "error",
			signal: AbortSignal.timeout(2000),
			headers: {
				"Content-Type": "application/json",
				...(local ? {} : { Authorization: `Bearer ${key}` }),
			},
			body: JSON.stringify(poses[pose]),
		});
		await response.body?.cancel();
	};
}

function hash(value: unknown) {
	return typeof value === "string" && value.length > 0 && value.length <= 512
		? createHash("sha256").update(value).digest("hex")
		: null;
}

// Only these small records may cross the local pipe. No hook data goes into a pose.
export function project(agent: string, raw: unknown, at: number) {
	if ((agent !== "claude" && agent !== "codex") || !raw || typeof raw !== "object") return null;
	const input = raw as Record<string, unknown>;
	const id = hash(input.session_id);
	if (!id || input.agent_id) return null;
	const session = agent + id;
	const kind = input.hook_event_name;
	if (kind === "SessionEnd") return { at, session, kind } as const;
	const turn = hash(agent === "claude" ? input.prompt_id : input.turn_id);
	if (!turn) return null;
	switch (kind) {
		case "UserPromptSubmit":
		case "Stop":
		case "Interrupt":
		case "PermissionRequest":
			return { at, session, turn, kind } as const;
		case "StopFailure":
			return agent === "claude" ? ({ at, session, turn, kind } as const) : null;
		case "PreModelRequest":
		case "PostModelRequest":
			if (agent !== "codex" || (kind === "PostModelRequest" && input.status !== "failed"))
				return null;
			return { at, session, turn, kind } as const;
		case "PreToolUse":
		case "PostToolUse":
		case "PostToolUseFailure": {
			if (kind === "PostToolUseFailure" && agent !== "claude") return null;
			const tool = hash(input.tool_use_id);
			return tool ? ({ at, session, turn, kind, tool } as const) : null;
		}
		default:
			return null;
	}
}

type Signal = NonNullable<ReturnType<typeof project>>;
const digest = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function driver(send: (pose: Pose) => Promise<void>) {
	// One reader follows one session. Only a prompt can take ownership of a turn.
	let owner = "";
	let turn = "";
	let closed = false;
	let last = 0;
	let until = 0;
	let next = Number.POSITIVE_INFINITY;
	let pose: Pose = "idle";
	const prompts = new Set<string>();
	const started = new Set<string>();
	const active = new Set<string>();

	function show(value: Pose, deadline: number) {
		if (pose !== value) next = 0;
		pose = value;
		until = deadline;
	}
	function expire(now: number) {
		if (now < until) return;
		turn = "";
		show("idle", 0);
	}

	function accept(event: Signal, now: number) {
		expire(now);
		const { session, at, kind } = event;
		if (
			closed ||
			typeof session !== "string" ||
			!/^(claude|codex)[a-f0-9]{64}$/.test(session) ||
			(kind !== "SessionEnd" && !digest(event.turn)) ||
			(owner && owner !== session) ||
			!Number.isSafeInteger(at) ||
			at < last ||
			at > now ||
			now - at > 5000
		)
			return;
		if (kind === "SessionEnd") {
			if (!owner) return;
			closed = true;
			turn = "";
			show("idle", 0);
			return;
		}
		const lease = at + 600_000;
		if (kind === "UserPromptSubmit") {
			if (prompts.has(event.turn)) return;
			owner = session;
			turn = event.turn;
			prompts.add(turn);
			started.clear();
			active.clear();
			show("thinking", lease);
		} else {
			if (!turn || turn !== event.turn) return;
			switch (kind) {
				case "PreToolUse":
					if (!digest(event.tool) || started.has(event.tool)) return;
					started.add(event.tool);
					active.add(event.tool);
					show("working", lease);
					break;
				case "PostToolUse":
				case "PostToolUseFailure":
					if (!active.delete(event.tool)) return;
					show(active.size ? "working" : kind === "PostToolUse" ? "thinking" : "failure", lease);
					break;
				case "PermissionRequest":
					show("approval", lease);
					break;
				case "PreModelRequest":
					if (!active.size) show("thinking", lease);
					break;
				case "PostModelRequest":
					if (!active.size) show("failure", lease);
					break;
				case "Interrupt":
				case "Stop":
				case "StopFailure":
					turn = "";
					show(kind === "Interrupt" ? "idle" : kind === "Stop" ? "done" : "failure", now + 2500);
					break;
				default:
					return;
			}
		}
		last = at;
	}

	// One in-flight request, no queued replays. A failed heartbeat gets a fresh
	// chance only while the same turn is still live.
	let busy = false;
	async function tick(now: number) {
		expire(now);
		if (busy || now < next) return;
		busy = true;
		next = turn ? now + 10_000 : Number.POSITIVE_INFINITY;
		try {
			await send(pose);
		} catch {
			// The agent must never see a relay error or response.
		} finally {
			busy = false;
		}
	}
	return {
		accept,
		tick,
		get finished() {
			return closed && !busy && next === Number.POSITIVE_INFINITY;
		},
	};
}
