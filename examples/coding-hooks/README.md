# A face for local Claude Code or Codex

Optional Unix example, not an installer. It needs Bun and `mkfifo`, not an MCP
server, a model-issued call or an agent plugin. Nothing registers a hook.

**Try it offline first** from the repository root:

```sh
bun --no-env-file test examples/coding-hooks/test/
```

The synthetic sessions check both HTTP destinations with an injected sender.
The pipe test uses an owner-only FIFO in a fresh temporary directory. No
account, agent, API key or running relay is needed. The repository test command
also runs these fixtures. The Unix FIFO test is skipped on Windows.

## Optional connection

Use a dedicated face and one foreground reader per agent session. The reader
owns the heartbeat, so an individual hook never waits for an HTTP response.
In a private terminal, choose **one** reader command:

```sh
dir=$(mktemp -d)
mkfifo -m 600 "$dir/events"
printf 'Private FIFO: %s\n' "$dir/events"

# Local, unauthenticated loopback relay:
bun --no-env-file examples/coding-hooks/pipe.ts bridge "$dir/events" local

# Or hosted: replace alice with the claimed name. Supply AGENTFACE_API_KEY
# to the reader only, never to the agent, the hook command or hook settings.
bun --no-env-file examples/coding-hooks/pipe.ts bridge "$dir/events" alice
```

The local destination is `http://127.0.0.1:9999/api/state`. Hosted uses
`https://live.agentface.app/alice/api/state` with the reader's bearer header.
No arbitrary host or redirect is accepted. Both receive only fixed JSON, e.g.
`{"state":"working","emotion":"determined"}` or
`{"state":"alert","emotion":"concerned"}`. Activity timing and poses are
visible to viewers. HTTP state is last-writer-wins; the reader cannot detect
another writer or conditionally idle its updates.

If opting in, use the agent's **synchronous command** handler for the events
below, no matcher. Use absolute trusted paths and the printed FIFO path.
These are command strings, not shell commands to run with an open terminal
as stdin. Do not redirect raw hook input into the FIFO.

```text
/absolute/bun --no-env-file /repo/examples/coding-hooks/pipe.ts hook /private/events claude
/absolute/bun --no-env-file /repo/examples/coding-hooks/pipe.ts hook /private/events codex
```

Choose the corresponding command, not both. The command reads one JSON object
from stdin and emits no output or permission decision. The private FIFO carries
only the event category, local time and SHA-256 identifiers for correlation.
No prompts, paths, transcripts, messages, tool names, inputs, results, errors
or environment variables are copied. No transcript file is opened. A missing
reader or full FIFO drops the signal instead of buffering it on disk.

## Event map and limits

| Synchronous event | Effect |
| --- | --- |
| Both: `UserPromptSubmit` | Bind the first session, start a thinking turn. |
| Both: `PreToolUse`, `PostToolUse` | Working until the last matched tool returns, then thinking. Return does not mean success. |
| Both: `PermissionRequest` | Alert, not an approval. No tool ID is guaranteed; the next tool transition can replace this turn-level pose. |
| Both: `Stop`, `Interrupt`, `SessionEnd` | Happy for 2.5 s on normal stop; interrupt returns to idle; session end releases the face and retires this reader. |
| Claude only: `PostToolUseFailure`, `StopFailure` | Concern when the last tool fails; terminal API failure shows concern for 2.5 s. |
| Codex only: `PostModelRequest`, `PreModelRequest` | A failed model attempt shows concern; a retry resumes thinking. This is not a terminal turn failure. |

See the primary [Claude Code hook reference](https://code.claude.com/docs/en/hooks)
and [Codex local hook reference](https://developers.openai.com/codex/hooks/).
Codex does not document Claude's two failure hooks. Its `PostToolUse` can
include a nonzero shell exit; this adapter intentionally never examines
tool output to guess the result. Not all tools prompt. Cloud orchestration
is not a local command hook; a closed Codex tab need not fire `SessionEnd`.

Events require `session_id`, plus Claude's `prompt_id` or Codex's `turn_id`
for turn events and `tool_use_id` for tool pairs. Older clients missing IDs
will skip events. Signals marked with `agent_id` are ignored. Use synchronous
hooks: hook-start times reject reversed deliveries and signals over five
seconds old, but cannot reconstruct order before a command was invoked.
Duplicate starts, old turns and unrelated sessions cannot take over.

The reader samples every 100 ms; rapid changes coalesce and only the latest
pose survives an in-flight request (2 s timeout). Every 10 s it renews active
work, at most ten minutes without a real event. A longer silent turn needs a
new prompt. If the reader disappears, both default relays time out these
poses after roughly 30 s. The example deliberately avoids the indefinite
`waiting` state. Delivery is best effort; failed requests never block the agent.
