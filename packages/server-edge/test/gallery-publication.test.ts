import { expect, test } from "bun:test";
import { PACK, fakeCloudflare } from "./fake-cloudflare.js";

test("publication links open the submitted face in the gallery's namespaced detail view", async () => {
	const cloud = fakeCloudflare();
	const { status, body } = await cloud.call("POST", "/api/gallery", {
		cookie: cloud.signIn("artist"),
		body: { name: "Paper Lantern", author: "Test Artist", tags: ["organic"], pack: PACK },
	});
	expect(status).toBe(201);
	const url = new URL(body.url);
	expect(url.origin).toBe("https://agentface.app");
	expect(url.pathname).toBe("/gallery");
	expect(new URLSearchParams(url.hash.slice(1)).get("pack")).toBe(`gallery:${body.id}`);
	expect(cloud.json(`gallery:${body.id}`).pack).toEqual(PACK);
});
