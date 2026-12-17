# @agentface/filter

Turn provider responses into Agentface state updates. The filter returns data; it does not send it to a server.

## Usage

After `bun install`, from a TypeScript file in the repository root:

```ts
import { createFilter } from "./packages/filter/src/index.ts";

const filter = createFilter({
  provider: "claude",
  maxBubbleLength: 160,
  maxDetailLength: 500,
  maxStatusLength: 80,
});
const result = filter.process({
  content: [{ type: "text", text: "I found **two** matches." }],
});
console.log(result.displayText); // I found two matches.
console.log(result.category);    // display
```

Workspaces with an explicit dependency can import from `"@agentface/filter"`. Inspect `result.category` before sending `result.stateUpdate`: an `internal` message may still have raw text in `detail`. Cleaning and length limits do not redact sensitive information.

## Pipeline

```
Raw agent output → Extract → Classify → Detect Emotion → Summarize → Clean → StateUpdate
```

### Providers

| Provider | Extractor | Notes |
|----------|-----------|-------|
| Claude | `extractClaude()` | Content blocks, tool_use, thinking |
| OpenAI | `extractOpenAI()` | Chat + Responses API, tool_calls |
| Gemini | `extractGemini()` | Parts-based, functionCall |
| Ollama | `extractOllama()` | NDJSON streaming |

The pipeline defaults to `"claude"`. Choose `"openai"`, `"gemini"` or `"ollama"` for other providers. Use the standalone `extractAuto()` helper for shape detection; `"auto"` is not a `Provider` value.

### Emotion Detection

Hybrid pipeline:
1. **Pattern matching** (primary): 20+ regex rules mapping agent vocabulary to 13 emotions with calibrated intensity
2. **State inference**: tool name → face state + default emotion (e.g., Bash → working/determined)
3. **Blending**: multiple signals combined into primary + secondary emotion

### Text Cleaning

- Markdown stripping (headers, bold, lists → plain text)
- Discord noise removal (snowflake IDs, mentions, embeds)
- Sentence-boundary chunking for TTS (`chunkBySentence()`, `prepareForTTS()`)

### Length limits

| Setting | Default | Effect |
|---------|---------|--------|
| `maxBubbleLength` | Unlimited | Shortens cleaned display text at a sentence boundary when possible, then a word boundary |
| `maxDetailLength` | Unlimited | Shortens the original message text at a word boundary when possible |
| `maxStatusLength` | 80 | Limits the generated tool summary, including an ellipsis when shortened |

`displayText` falls back to status text when there is no display message, so a tool summary uses the status limit, not the bubble limit. `showThinking` defaults to `false`. Use `filter.setConfig(...)` to change settings between messages.

### Tool Summarization

Raw JSON → human-readable:
- `Bash` → "Running: git status"
- `Read` → "Reading: src/index.ts"
- `Edit` → "Editing: package.json"
- `Grep` → "Searching: handleAuth"
- `WebSearch` → "Searching: cloudflare workers pricing"
