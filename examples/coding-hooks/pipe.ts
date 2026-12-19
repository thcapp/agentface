import { constants, closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { driver, project, relay } from "./face";

function openPipe(path: string, mode: number) {
	const fd = openSync(path, mode | constants.O_NONBLOCK | constants.O_NOFOLLOW);
	const info = fstatSync(fd);
	if (info.isFIFO() && info.uid === process.getuid?.() && !(info.mode & 0o077)) return fd;
	closeSync(fd);
	throw new Error("Expected an owner-only FIFO");
}

// One synchronous, atomic write below the POSIX minimum PIPE_BUF. No reader
// means ENXIO, not a wait for the face or a backlog to replay later.
export function emit(path: string, agent: string, json: string, at = Date.now()) {
	try {
		const signal = project(agent, JSON.parse(json), at);
		if (!signal) return;
		const line = `${JSON.stringify(signal)}\n`;
		if (line.length > 512) return;
		const fd = openPipe(path, constants.O_WRONLY);
		try {
			writeSync(fd, line);
		} finally {
			closeSync(fd);
		}
	} catch {
		// Never echo input, report a tool decision or interfere with the agent.
	}
}

export function reader(path: string, face: ReturnType<typeof driver>) {
	const fd = openPipe(path, constants.O_RDONLY);
	const buffer = Buffer.alloc(4096);
	let partial = "";
	return {
		close: () => closeSync(fd),
		poll() {
			let count = 0;
			try {
				count = readSync(fd, buffer);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
			}
			const now = Date.now();
			if (count) {
				const lines = (partial + buffer.toString("utf8", 0, count)).split("\n");
				partial = lines.pop() ?? "";
				if (partial.length > 512) partial = "";
				for (const line of lines) {
					try {
						if (line.length <= 512) face.accept(JSON.parse(line), now);
					} catch {
						// Ignore malformed records, never log them.
					}
				}
			}
			return face.tick(now);
		},
	};
}

if (import.meta.main) {
	const [mode, path, target] = process.argv.slice(2);
	if (mode === "hook") {
		const at = Date.now();
		emit(path, target, await Bun.stdin.text().catch(() => ""), at);
	} else if (mode === "bridge" && path && target) {
		const key = target === "local" ? undefined : process.env.AGENTFACE_API_KEY;
		const face = driver(relay(target, key));
		const pipe = reader(path, face);
		const timer = setInterval(() => {
			if (!face.finished) return void pipe.poll();
			clearInterval(timer);
			pipe.close();
		}, 100);
	} else {
		console.error("Expected hook PIPE claude|codex or bridge PIPE local|USERNAME");
		process.exitCode = 1;
	}
}
