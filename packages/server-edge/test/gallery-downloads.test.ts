import { expect, test } from "bun:test";
import { fakeCloudflare, fakeRoom, PACK } from "./fake-cloudflare.js";

const record = {
	id: "paper", name: "Paper Lantern", author: "Artist", authorType: "github", authorId: 41,
	createdAt: "2026-10-01", description: "", tags: ["organic"], downloads: 2, pack: PACK,
};
const path = "/api/gallery/paper";
const count = `${path}/download`;
const site = { host: "my.agentface.app", origin: "https://agentface.app" };

function fixture() {
	const cloud = fakeCloudflare({ "gallery:paper": record });
	const index = fakeRoom(cloud.env);
	const costs = { calls: 0, reads: 0, lists: 0 };
	cloud.env.FACE_ROOM.get = () => ({
		fetch: (url, init) => {
			costs.calls++;
			return index.fetch(new Request(url, init));
		},
	});
	const kv = cloud.env.FACE_REGISTRY;
	const { get, list } = kv;
	kv.get = (...args) => { costs.reads++; return get(...args); };
	kv.list = args => { costs.lists++; return list(args); };
	return { ...cloud, costs, index };
}

test("detail reads, including preview, Remix and direct GET, never touch the Gallery room", async () => {
	const { call, costs, index } = fixture();
	for (const suffix of ["", "?download=1", "?preview=1", ""]) {
		const result = await call("GET", path + suffix, site);
		expect(result.status).toBe(200);
		expect(result.body.pack).toEqual(PACK);
		expect(result.body).not.toHaveProperty("authorId");
	}
	expect(costs).toEqual({ calls: 0, reads: 4, lists: 0 });
	expect(index.counts.writes).toBe(0);
});

test("one write per explicit download, including before the first listing and during concurrent requests", async () => {
	const { call, costs, index, json } = fixture();
	expect((await call("POST", count, site)).body).toEqual({ downloads: 3 });
	expect(costs).toEqual({ calls: 1, reads: 1, lists: 0 });
	expect(index.counts.writes).toBe(1);
	const listing = async () => (await call("GET", "/api/gallery")).body[0].downloads;
	expect(await listing()).toBe(3);
	const { writes } = index.counts;
	const { reads } = costs;
	const events = await Promise.all(Array.from({ length: 4 }, () => call("POST", count)));
	expect(events.map(e => e.body.downloads).sort()).toEqual([4, 5, 6, 7]);
	expect(index.counts.writes - writes).toBe(4);
	expect(costs.reads).toBe(reads);
	expect(await listing()).toBe(7);
	expect((await call("GET", "/api/gallery?limit=1")).body.items[0].downloads).toBe(7);
	expect(json("gallery:paper")).toEqual(record);
});

test("foreign pages, invalid IDs, missing records and non-POSTs cannot count", async () => {
	const { call, costs, index } = fixture();
	expect((await call("POST", count, { ...site, origin: "https://other.example" })).status).toBe(403);
	expect((await call("GET", count, site)).status).toBe(405);
	expect((await call("OPTIONS", count, site)).status).toBe(204);
	expect((await call("POST", "/api/gallery/__index__/download", site)).status).toBe(400);
	expect(costs.calls).toBe(0);
	expect((await call("POST", "/api/gallery/unknown/download", site)).status).toBe(404);
	expect(index.counts.writes).toBe(0);
	expect(costs.lists).toBe(0);
});

test("unavailable counters do not prevent access to a published pack", async () => {
	const { call, env } = fixture();
	env.FACE_ROOM.get = () => { throw new Error("Offline"); };
	expect((await call("POST", count, site)).status).toBe(503);
	expect((await call("GET", path, site)).body.pack).toEqual(PACK);
});

test("owner totals survive reads, and stale KV cannot count or restore a deleted face", async () => {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("Artist", 41);
	const published = await cloud.call("POST", "/api/gallery", { cookie, body: { name: record.name, tags: record.tags, pack: PACK } });
	const id = published.body.id;
	const detail = `/api/gallery/${id}`;
	expect((await cloud.call("POST", `${detail}/download`)).body.downloads).toBe(1);
	expect((await cloud.call("GET", detail)).body.pack).toEqual(PACK);
	expect((await cloud.call("GET", "/api/account/gallery", { cookie })).body[0].downloads).toBe(1);
	const key = `gallery:${id}`;
	const stale = cloud.kv.get(key);
	if (!stale) throw new Error("Expected the submitted pack in storage");
	expect((await cloud.call("DELETE", `/api/account/gallery/${id}`, { cookie })).status).toBe(200);
	cloud.control.staleReads.set(key, stale);
	expect((await cloud.call("POST", `${detail}/download`)).status).toBe(404);
	expect((await cloud.call("GET", "/api/gallery")).body).toEqual([]);
});
