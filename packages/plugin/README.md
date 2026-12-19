# @agentface/plugin

Animate Agentface from OpenClaw turns. The plugin ID is `openface`.

## Install

From the repository root with Bun and OpenClaw installed (tested with OpenClaw 2026.12.14):

```bash
bun install
bun run build:plugin
openclaw plugins validate --root ./packages/plugin/dist
openclaw plugins install --link ./packages/plugin/dist
openclaw plugins inspect openface --runtime --json
```

Review the local source and the [conversation read request](https://docs.openclaw.ai/plugins/manifest/capabilities) before accepting. The plugin needs it for `before_agent_run` and `agent_end`. Check that inspection reports both under `typedHooks` and no blocked-hook warnings. The package is named `@agentface/plugin`, but OpenClaw uses the manifest ID `openface`.

Keep the linked folder in place. It bundles `@agentface/filter`; the source folder alone cannot run outside this workspace. After code changes, rebuild with `bun run build:plugin` and reload the plugin in OpenClaw. For a local display, run `bun run dev` in a separate terminal, open [the dashboard](http://127.0.0.1:9999/dashboard) and send a message through your configured OpenClaw gateway.

## Configure

Merge these defaults into `~/.openclaw/openclaw.json`. Keep the installer's existing plugin paths and approvals:

```json
{
  "plugins": {
    "entries": {
      "openface": {
        "enabled": true,
        "config": {
          "face_url": "http://127.0.0.1:9999",
          "face_api_key": "",
          "tts_enabled": false,
          "tts_url": "http://127.0.0.1:9200",
          "share_captions": false,
          "share_activity": false
        }
      }
    }
  }
}
```

For a hosted face set `face_url` to `https://live.agentface.app/<name>` and provide `face_api_key` privately. Use the base URL, not a dashboard link, query string or `/api` route. Never put the key in a viewer link.

**By default the face gets the pose only**: listening, thinking, working, speaking and the mood of the reply. What the person typed, which tools ran and what the agent said stay off the face, so a public OBS link or hosted address shows nothing private.

- `share_captions: true` sends the cleaned reply text, so the face can show captions or read it aloud with the browser's voice.
- `share_activity: true` sends fixed labels such as "Message received", "Reading a file" or "Using a tool". Activity never includes message text, commands, paths, tool names or arguments.

These settings control what the **plugin sends**. For a hosted address, [Account](https://agentface.app/account) separately controls what **everyone watching receives**. **Viewers see captions** shares both text and activity details if supplied. **Viewers hear the voice** shares recordings instead of just mouth movement. Both are off by default on hosted faces; the local loopback relay shares both by default.

With `tts_enabled`, the reply also goes directly to your TTS server, even with captions off. Only enable TTS for a service you trust with reply text and the face key.

## How It Works

| Agent Event | Face State |
|-------------|-----------|
| `message_received` | listening |
| `before_agent_run` | thinking |
| `before_tool_call` | working (fixed category only with `share_activity`) |
| `after_tool_call` | thinking |
| `agent_end` | speaking + emotion (reply text only with `share_captions`) |
| `session_start` | idle + happy |
| `session_end` | sleeping |
| `gateway_start` | idle |

### Single Authority Model

- **This plugin** owns state transitions — it's the only thing that pushes `speaking`
- **TTS server** owns audio delivery — just streams WAV chunks
- **Viewer** moves the mouth using the waveform or the relay's loudness track

The `message_sending` hook is intentionally not used — it caused duplicate speaking pushes. `agent_end` is the single authority for the speaking transition.

### Delivery

- Updates are sent one at a time and in order. Only the newest waiting state is kept, so a retry never overwrites a later state.
- State and speech requests can retry once after a network or response parsing error, HTTP 429 or HTTP 503. Timeouts are not retried.
- Each turn cancels timers left by the previous one. During long work the state is refreshed every 20 seconds for up to 30 minutes.
- Only a successful final assistant reply is eligible for speech. The plugin matches completions by run ID, then by available session identifiers. Overlapping runs it cannot distinguish stay silent. Without paired hooks or IDs it cannot reliably identify late or duplicate completions.
- `agent_end` awaits `/api/speak` and uses the returned `seq`. If it fails, the face returns to idle.
- With TTS on, the plugin sends `{text, seq, faceUrl, faceApiKey?}` to `/tts/speak`. The speech text is limited to 500 characters, and must contain a letter or digit outside code blocks. The TTS service must deliver matching WAV audio to the face; this plugin does not synthesize it.
- `faceApiKey` is sent only to a TTS server on this machine or over HTTPS.

### What Gets Filtered

- Replies from turns OpenClaw marks as `cron`, `heartbeat` or `memory`
- The silent markers `HEARTBEAT_OK` and `NO_REPLY`, and raw JSON tool output
- Short operational text such as "token synced" or "done", but only when no person is known to be waiting. After `message_received`, short replies like "Yes." are spoken.
- Internal tools (memory, Discord sync, message polling)

## Troubleshooting

- No thinking or replies: inspect the hooks above. An explicit `plugins.entries.openface.hooks.allowConversationAccess: false` blocks them even after approval. If you use an allowlist, include `openface`.
- Face never speaks: confirm `face_url` and `face_api_key`, then check the sender and owner settings above. Use `?audio=1` on the viewer to play shared audio or `?tts=1&captions=1` for browser speech from shared text.
- TTS audio plays but lip sync desyncs: ensure TTS echoes plugin-provided `seq` to `/api/audio` and `/api/audio-done`.
- Frequent idle fallbacks: indicates `/api/speak` failures/timeouts; check server logs and network path.
