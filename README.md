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

Agentface gives your AI agent a face. Your agent sends a small JSON message saying what it is doing and how it feels, and an animated character acts it out in the browser.

```json
{ "state": "thinking", "emotion": "skeptical" }
```

It works with any language that can send an HTTP request, and on any screen that can open a web page.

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

Open <http://localhost:9999>, then send it a message from another terminal on the same machine:

```bash
curl -X POST http://localhost:9999/api/state \
  -H "Content-Type: application/json" \
  -d '{"state":"speaking","emotion":"happy","text":"Hello!"}'
```

Every open viewer updates at once. To show the same live face on your own page, point the element at the server:

```html
<script type="module" src="https://agentface.app/agent-face.js"></script>
<agent-face server="ws://localhost:9999/ws/viewer"></agent-face>
```

There are other ways to drive it:

| From | How |
|---|---|
| **Claude and other MCP clients** | [`packages/mcp`](packages/mcp/) has 8 tools for expressions, gaze, winks and speech |
| **TypeScript** | [`packages/client`](packages/client/) wraps the HTTP API |
| **Raw model output** | [`packages/filter`](packages/filter/) turns Claude, OpenAI, Gemini or Ollama output into clean text and an emotion |
| **OpenClaw** | [`packages/plugin`](packages/plugin/) follows the agent's turns automatically |
| **Anything else** | HTTP or WebSocket, described in the [protocol](protocol/v1/spec.md) |

> The server listens on this computer only (`127.0.0.1`). To reach it from other machines, set `FACE_HOST=0.0.0.0` and `FACE_API_KEY`; it refuses to open up without a key. Docker Compose publishes on `127.0.0.1` and needs `FACE_API_KEY` set.

## Use a hosted face

If you'd rather not run a server, sign in at [agentface.app](https://agentface.app/#claim) with GitHub and claim a name. You get an API key for sending updates, and a public address such as `https://live.agentface.app/alice` that anyone can open. Keep the key secret:

```bash
export AGENTFACE_API_KEY=...   # the key from your account page
curl -X POST https://live.agentface.app/alice/api/state \
  -H "Authorization: Bearer $AGENTFACE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"state":"speaking","emotion":"happy"}'
```

Open the address on any screen. In OBS or another streaming app, add it as a browser source: the face comes with no background, no sound and no captions, and its mouth still moves while it talks. Add `?audio=1` to play audio you stream to it, `?tts=1` to have the browser read message text aloud, `?captions=1` to show the text, or `?bg=face` for a background. Muting only changes what that screen shows: everything you send is public at that address. The [edge server guide](packages/server-edge/README.md) has every option.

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

Choose one by name, such as `<agent-face face="frog">`. The [Gallery](https://agentface.app/gallery) shows them all live, with voices and sounds to try.

A character is a single `.face.json` file holding its artwork, colors, motion and personality, so you can make one without writing code. Start from an existing face in the [Builder](https://agentface.app/builder), or read the [face pack guide](https://agentface.app/docs/face-pack-guide).

## Speech

- **No setup:** add the `tts` attribute and the browser reads the text of incoming messages aloud while the face talks. Some browsers only allow sound after a click on the page.
- **Your own voice:** send WAV audio to the server and add `audio-enabled`. The mouth follows the sound.

The [element guide](packages/element/README.md) covers both, along with every attribute and event.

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

The characters are in [`faces/`](faces/) and the message format is in [`protocol/v1/`](protocol/v1/). The packages are not on npm yet, so use them from a clone.

## Development

```bash
bun run dev            # build, then serve on :9999
bun run test           # unit tests
bun run typecheck      # renderer and element types
bun run qa:visual      # compare every character with its reference picture
bun run readme:images  # redraw the pictures on this page
```

`qa:visual` and `readme:images` need Chromium: `bunx playwright install chromium`. The animated banner also needs Python 3 with Pillow.

## License

[MIT](LICENSE)
