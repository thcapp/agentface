// Exercise the README's two screens against the built viewer and a disposable
// in-process Bun relay. Never pick up an operator's saved look or credentials.
import { equal, ok, deepEqual } from "node:assert/strict";
import { chromium, type Page } from "playwright";

type Face = HTMLElement & {
	connected: boolean; state: string; emotion: string;
	textMouth: boolean;
	renderer: {
		geom: { bodyEnabled: boolean; bodyShape: string };
		current: { amplitude: number; mouthOpen: number };
		change?: { style: string };
	};
};

for (const key of Object.keys(process.env)) {
	if (key.startsWith("FACE_") || key.startsWith("OPENCLAW_")) delete process.env[key];
}
Object.assign(process.env, { FACE_PORT: "0", FACE_HOST: "127.0.0.1", FACE_SETTINGS_DB: ":memory:" });
const { server } = await import("../packages/server/src/index.js");
const base = `http://127.0.0.1:${server.port}`;
const socket = `ws://127.0.0.1:${server.port}/ws/viewer`;
const browser = await chromium.launch();
const errors: string[] = [];
const post = async (data: object, save = false) => {
	const result = await fetch(base + (save ? "/api/config" : "/api/state"), {
		method: save ? "PUT" : "POST", body: JSON.stringify(data),
	});
	equal(result.status, 200);
};
const hold = (pack: string, holdSeconds = 1) => post({ type: "appearance", pack, holdSeconds });
const look = (tab: Page, name: string) => tab.waitForFunction(
	name => document.querySelector("agent-face")?.getAttribute("loaded-face") === name,
	name, { timeout: 5000 },
);
const body = (tab: Page) => tab.locator("agent-face").evaluate(el => {
	const { bodyEnabled, bodyShape } = (el as Face).renderer.geom;
	return bodyEnabled ? bodyShape : null;
});
const talkingThrough = (tab: Page, name: string, style: string) => tab.waitForFunction(({ name, style }) => {
	const face = document.querySelector("agent-face") as Face;
	const { current, change } = face.renderer;
	return face.getAttribute("loaded-face") === name && change?.style === style &&
		face.state === "speaking" && face.textMouth && current.amplitude > .1 && current.mouthOpen > .05;
}, { name, style }, { timeout: 5000 });
const toggle = async (tab: Page, connect: boolean) => {
	await tab.locator("agent-face").evaluate((face, address) => {
		if (address) face.setAttribute("server", address);
		else face.removeAttribute("server");
	}, connect ? socket : null);
	await tab.waitForFunction(connected => (document.querySelector("agent-face") as Face).connected === connected, connect);
};

try {
	const launch = async (query: string) => {
		const tab = await browser.newPage({ viewport: { width: 480, height: 320 } });
		tab.on("pageerror", error => errors.push(error.message));
		await tab.route("**/*", route => route.request().url().startsWith(base + "/") ? route.continue() : route.abort());
		await tab.goto(base + "/?face=classic" + query);
		await look(tab, "classic");
		await tab.waitForFunction(() => (document.querySelector("agent-face") as Face).connected);
		return tab;
	};
	const [screen, obs] = await Promise.all([launch(""), launch("&bg=transparent&audio=0&captions=0&body=match")]);
	equal(await body(screen), null);
	equal(await body(obs), "overalls");
	equal(await obs.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), "rgba(0, 0, 0, 0)");
	await post({ state: "thinking", emotion: "skeptical" });
	for (const tab of [screen, obs]) {
		await tab.waitForFunction(() => {
			const face = document.querySelector("agent-face") as Face;
			return face.state === "thinking" && face.emotion === "skeptical";
		});
		await look(tab, "classic");
	}
	await obs.locator("agent-face").evaluate(face => face.setAttribute("outfit", "snow"));
	await hold("owl", 10);
	await Promise.all([look(screen, "owl"), look(obs, "owl")]);
	equal(await body(obs), "cloak");
	await toggle(obs, false);
	await toggle(obs, true);
	await hold("frog");
	await Promise.all([look(screen, "frog"), look(obs, "frog")]);
	equal(await body(obs), "dino");
	await toggle(obs, false);
	await look(screen, "classic");
	await look(obs, "frog");
	await toggle(obs, true);
	await look(obs, "classic");
	equal(await body(obs), "overalls");
	equal(await obs.locator("agent-face").getAttribute("outfit"), "snow");
	await hold("owl");
	await look(obs, "owl");
	await post({ face: "robot" }, true);
	await Promise.all([look(screen, "robot"), look(obs, "robot")]);
	await toggle(obs, false);
	await toggle(obs, true);
	await post({ state: "waiting" });
	await obs.waitForFunction(() => (document.querySelector("agent-face") as Face).state === "waiting");
	await look(obs, "robot");
	equal(await body(screen), null);
	equal(await body(obs), "rover");
	ok(!await obs.locator("agent-face").getAttribute("outfit"));
	// The same request should trace a bare head but keep each OBS body attached.
	const speech = await fetch(`${base}/api/speak`, {
		method: "POST", body: JSON.stringify({
			text: "Robot and Owl keep talking as they trade places. ".repeat(4), textDuration: 6000, expectAudio: false,
		}),
	});
	equal(speech.status, 200);
	await post({ type: "appearance", pack: "owl", holdSeconds: 2, transition: { style: "trace", ms: 900 } });
	for (const name of ["owl", "robot"]) {
		await Promise.all([talkingThrough(screen, name, "trace"), talkingThrough(obs, name, "blend")]);
		equal(await obs.locator("agent-face").evaluate(el =>
			el.shadowRoot?.querySelector("canvas")?.getContext("2d")?.getImageData(0, 0, 1, 1).data[3]), 0);
	}
	await Promise.all([screen, obs].map(tab => tab.waitForFunction(() => !(document.querySelector("agent-face") as Face).renderer.change)));
	await post({ state: "waiting" });
	deepEqual(errors, []);
	console.log("PASS two local screens, transparent OBS with matching bodies, overlapping holds, reconnect, permanent choice and speech through a morph and back");
} finally {
	await browser.close();
	server.stop(true);
}
