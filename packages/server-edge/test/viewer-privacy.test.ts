// A hosted face's viewer link is public. What reaches it is the owner's choice.
import { expect, test } from "bun:test";
import worker from "../src/worker.js";
import { fakeCloudflare, PACK } from "./fake-cloudflare.js";

const OWNER = "alice-gh";
async function claimed() {
	const cloud = fakeCloudflare();
	const result = await cloud.call("POST", "/api/claim", { cookie: cloud.signIn(OWNER), body: { username: "alice" } });
	expect(result.status).toBe(200);
	return { ...cloud, key: result.body.apiKey as string };
}

/** A tenth of a second of 16-bit tone. */
function clip(): Uint8Array {
	const samples = 1600;
	const bytes = new Uint8Array(44 + samples * 2);
	const view = new DataView(bytes.buffer);
	const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
	text(0, "RIFF"); view.setUint32(4, 36 + samples * 2, true); text(8, "WAVEfmt ");
	view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
	view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
	view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, samples * 2, true);
	for (let i = 0; i < samples; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i / 16000 * 2 * Math.PI * 200) * 6000), true);
	return bytes;
}
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** A tool call, a spoken line and its audio, both as a WAV file and as JSON. */
async function speakSecret(cloud: Awaited<ReturnType<typeof claimed>>) {
	const { key } = cloud;
	await cloud.call("POST", "/alice/api/state", { key, body: { state: "working", detail: "Calling: read_file ~/diary.txt" } });
	await cloud.call("POST", "/alice/api/speak", { key, body: { text: "Your PIN is 4321", emotion: "happy" } });
	await worker.fetch(new Request("https://oface.io/alice/api/audio", {
		method: "POST", headers: { "Content-Type": "audio/wav", Authorization: `Bearer ${key}` }, body: clip(),
	}), cloud.env as never);
	await cloud.call("POST", "/alice/api/audio", { key, body: { data: base64(clip()) } });
}

function share(cloud: ReturnType<typeof fakeCloudflare>, config: Record<string, unknown>) {
	return cloud.call("PUT", "/alice/api/config", { cookie: cloud.signIn(OWNER), body: { config } });
}

test("viewers of a new face see the pose and a moving mouth, but no words and no voice", async () => {
	const cloud = await claimed();
	const seen = cloud.watch("alice");
	await speakSecret(cloud);

	const sent = JSON.stringify(seen);
	expect(sent).not.toContain("4321");
	expect(sent).not.toContain("diary");
	expect(sent).not.toContain(base64(clip()).slice(60, 120));
	expect(seen.filter(m => m.type === "state").map(m => m.state)).toEqual(["working", "speaking"]);
	expect(seen.some(m => m.type === "audio")).toBe(false);
	const tracks = seen.filter(m => m.type === "audio-level");
	expect(tracks).toHaveLength(2);
	for (const track of tracks) {
		expect(track.frameMs).toBe(50);
		expect(track.levels).toHaveLength(2);
		expect(track.levels[0]).toBeGreaterThan(0.2);
	}
	expect(JSON.stringify((await cloud.call("GET", "/alice/api/state")).body)).not.toContain("4321");
});

test("the owner can share captions and voice, and take them back at once", async () => {
	const cloud = await claimed();
	const seen = cloud.watch("alice");
	expect((await share(cloud, { captions: true, voice: true })).status).toBe(200);
	expect(seen).toEqual([]);
	await speakSecret(cloud);
	expect(seen.find(m => m.type === "state" && m.text)?.text).toBe("Your PIN is 4321");
	expect(seen.find(m => m.type === "state" && m.detail)?.detail).toContain("diary");
	expect(seen.filter(m => m.type === "audio").map(m => m.data)).toEqual([base64(clip()), base64(clip())]);

	// Taking captions back applies to viewers that are already watching.
	expect((await share(cloud, { captions: false })).status).toBe(200);
	seen.length = 0;
	await speakSecret(cloud);
	expect(JSON.stringify(seen)).not.toContain("4321");
	expect(seen.filter(m => m.type === "audio")).toHaveLength(2);
});

test("a removed Gallery pack cannot block revocation or turn a sharing edit into a face swap", async () => {
	const cloud = await claimed();
	const seen = cloud.watch("alice");
	cloud.kv.set("gallery:paper", JSON.stringify({ id: "paper", pack: PACK }));
	expect((await share(cloud, { pack: "gallery:paper", captions: true, voice: true })).status).toBe(200);
	expect(seen).toMatchObject([{ type: "appearance", pack: PACK }]);
	cloud.kv.delete("gallery:paper");
	seen.length = 0;

	expect((await share(cloud, { captions: false, voice: false })).status).toBe(200);
	expect(seen).toEqual([]);
	expect(cloud.json("face:alice").config).toEqual({ pack: "gallery:paper", captions: false, voice: false });
	for (const sleep of [false, true]) {
		if (sleep) await cloud.sleep("alice");
		seen.length = 0;
		await speakSecret(cloud);
		expect(seen.filter(m => m.type === "state").map(m => [m.text, m.detail])).toEqual([[null, null], [null, null]]);
		expect(seen.filter(m => m.type === "audio-level")).toHaveLength(2);
		expect(seen.some(m => m.type === "audio")).toBe(false);
	}

	expect((await share(cloud, { pack: "gallery:missing", voice: true })).status).toBe(400);
	expect(cloud.json("face:alice").config.voice).toBe(false);
});

test("the choice survives the room sleeping", async () => {
	const cloud = await claimed();
	await share(cloud, { captions: true });
	await cloud.sleep("alice");
	const seen = cloud.watch("alice");
	await speakSecret(cloud);
	expect(seen.some(m => m.text === "Your PIN is 4321")).toBe(true);
	expect(seen.some(m => m.type === "audio")).toBe(false);

	await share(cloud, { captions: false });
	await cloud.sleep("alice");
	seen.length = 0;
	await speakSecret(cloud);
	expect(JSON.stringify(seen)).not.toContain("4321");
});

test("a late private recording cannot animate the next line after a room sleep", async () => {
	const cloud = await claimed();
	const speak = async () => (await cloud.call("POST", "/alice/api/speak", { key: cloud.key, body: {} })).body.seq;
	const first = await speak();
	const second = await speak();
	await cloud.sleep("alice");
	const seen = cloud.watch("alice");
	for (const seq of [first, second]) {
		await cloud.call("POST", "/alice/api/audio", { key: cloud.key, body: { seq, data: base64(clip()) } });
	}
	expect(seen.map(m => [m.type, m.seq])).toEqual([["audio-level", second]]);
});

test("releasing an idle face retires its audio even across sleep and reconnect", async () => {
	const cloud = await claimed();
	await share(cloud, { captions: true, voice: true });
	const seen = cloud.watch("alice");
	const line = await cloud.call("POST", "/alice/api/speak", { key: cloud.key, body: { text: "Earlier line" } });
	const seq = line.body.seq;
	const data = base64(clip());
	await cloud.call("POST", "/alice/api/audio", { key: cloud.key, body: { seq, data } });
	expect(seen.at(-1).type).toBe("audio");
	await cloud.call("POST", "/alice/api/state", { key: cloud.key, body: { state: "idle" } });
	expect(seen.at(-1).state).toBe("idle");
	seen.length = 0;
	await cloud.sleep("alice");
	const account = { cookie: cloud.signIn(OWNER), host: "my.agentface.app" };
	expect((await cloud.call("DELETE", "/api/account/claims/alice", account)).status).toBe(200);
	expect(seen[0]).toMatchObject({ type: "audio-seq", expectAudio: false });
	expect(seen[0].seq).toBeGreaterThan(seq);

	await cloud.sleep("alice");
	const claim = await cloud.call("POST", "/api/claim", { cookie: cloud.signIn("next-owner"), body: { username: "alice", face: "robot" } });
	expect(claim.status).toBe(200);
	const key = claim.body.apiKey;
	const { socket } = await cloud.connectViewer("alice");
	expect(socket?.sent).toEqual([
		expect.objectContaining({ type: "state", state: "idle", text: null, detail: null, amplitude: 0 }),
		{ type: "appearance", pack: "robot" },
	]);
	// Even a rejoining viewer without the interruption frame must not animate a late chunk.
	expect((await cloud.call("POST", "/alice/api/audio", { key, body: { data, seq } })).status).toBe(200);
	expect(socket?.sent).toHaveLength(2);
	await cloud.call("POST", "/alice/api/audio", { key, body: { data } });
	expect(socket?.sent.at(-1)).toMatchObject({ type: "audio-level", seq: seen[0].seq });
});

test("only true or false are accepted", async () => {
	const cloud = await claimed();
	expect((await share(cloud, { captions: "yes" })).status).toBe(400);
	expect((await share(cloud, { voice: 1 })).status).toBe(400);
	expect((await cloud.call("GET", "/alice/api/config")).body.config.captions).toBeUndefined();
});
