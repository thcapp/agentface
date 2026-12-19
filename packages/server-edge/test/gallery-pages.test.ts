import { expect, test } from "bun:test";
import { fakeCloudflare, fakeRoom, PACK } from "./fake-cloudflare.js";

function record(id: string, day: number) {
	return {
		id, name: `Face ${id}`, author: "Artist", authorId: 42, authorType: "github",
		createdAt: new Date(day * 86400000).toISOString(), tags: ["cute"], description: "Hello", downloads: 0, pack: PACK,
	};
}

test("Gallery pagination is opt-in, key ordered, exclusive and public", async () => {
	const cloud = fakeCloudflare({
		"gallery:z": record("z", 1), "gallery:alpha": record("alpha", 2), "gallery:m": record("m", 3),
	});
	const legacy = await cloud.call("GET", "/api/gallery");
	expect(legacy.body.map((row: { id: string }) => row.id)).toEqual(["z", "alpha", "m"]);
	const first = await cloud.call("GET", "/api/gallery?limit=2");
	expect(first.status).toBe(200);
	expect(first.body.next).toBe("m");
	expect(first.body.items).toEqual(legacy.body.slice(1));
	expect(first.body.items[0]).not.toHaveProperty("authorId");
	expect(first.body.items[0]).not.toHaveProperty("pack");
	const last = await cloud.call("GET", "/api/gallery?limit=2&after=m");
	expect(last.body).toEqual({ items: [legacy.body[0]], next: null });
	expect((await cloud.call("GET", "/api/gallery?limit=2&after=z")).body).toEqual({ items: [], next: null });
});

test("Invalid Gallery pages do not fall back to full listings", async () => {
	const cloud = fakeCloudflare();
	for (const query of ["limit=0", "limit=501", "limit=-1", "limit=1.5", "limit=", "limit=20&after=entry:bad", "limit=1&after="]) {
		expect((await cloud.call("GET", `/api/gallery?${query}`)).status).toBe(400);
	}
});

test("A warm 4500-face listing reads at most one extra row per page", async () => {
	const cloud = fakeCloudflare();
	const stored: Record<string, unknown> = { galleryReady: true };
	for (let i = 4499; i >= 0; i--) {
		const id = `face-${String(i).padStart(4, "0")}`;
		const { pack, ...row } = record(id, i);
		stored[`entry:${id}`] = row;
	}
	const index = fakeRoom(cloud.env, {}, stored);
	cloud.env.FACE_ROOM.get = () => ({ fetch: (url, init) => index.fetch(new Request(url, init)) });
	let after: string | null = null;
	const ids = [];
	do {
		const url: string = `/api/gallery?limit=500${after ? `&after=${after}` : ""}`;
		const { body } = await cloud.call("GET", url);
		expect(body.items).toHaveLength(500);
		ids.push(...body.items.map((row: { id: string }) => row.id));
		after = body.next;
	} while (after && ids.length < 4500);
	expect(after).toBeNull();
	expect(new Set(ids).size).toBe(4500);
	expect(index.counts.listed).toBe(4508);
});
