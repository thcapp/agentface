// What one request costs a hosted face, counted in the in-memory Cloudflare the
// edge tests use: KV reads and writes, calls into Durable Objects, and room
// storage operations. Nothing here touches production.
//   bun scripts/measure-rooms.ts [out.json]
import { setSystemTime } from "bun:test";
import { fakeCloudflare, type FakeSocket } from "../packages/server-edge/test/fake-cloudflare.js";
import { MAX_VIEWERS, SILENT_AFTER_MS } from "../packages/server-edge/src/durable-object.js";

const START = new Date("2026-12-19T12:00:00Z").getTime();
setSystemTime(START);
type Cloud = ReturnType<typeof fakeCloudflare>;

function snapshot(cloud: Cloud) {
	let reads = 0;
	let writes = 0;
	let alarms = 0;
	let calls = 0;
	for (const n of cloud.meter.roomCalls.values()) calls += n;
	for (const name of cloud.meter.roomCalls.keys()) {
		const { counts } = cloud.room(name).room;
		reads += counts.reads; writes += counts.writes; alarms += counts.alarms;
	}
	return { kvReads: cloud.meter.kvReads, kvWrites: cloud.meter.kvWrites, roomCalls: calls, storageReads: reads, storageWrites: writes, alarms };
}

async function measure(label: string, setup: (cloud: Cloud) => Promise<void>, action: (cloud: Cloud) => Promise<unknown>, note = "") {
	// Claimed through the API, as every new face is: the room owns the record.
	const cloud = fakeCloudflare();
	const claim = await cloud.call("POST", "/api/claim", { cookie: cloud.signIn("alice-gh"), body: { username: "alice", face: "robot" } });
	key = claim.body.apiKey;
	await setup(cloud);
	const before = snapshot(cloud);
	const result = await action(cloud);
	const after = snapshot(cloud);
	const cost = Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - before[k as keyof typeof before]]));
	return { label, ...cost, ...(note && { note }), result };
}

let key = "";
const nothing = async () => {};
const awake = async (cloud: Cloud) => { await cloud.call("GET", "/alice/api/state"); };
const rows = [
	await measure("Availability, claimed name", nothing, async c => (await c.call("GET", "/api/check/alice", { host: "my.agentface.app" })).status),
	await measure("Availability, unclaimed name", nothing, async c => (await c.call("GET", "/api/check/new-name", { host: "my.agentface.app" })).status),
	await measure("Availability, reserved character", nothing, async c => (await c.call("GET", "/api/check/robot", { host: "my.agentface.app" })).status),
	await measure("Viewer page, claimed face", nothing, async c => (await c.call("GET", "/alice", { host: "live.agentface.app" })).status),
	await measure("Viewer page, claimed seconds ago (KV miss at this edge)", async c => {
		await c.call("POST", "/api/claim", { cookie: c.signIn("bob-gh"), body: { username: "bob", face: "robot" } });
		c.control.staleMisses.add("face:bob");
	}, async c => (await c.call("GET", "/bob", { host: "live.agentface.app" })).status),
	await measure("Viewer page, name nobody claimed", nothing, async c => (await c.call("GET", "/nobody-here", { host: "live.agentface.app" })).status,
		"Each new name wakes its room once. Viewer sockets and GET /api/state already reach a room for any name."),
	await measure("Viewer page, name that can never be claimed", nothing, async c => (await c.call("GET", "/a--b", { host: "live.agentface.app" })).status),
	await measure("Config read, claimed face", nothing, async c => (await c.call("GET", "/alice/api/config")).status),
	await measure("Viewer socket, room awake", awake, async c => (await c.connectViewer("alice", "198.51.100.1")).status),
	await measure("Viewer socket, room asleep", async c => { await awake(c); await c.sleep("alice"); }, async c => (await c.connectViewer("alice", "198.51.100.1")).status),
	await measure("Viewer socket, full room, one dropped socket", async c => {
		const sockets: FakeSocket[] = [];
		for (let i = 0; i < MAX_VIEWERS; i++) {
			const { socket } = await c.connectViewer("alice", `198.51.100.${i + 1}`);
			if (!socket) throw new Error("Could not fill all viewer seats");
			sockets.push(socket);
		}
		setSystemTime(START + SILENT_AFTER_MS + 1000);
		for (const s of sockets.slice(1)) s.lastPing = new Date();
	}, async c => (await c.connectViewer("alice", "198.51.100.1")).status),
	await measure("Viewer socket, full room, all answering", async c => {
		setSystemTime(START);
		for (let i = 0; i < MAX_VIEWERS; i++) await c.connectViewer("alice", `198.51.100.${i + 1}`);
	}, async c => (await c.connectViewer("alice", "203.0.113.9")).status, "Refused with 503; <agent-face> retries with growing back-off up to 60 s."),
	await measure("Agent state update (HTTP)", awake, async c => (await c.call("POST", "/alice/api/state", { key, body: { state: "thinking" } })).status),
	await measure("10 agent state updates (HTTP)", awake, async c => {
		for (let i = 0; i < 10; i++) await c.call("POST", "/alice/api/state", { key, body: { state: i % 2 ? "working" : "thinking" } });
		return 200;
	}),
	await measure("Public state read", awake, async c => (await c.call("GET", "/alice/api/state")).status),
];
setSystemTime();

const out = process.argv[2];
const report = { measured: new Date().toISOString(), source: "packages/server-edge/test/fake-cloudflare.ts", rows,
	notes: [
		"Viewer pings are answered by Cloudflare's auto-response without waking the room (setWebSocketAutoResponse), so idle viewers cost no room calls.",
		"Storage counts are operations in the fixture, one per key read or written; Cloudflare bills reads and writes per 4 KB unit.",
		"A room call is one Durable Object request. Wall-clock duration is not modelled here.",
	] };
if (out) await Bun.write(out, JSON.stringify(report, null, 2));
console.table(rows.map(({ label, result, note, ...cost }) => ({ label, status: result, ...cost })));
