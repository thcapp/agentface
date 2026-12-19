// A face's viewer link is public, so its seats are shared. An OBS source that
// drops and comes back must get a seat again without being given the agent key.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { MAX_VIEWERS, MAX_VIEWERS_PER_CLIENT, SILENT_AFTER_MS } from "../src/durable-object.js";
import { fakeCloudflare, type FakeSocket } from "./fake-cloudflare.js";

const START = new Date("2026-12-19T12:00:00Z").getTime();
beforeEach(() => setSystemTime(START));
afterEach(() => setSystemTime());
const at = (ms: number) => setSystemTime(START + ms);

async function claimed() {
	const cloud = fakeCloudflare();
	const claim = await cloud.call("POST", "/api/claim", { cookie: cloud.signIn("alice-gh"), body: { username: "alice" } });
	expect(claim.status).toBe(200);
	return { ...cloud, key: claim.body.apiKey as string };
}

/** Fill the room: `perClient` sockets from each of `clients` addresses. */
async function fill(cloud: Awaited<ReturnType<typeof claimed>>, clients: number, perClient: number) {
	const sockets: FakeSocket[] = [];
	for (let c = 0; c < clients; c++) {
		for (let i = 0; i < perClient; i++) {
			const { status, socket } = await cloud.connectViewer("alice", `198.51.100.${c + 1}`);
			expect(status).toBe(101);
			if (!socket) throw new Error("Viewer socket was not created");
			sockets.push(socket);
		}
	}
	return sockets;
}

const open = (sockets: FakeSocket[]) => sockets.filter(s => s.readyState === 1);

test("the limits are the documented ones", () => {
	expect(MAX_VIEWERS).toBe(50);
	expect(MAX_VIEWERS_PER_CLIENT).toBe(10);
	expect(SILENT_AFTER_MS).toBe(75_000);
});

test("a new viewer sees the face at once", async () => {
	const cloud = await claimed();
	const { status, socket } = await cloud.connectViewer("alice", "198.51.100.1");
	expect(status).toBe(101);
	expect(socket?.sent[0]).toMatchObject({ type: "state", state: "idle" });
});

test("one address cannot take every seat", async () => {
	const cloud = await claimed();
	await fill(cloud, 1, MAX_VIEWERS_PER_CLIENT);
	const extra = await cloud.connectViewer("alice", "198.51.100.1");
	expect(extra.status).toBe(503);
	expect((await cloud.connectViewer("alice", "203.0.113.9")).status).toBe(101);
});

test("addresses in one IPv6 /64 count as one visitor", async () => {
	const cloud = await claimed();
	for (let i = 0; i < MAX_VIEWERS_PER_CLIENT; i++) {
		expect((await cloud.connectViewer("alice", `2001:db8:1:2::${(i + 1).toString(16)}`)).status).toBe(101);
	}
	expect((await cloud.connectViewer("alice", "2001:0db8:0001:0002:ffff:0:0:1")).status).toBe(503);
	expect((await cloud.connectViewer("alice", "2001:db8:1:3::1")).status).toBe(101);
});

test("a full room of different visitors turns the next one away", async () => {
	const cloud = await claimed();
	await fill(cloud, MAX_VIEWERS, 1);
	expect((await cloud.connectViewer("alice", "203.0.113.9")).status).toBe(503);
});

test("a socket that is closing does not keep its seat", async () => {
	const cloud = await claimed();
	const sockets = await fill(cloud, MAX_VIEWERS, 1);
	sockets[7].readyState = 2;
	expect((await cloud.connectViewer("alice", "203.0.113.9")).status).toBe(101);
	expect(open(sockets)).toHaveLength(MAX_VIEWERS - 1);
});

test("an OBS source that dropped gets its seat back from its own silent socket", async () => {
	const cloud = await claimed();
	const sockets = await fill(cloud, MAX_VIEWERS, 1);
	// Everyone else keeps answering pings; the first visitor's connection died.
	at(SILENT_AFTER_MS + 1_000);
	for (const s of sockets.slice(1)) s.lastPing = new Date();
	const back = await cloud.connectViewer("alice", "198.51.100.1");
	expect(back.status).toBe(101);
	expect(sockets[0].readyState).toBe(3);
	expect(open(sockets)).toHaveLength(MAX_VIEWERS - 1);
});

test("a silent socket gives up its seat to anyone, not only its own address", async () => {
	const cloud = await claimed();
	const sockets = await fill(cloud, MAX_VIEWERS, 1);
	at(SILENT_AFTER_MS + 1_000);
	for (const s of sockets) if (s !== sockets[20]) s.lastPing = new Date();
	expect((await cloud.connectViewer("alice", "203.0.113.9")).status).toBe(101);
	expect(sockets[20].readyState).toBe(3);
});

test("a socket that only just connected is not silent yet", async () => {
	const cloud = await claimed();
	await fill(cloud, MAX_VIEWERS, 1);
	at(SILENT_AFTER_MS - 1_000);
	expect((await cloud.connectViewer("alice", "203.0.113.9")).status).toBe(503);
});

test("in a full room a newcomer takes a seat from whoever holds the most", async () => {
	const cloud = await claimed();
	const sockets = await fill(cloud, MAX_VIEWERS / MAX_VIEWERS_PER_CLIENT, MAX_VIEWERS_PER_CLIENT);
	const obs = await cloud.connectViewer("alice", "203.0.113.9");
	expect(obs.status).toBe(101);
	// The oldest socket of the first of the biggest visitors made way.
	expect(sockets[0].readyState).toBe(3);
	expect(sockets[0].closed?.code).toBe(4008);
	expect(open(sockets)).toHaveLength(MAX_VIEWERS - 1);
});

test("taking seats stops at an even share, so two visitors cannot trade one back and forth", async () => {
	const cloud = await claimed();
	await fill(cloud, MAX_VIEWERS / MAX_VIEWERS_PER_CLIENT, MAX_VIEWERS_PER_CLIENT);
	// The visitor that just lost a seat holds 9; everyone else holds 10 or fewer.
	expect((await cloud.connectViewer("alice", "203.0.113.9")).status).toBe(101);
	expect((await cloud.connectViewer("alice", "198.51.100.1")).status).toBe(503);
});

test("viewer limits leave agents alone", async () => {
	const cloud = await claimed();
	await fill(cloud, MAX_VIEWERS, 1);
	const res = await cloud.call("POST", "/alice/api/state", { key: cloud.key, body: { state: "thinking" } });
	expect(res.status).toBe(200);
});
