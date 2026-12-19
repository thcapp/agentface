import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The relay's own pages show the current element name and load it from its own address.
for (const page of ["index.html", "dashboard.html"]) {
	test(`${page} uses <agent-face> from agent-face.js`, () => {
		const html = readFileSync(new URL(`../public/${page}`, import.meta.url), "utf8");
		expect(html).toContain("<agent-face");
		expect(html).toMatch(/src="\.?\/?agent-face\.js"/);
		expect(html).not.toContain("open-face");
	});
}
