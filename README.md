<p align="center">
  <a href="https://agentface.app">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset=".github/banner.png">
      <img src=".github/banner.webp" width="100%" alt="Agentface: six animated characters all react to the same JSON message, from thinking to speaking to sleeping">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://agentface.app"><b>Live demo</b></a> ·
  <a href="https://agentface.app/gallery"><b>Meet the characters</b></a> ·
  <a href="https://agentface.app/builder"><b>Build a face</b></a> ·
  <a href="https://agentface.app/docs/"><b>Docs</b></a>
</p>

<p align="center">
  <a href="https://github.com/thcapp/agentface/actions/workflows/ci.yml"><img src="https://github.com/thcapp/agentface/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

Agentface gives your AI agent a face. Send one message and watch the same character react in a browser window and an OBS overlay:

```json
{ "state": "thinking", "emotion": "skeptical" }
```

The viewer's device draws every frame. The [MIT-licensed](LICENSE) renderer and local relay are free to run, with no watermark, per-minute fee or idle charge. You can use any language that sends HTTP. Hosting is optional and has [usage limits](packages/server-edge/README.md); any external voice service you choose may charge separately.

## Put a face on a page

No install, no account, no server:

```html
<script type="module" src="https://agentface.app/agent-face.js"></script>

<agent-face face="robot" state="thinking" style="width: 320px; height: 320px"></agent-face>
```

Change its attributes and it animates to the new pose:

```js
const face = document.querySelector("agent-face");
face.setAttribute("state", "speaking");
face.setAttribute("emotion", "happy");
```

## Connect an agent

Run the face server with [Bun](https://bun.sh):

```bash
git clone https://github.com/thcapp/agentface.git
cd agentface
bun install
bun run dev
```

Open [Face in a browser](http://127.0.0.1:9999/?face=classic). For a second view on the same computer, add this URL as an OBS browser source:

```text
http://127.0.0.1:9999/?face=classic&bg=transparent&audio=0&captions=0
```

Add `&body=match` to the OBS URL to dress just that screen. Face gets overalls; switch to Robot and it gets a rover suit. Or use `&body=hoodie` to keep the same cut across characters.

Send this from another terminal. Both views should start thinking:

```bash
curl -X POST http://127.0.0.1:9999/api/state \
  -H "Content-Type: application/json" \
  -d '{"state":"thinking","emotion":"skeptical"}'
```

To borrow Robot for ten seconds without changing what the face is thinking:

```bash
curl -X POST http://127.0.0.1:9999/api/state \
  -H "Content-Type: application/json" \
  -d '{"type":"appearance","pack":"robot","holdSeconds":10,"transition":{"style":"blend"}}'
```

Both screens change and return on their own. Leave out `transition` for an instant cut. Try [Trace](protocol/v1/spec.md#live-appearance) between two illustrated heads, or Blend for a full-screen face or a body.

To show the same live face on your own page, point the element at the server:

```html
<script type="module" src="https://agentface.app/agent-face.js"></script>
<agent-face face="classic" server="ws://127.0.0.1:9999/ws/viewer"></agent-face>
```

There are other ways to drive it:

| From | How |
|---|---|
| **Claude and other MCP clients** | [`packages/mcp`](packages/mcp/) has 8 tools for expressions, gaze, winks and speech |
| **TypeScript** | [`packages/client`](packages/client/) wraps the HTTP API |
| **Raw model output** | [`packages/filter`](packages/filter/) turns Claude, OpenAI, Gemini or Ollama output into clean text and an emotion |
| **OpenClaw** | [`packages/plugin`](packages/plugin/) follows the agent's turns automatically |
| **LiveKit or Pipecat** | [Browser adapters](examples/voice-agents/) turn existing call events into poses and mouth motion locally |
| **Claude Code or Codex** | [Optional Unix hooks](examples/coding-hooks/) show activity without sending prompts, paths or tool results to the relay |
| **Anything else** | HTTP or WebSocket, described in the [protocol](protocol/v1/spec.md) |

> The default local relay listens on `127.0.0.1` and shares text and voice with connected viewers. Set `FACE_SHARE_CAPTIONS=0` and `FACE_SHARE_VOICE=0` to send just the pose and mouth movement. To listen beyond loopback, set `FACE_HOST=0.0.0.0` and `FACE_API_KEY`; sharing then defaults to off. [Relay settings](packages/server/README.md)

## Use a hosted face

If you'd rather not run a server, sign in at [agentface.app](https://agentface.app/#claim) with GitHub and claim a name. You get an API key for sending updates, and a public address such as `https://live.agentface.app/alice` that anyone can open. Keep the key secret:

```bash
export AGENTFACE_API_KEY=...   # the key from your account page
curl -X POST https://live.agentface.app/alice/api/state \
  -H "Authorization: Bearer $AGENTFACE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"state":"speaking","emotion":"happy"}'
```

Paste the **public address**, never the key, into OBS. By default the hosted viewer is transparent and silent. It gets the pose and a loudness track for lip sync, not the words or the recording. Add `?bg=face` for a background.

Choose what to share in [Account](https://agentface.app/account) for that address. **Everyone with the link can receive whatever you enable**, even on a muted screen.

| To show | Owner enables | Append to the viewer URL |
|---|---|---|
| Reply text | Viewers see captions (also shares any activity details sent) | `?captions=1` |
| Browser speech from text | Viewers see captions | `?tts=1` |
| Streamed WAV audio | Viewers hear the voice | `?audio=1` |

Viewer options cannot override the owner's settings. Your agent must supply the text or audio; the [OpenClaw plugin](packages/plugin/README.md) sends poses only by default. [All display options](packages/server-edge/README.md#obs-and-other-browser-sources)

## 11 states, 13 emotions

States say what the agent is doing. Emotions say how it feels about it. Any pair works together.

<img src=".github/expressions.png" width="100%" alt="One character shown idle, thinking, listening, working, puzzled, sleeping, happy, surprised, sad, skeptical, frustrated and proud">

| | |
|---|---|
| **States** | `idle` `thinking` `speaking` `listening` `reacting` `puzzled` `alert` `working` `sleeping` `waiting` `loading` |
| **Emotions** | `neutral` `happy` `sad` `confused` `excited` `concerned` `surprised` `playful` `frustrated` `skeptical` `determined` `embarrassed` `proud` |

Messages can also set `intensity`, gaze (`lookAt`), `progress` and `text`, or blend two emotions:

```json
{ "emotion": "happy", "emotionSecondary": "surprised", "emotionBlend": 0.4 }
```

## 32 characters

<a href="https://agentface.app/gallery"><img src=".github/cast.png" width="100%" alt="All 32 characters, including a robot, a lobster, a frog, a planet, a mushroom, a coffee cup and a cassette tape"></a>

Choose one by name, such as `<agent-face face="frog">`. Try all 32 in the [Expression Lab](https://agentface.app/lab), or hear the 31 voiced characters in the [Gallery](https://agentface.app/gallery).

### Optional bodies

<a href="https://agentface.app/builder?community=robot&amp;body=match"><img src=".github/bodies.png" width="100%" alt="Characters wearing Rover, Hoodie, Cub, Rocket, Overalls, Dino, Cloak and Bud, each with a different pose"></a>

All 32 start as portraits. Set `body="match"` for the artist's suggested body and colors, or pick one of [12 bodies](packages/element/README.md#optional-bodies). [Try Robot in the Builder](https://agentface.app/builder?community=robot&body=match) and switch between Think, Speak and Cheer to see how the arms move. Use `body="none"` to hide a custom pack's built-in body.

```html
<agent-face face="robot" body="match"></agent-face>
<agent-face face="frog" body="hoodie" outfit="snow"></agent-face>
```

Dress any of them with an outfit, such as `<agent-face face="frog" outfit="snow">`. There are six: `court`, `snow`, `magic`, `studio`, `sea` and `bloom`. In the [Builder](https://agentface.app/builder) you can also replace a drawn head with one of 23 plain shapes, from circle to cat, toast and sprout, and the features refit to it.

A character is a single `.face.json` file holding its artwork, colors, motion and personality, so you can make one without writing code. Start from an existing face in the [Builder](https://agentface.app/builder), or read the [face pack guide](https://agentface.app/docs/face-pack-guide). Then run `bun run check:face your.face.json`: it names settings the face would ignore and draws every state and emotion on one sheet.

## Speech

- **No setup:** add the `tts` attribute and the browser reads the text of incoming messages aloud while the face talks. Some browsers only allow sound after a click on the page.
- **Your own voice:** send WAV audio to the server and add `audio-enabled`. The mouth follows the sound.
- **Already playing audio in the browser?** Set `face.state = "speaking"` and call `const detach = face.attachLipSync(voiceNode)` before your output gain. An existing MediaStream works too. [Local audio and cleanup](packages/element/README.md#local-audio).

The [element guide](packages/element/README.md) covers speech, attributes and events.

## What's in this repo

| Package | What it does |
|---|---|
| [`renderer`](packages/renderer/) | Draws and animates faces on a canvas, with no dependencies |
| [`element`](packages/element/) | The `<agent-face>` web component (`<open-face>` also works) |
| [`server`](packages/server/) | Relays messages and audio to viewers |
| [`client`](packages/client/) | TypeScript client |
| [`mcp`](packages/mcp/) | MCP server |
| [`filter`](packages/filter/) | Cleans model output and detects emotion |
| [`plugin`](packages/plugin/) | OpenClaw plugin |
| [`server-edge`](packages/server-edge/) | The server for Cloudflare Workers |

The characters are in [`faces/`](faces/) and the message format is in [`protocol/v1/`](protocol/v1/). The packages are not on npm yet. Use a clone, or install a [verified local archive](scripts/RELEASE.md) if someone has built one for you.

With a server archive, run these in a new project outside the checkout. Replace the path with your file. **Both commands to launch the server need Bun on PATH.** The client libraries and Node MCP bridge do not start the server.

```sh
npm install --offline --ignore-scripts /path/to/agentface-server-0.1.0.tgz
npx --offline --no-install agentface
# Or, after the same install: bun x --no-install agentface
```

Open [Face](http://127.0.0.1:9999/?face=classic) and try the [first update](#connect-an-agent).

## Development

```bash
bun run dev            # build, then serve on :9999
bun run test           # unit tests
bun run typecheck      # all eight packages; output stays in .typecheck/
bun run lint:ci        # reject new Biome findings in source, tests and scripts
bun run check:face faces/community/owl.face.json  # name mistakes, draw every state and emotion
bun run qa:visual      # compare every character with its reference picture
bun run qa:characters  # live poses and head fit; add --full to check every head/pose combination
bun run qa:bodies      # check torso fit, Match, all cuts, small previews and reduced motion
bun run qa:lip-sync    # exercise caller-owned audio and relay handoff
bun run qa:viewers     # check reconnects, blocked playback and display scaling
bun run qa:release     # pack twice and verify clean installs outside this checkout
bun run readme:images  # redraw the pictures on this page
```

Use Bun 1.3.11 and `bun install --frozen-lockfile --ignore-scripts` to reproduce CI. After fixing existing lint findings, run `bun run lint:ci --update` and review the removals in `.github/biome-baseline.txt`. Do not baseline new findings.

The browser checks and `readme:images` need Chromium: `bunx playwright install chromium`. The animated banner also needs Python 3 with Pillow.

## Help and privacy

[Report a bug](https://github.com/thcapp/agentface/issues) or read
[how to report a security, privacy or content concern](SECURITY.md).
Never put a controller key, conversation or recording in a public issue.

## License

[MIT](LICENSE)
