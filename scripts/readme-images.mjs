#!/usr/bin/env bun
// Draw the README pictures from the real packs: bun run readme:images
// Run `bun run build:element` first; the pictures use that bundle.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(await readFile(join(root, "faces/index.json"), "utf8"));
const bundle = await readFile(join(root, "packages/element/dist/open-face.js"), "utf8");
const load = async (pack) => JSON.parse(await readFile(join(root, "faces", pack.file), "utf8"));

const entries = [...manifest.community, ...manifest.official];
const definitions = await Promise.all(entries.map(load));
const classic = definitions[entries.findIndex((pack) => pack.id === "classic")];

// Give the cast a mix of moods so the sheet shows range, not 32 neutral stares.
const moods = ["happy", "neutral", "playful", "surprised", "proud", "skeptical", "excited"];
const sheets = {
	"cast.png": {
		columns: 8,
		tiles: definitions.map((definition, i) => ({ definition, emotion: moods[i % moods.length] })),
	},
	"bodies.png": {
		columns: 8,
		tiles: [
			["robot", "reacting", "excited"], ["tape", "listening", "happy"],
			["red-panda", "idle", "proud"], ["orbit", "puzzled", "confused"],
			["classic", "thinking", "playful"], ["frog", "reacting", "happy"],
			["owl", "idle", "skeptical"], ["peach", "listening", "happy"],
		].map(([id, state, emotion]) => ({
			definition: definitions[entries.findIndex(pack => pack.id === id)], state, emotion, body: "match",
		})),
	},
	"expressions.png": {
		columns: 6,
		labels: true,
		tiles: [
			{ state: "idle" }, { state: "thinking" }, { state: "listening" },
			{ state: "working" }, { state: "puzzled" }, { state: "sleeping" },
			{ emotion: "happy" }, { emotion: "surprised" }, { emotion: "sad" },
			{ emotion: "skeptical" }, { emotion: "frustrated" }, { emotion: "proud" },
		].map((pose) => ({ ...pose, definition: classic })),
	},
};

const browser = await chromium.launch();
try {
	const page = await browser.newPage();
	await page.route("http://readme.test/**", (route) =>
		route.request().url().endsWith("open-face.js")
			? route.fulfill({ contentType: "text/javascript", body: bundle })
			: route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
	);
	await page.goto("http://readme.test/");
	for (const [file, sheet] of Object.entries(sheets)) {
		const png = await page.evaluate(async ({ columns, labels, tiles }) => {
			const { renderFaceStill, withBody } = await import("http://readme.test/open-face.js");
			const width = 1600;
			const gap = 12;
			const size = Math.floor((width - gap * (columns - 1)) / columns);
			const row = size + (labels ? 44 : 0) + gap;
			const sheet = document.createElement("canvas");
			sheet.width = size * columns + gap * (columns - 1);
			sheet.height = row * Math.ceil(tiles.length / columns) - gap;
			const ctx = sheet.getContext("2d");
			const tile = document.createElement("canvas");
			tile.width = tile.height = size;
			tiles.forEach(({ definition, state, emotion, body }, i) => {
				const x = (i % columns) * (size + gap);
				const y = Math.floor(i / columns) * row;
				renderFaceStill(tile, body ? withBody(definition, body) : definition, { state, emotion });
				ctx.save();
				ctx.beginPath();
				ctx.roundRect(x, y, size, size, size * 0.1);
				ctx.clip();
				ctx.drawImage(tile, x, y);
				ctx.restore();
				if (!labels) return;
				// Mid-gray reads on GitHub's light and dark pages.
				ctx.fillStyle = "#7d8590";
				ctx.font = "600 24px sans-serif";
				ctx.textAlign = "center";
				ctx.fillText(state ?? emotion, x + size / 2, y + size + 31);
			});
			return sheet.toDataURL("image/png").split(",")[1];
		}, sheet);
		await writeFile(join(root, ".github", file), Buffer.from(png, "base64"));
		console.log(`.github/${file}`);
	}
} finally {
	await browser.close();
}
