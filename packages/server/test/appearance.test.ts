import { expect, test } from "bun:test";
import { parseHold, remaining } from "../src/appearance.js";

const allowed = new Set(["owl"]);
const request = { type: "appearance", pack: "owl", holdSeconds: 9 };

test("the default stays wire compatible and the clock never sends an expired hold", () => {
	const hold = parseHold(request, allowed);
	if (!hold) throw Error("Valid request rejected");
	expect(hold).not.toHaveProperty("transition");
	expect(remaining(hold, hold.until - 9000)).toEqual(request);
	expect(remaining(hold, hold.until - 1)).toEqual({ ...request, holdSeconds: 1 });
	expect(remaining(hold, hold.until)).toBeNull();
	expect(remaining(null)).toBeNull();
});

test("a valid style is copied with the hold, independent of the caller", () => {
	for (const style of ["cut", "blend", "trace"]) {
		for (const transition of [{ style }, { style, ms: 0 }, { style, ms: 2000 }]) {
			const hold = parseHold({ ...request, transition }, allowed);
			if (!hold) throw Error("Valid transition rejected");
			const expected = { ...transition };
			transition.style = "other";
			expect(remaining(hold, hold.until - 8500)).toEqual({ ...request, transition: expected });
		}
	}
});

test("unknown options, non-integral durations and non-finite numbers refuse the whole hold", () => {
	const badMs = [-1, 2001, 0.5, Number.NaN, Number.POSITIVE_INFINITY, null, false, "560", {}, []];
	for (const transition of [null, false, [], "blend", {}, { ms: 100 }, { style: "fade" },
		{ style: "Trace" }, { style: "cut", duration: 0 }, ...badMs.map(ms => ({ style: "trace", ms }))]) {
		expect(parseHold({ ...request, transition }, allowed)).toBeNull();
	}
});
