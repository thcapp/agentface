# Build and test local packages

The source workspaces are private. Build from a clean checkout and use the
archives, not a workspace directory or a copied TypeScript tree. The Worker
is a separate deployment, not an eighth package for installation.

## Prepare a candidate

Verified on Linux x86-64 with Bun 1.3.11, Node 22.22.2, npm 10.9.7,
TypeScript 5.9.3 and Playwright 1.58.2. These are tested versions, not
minimums. Install dependencies and the Playwright Chromium browser first.

```sh
bun install --frozen-lockfile --ignore-scripts
bunx playwright install chromium
bun run lint:ci
bun run typecheck
bun run test
bun run qa:release
(cd dist/release && sha256sum -c SHA256SUMS)
```

`build:release` alone stages seven directories in `dist/release/packages/`.
`qa:release` also packs twice, compares fingerprints within each packer,
and installs each tarball in a separate temporary consumer with networking
disabled for the package manager. It checks imports, declarations, plugin
registration, the Node MCP executable, a named browser embed and a Bun
relay update. It does not test a real OpenClaw process or contact a registry.

The generated `dist/release/` is replaced on each build. Do not put work
there. Keep the reviewed archives, source commit and checksum list together
outside the build directory. A matching version alone does not identify
the bytes. Nothing in these commands publishes a package.

## Run without a checkout

Use a trusted archive from `dist/release/npm/` or `dist/release/bun/` and
verify its checksum against the reviewed list. In an empty project outside
the checkout, replace the example path with the absolute path to the archive.

```sh
npm install --offline --ignore-scripts /path/to/agentface-server-0.1.0.tgz
npx --offline --no-install agentface
# Alternative launcher after installation:
# bun x --no-install agentface
```

Or install the same archive with `bun install --offline --ignore-scripts /path/to/agentface-server-0.1.0.tgz`.
The server uses Bun's HTTP, WebSocket and SQLite APIs. Both launchers need
Bun on PATH; npx locates the program, it does not replace Bun with Node.
With the default local settings, open
[Face](http://127.0.0.1:9999/?face=classic) and run in a second terminal:

```sh
curl -X POST http://127.0.0.1:9999/api/state \
  -H 'Content-Type: application/json' \
  -d '{"state":"waiting","emotion":"happy"}'
```

The browser should show a happy, waiting face. The server only listens on
this machine by default. Read the [viewer sharing defaults](../SECURITY.md)
before adding the link to a stream.

## Choose the right artifact

| Archive | What to run or import |
| --- | --- |
| server | `agentface` (Bun); the relay and viewer |
| mcp | `npx --offline --no-install agentface-mcp` (Node); stdio bridge to a running relay |
| client | `import { AgentFaceClient } from "@agentface/client"` |
| filter | `import { createFilter } from "@agentface/filter"` |
| renderer | `import { FaceRenderer } from "@agentface/renderer"`; pack resolution in `@agentface/renderer/pack-resolver` |
| element | Browser module and matching character catalog |
| plugin | Standalone OpenClaw plugin with filter included; review and enable it separately |

Install an individual library tarball using the same command as the server
with the filename changed. The client, filter and renderer do not listen on
a port or start a model.

## Pin a browser embed

The public script URL follows new releases. To pin your own embed, copy
`agent-face.js` **and the entire sibling `faces/` tree** from the element
package into a directory named after the reviewed archive digest. Serve that
directory without replacing its contents. Replace `RELEASE_ID` below.

```html
<script type="module" src="/vendor/agentface/RELEASE_ID/agent-face.js"></script>
<agent-face face="classic"></agent-face>
```

Default is embedded. Named faces also load JSON. For Face, verify that
`faces/index.json` and `faces/community/classic.face.json` come from the
same directory and the element reports `loaded-face="classic"`. A missing
pack can fall back to Default or another copy served by the page. For a
separate asset origin, enable CORS on both the module and the JSON.
