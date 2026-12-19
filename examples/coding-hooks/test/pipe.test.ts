import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { driver, project } from "../face";
import { emit, reader } from "../pipe";

test.skipIf(process.platform === "win32")("private FIFO survives dropped writers; a missing reader never blocks or spools", async () => {
	const dir = mkdtempSync(join(tmpdir(), "agentface-test-"));
	const path = join(dir, "signal");
	const events: string[] = [];
	const face = driver(async (pose) => {
		events.push(pose);
	});
	const input = (hook_event_name: string) =>
		JSON.stringify({
			hook_event_name,
			session_id: "session",
			prompt_id: "prompt",
			prompt: "synthetic-private",
		});
	try {
		execFileSync("mkfifo", ["-m", "600", path]);
		emit(path, "claude", input("UserPromptSubmit"));
		const pipe = reader(path, face);
		try {
			emit(path, "claude", "{bad");
			writeFileSync(path, `${JSON.stringify({ kind: "UserPromptSubmit", at: Date.now() })}\n`);
			emit(path, "claude", input("Stop"));
			await pipe.poll();
			expect(events).toEqual([]);
			emit(path, "claude", input("UserPromptSubmit"));
			await pipe.poll();
			emit(path, "claude", input("PermissionRequest"));
			await pipe.poll();
			expect(face.finished).toBe(false);
			emit(path, "claude", input("SessionEnd"));
			await pipe.poll();
			expect(face.finished).toBe(true);
			expect(events).toEqual(["thinking", "approval", "idle"]);
		} finally {
			pipe.close();
		}
		chmodSync(path, 0o666);
		expect(() => reader(path, face)).toThrow();
		const other = join(dir, "file");
		writeFileSync(other, "untouched", { mode: 0o600 });
		emit(other, "claude", input("UserPromptSubmit"));
		expect(readFileSync(other, "utf8")).toBe("untouched");
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("a slow failed send cannot queue an obsolete pose ahead of disconnect", async () => {
	const sent: string[] = [];
	const pending = Promise.withResolvers<void>();
	const face = driver(async (pose) => {
		sent.push(pose);
		if (sent.length === 1) await pending.promise;
	});
	const signal = (hook_event_name: string, at: number) => {
		const event = project("codex", { session_id: "a", turn_id: "t", hook_event_name }, at);
		if (!event) throw new Error("Missing fixture");
		face.accept(event, at);
	};
	signal("UserPromptSubmit", 100);
	const first = face.tick(100);
	signal("PermissionRequest", 101);
	await face.tick(101);
	signal("SessionEnd", 102);
	await face.tick(102);
	expect(face.finished).toBe(false);
	pending.reject(new Error("fixture offline"));
	await first;
	await face.tick(103);
	expect(face.finished).toBe(true);
	await face.tick(20_000);
	expect(sent).toEqual(["thinking", "idle"]);
});
