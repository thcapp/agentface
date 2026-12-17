import { describe, expect, test } from "bun:test";
import { renderUnclaimedHtml, renderViewerHtml } from "../src/viewer-pages.js";

describe("renderViewerHtml", () => {
	test("renders viewer with escaped values and expected websocket URL", () => {
		const html = renderViewerHtml("alice", "default", "wss://oface.io/alice/ws/viewer");
		expect(html).toContain('server="wss://oface.io/alice/ws/viewer"');
		expect(html).toContain('face="default"');
		expect(html).toContain("background: #0a0a0f");
		expect(html).not.toContain('volume="0"');
		expect(html).not.toContain('captions="off"');
	});

	test("a live source starts clear, muted and caption-free even before upgrade", () => {
		const html = renderViewerHtml("alice", "classic", "wss://live.agentface.app/alice/ws/viewer", { overlay: true });
		const tag = html.match(/<open-face[^>]*>/)?.[0] ?? "";
		expect(tag).toContain('style-variant="minimal"');
		expect(tag).toContain("audio-enabled");
		expect(tag).toContain('volume="0"');
		expect(tag).toContain('captions="off"');
		expect(html).toContain("background: transparent");
	});

	test("a failed appearance is reported off-stream without allowing script markup", () => {
		const notice = "Missing </script><b>example</b>";
		const live = renderViewerHtml("alice", "default", "/ws/viewer", { overlay: true, notice });
		expect(live).not.toContain('id="face-notice"');
		expect(live).not.toContain(notice);
		expect(live).toContain('console.warn("[open-face]", "Missing \\u003c/script>');
		const normal = renderViewerHtml("alice", "default", "/ws/viewer", { notice });
		expect(normal).toContain('id="face-notice" role="status">Missing &lt;/script&gt;');
	});
});

describe("renderUnclaimedHtml", () => {
	test("escapes user-controlled values", () => {
		const html = renderUnclaimedHtml('<script>alert("x")</script>', { address: 'live.test/<script>alert("x")</script>', claimUrl: "https://live.test" });
		expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
		expect(html).not.toContain('<script>alert("x")</script>');
	});
});
