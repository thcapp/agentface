# @agentface/client

Control a local or hosted Agentface display over HTTP. This package is part of the Bun workspace, not an npm install.

## Usage

Run `bun install` at the repository root. From a TypeScript file there, use the relative import below. A workspace that declares this package as a dependency can import from `"@agentface/client"` instead.

```ts
import { AgentFaceClient } from "./packages/client/src/index.ts";

const face = new AgentFaceClient(process.env.FACE_URL || "http://127.0.0.1:9999", {
  apiKey: process.env.FACE_API_KEY,
});

await face.thinking("confused");
await face.speak("I found it!", { emotion: "happy", intensity: 0.8 });
```

Start a local server with `bun run dev` in another terminal. For a hosted face, set `FACE_URL` to `https://live.agentface.app/<name>`, without a query string or `/api` suffix. Keep `FACE_API_KEY` in the sending process, not in browser code or a viewer URL. The optional `timeout` is in milliseconds (default 5000).

## Borrow a character

```ts
await face.holdFace("owl", 8, { style: "trace", ms: 640 });
```

The promise resolves when the relay accepts the hold, not when Owl leaves. Pass a catalog ID and 1 to 3600 whole seconds. A second hold replaces the first without changing the saved character. Omit the third argument to cut, use `"blend"` for bodies and full-screen faces, or `"trace"` between heads. The option applies on return too.

## Speech and audio

`speaking(text?, amplitude?)` sets the mouth pose with `/api/state`. It does **not** start a new audio sequence. `speak(text, options?)` posts to `/api/speak`, replaces the previous line and returns `{ ok, seq }`. By default it sends `expectAudio: false` so a viewer with browser TTS enabled can speak immediately. The client does not synthesize audio.

If you have a WAV recording, append this to the example above. Use the returned `seq` for every chunk of the same line, in order. Each chunk is a complete base64-encoded WAV, without a data URL prefix.

```ts
const wav = await Bun.file("reply.wav").arrayBuffer();
const { seq } = await face.speak("Here it is.", { expectAudio: true });
try {
  await face.sendAudio(Buffer.from(wav).toString("base64"), seq);
} finally {
  await face.audioDone(seq);
}
```

Hosted viewers receive the pose and mouth movement by default. To share the recording and text with everyone watching, enable **Viewers hear the voice** and **Viewers see captions** for that address in [Account](https://agentface.app/account). Then open `https://live.agentface.app/<name>?audio=1&captions=1`. These URL options only change playback and display.

## API

| Method | Description |
|--------|-------------|
| `setState(update)` | Push partial state update |
| `reset()` | Reset to defaults |
| `getState()` | Read current state |
| `holdFace(pack, holdSeconds, transition?)` | Temporarily show a catalog character without interrupting the line |
| `health()` | Server health check |
| `thinking(emotion?)` | Set thinking state |
| `speaking(text?, amplitude?)` | Set speaking pose; default amplitude 0.6 |
| `speak(text, options?)` | Start a new line, optionally with state fields and `expectAudio` |
| `sendAudio(base64Wav, seq)` | Send a WAV chunk for that line |
| `audioDone(seq)` | End the line's audio stream |
| `listening()` | Set listening state |
| `idle()` | Set idle state |
