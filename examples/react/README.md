# Agentface in React 18 and 19

[Example.tsx](./Example.tsx) uses `<agent-face>` directly. No wrapper, relay,
credentials or React dependency in the element are needed.

## Try it

Use a separate React + React DOM TypeScript app with matching React types,
the automatic JSX transform and an ESM bundler that supports dynamic imports.
Use the [local release archive](../../scripts/RELEASE.md), not the private
workspace directory. From the **consumer** directory:

```sh
npm install --offline --ignore-scripts /path/to/agentface-element-0.1.0.tgz
```

Place `Example.tsx` beside your app entry and render it, for example:

```tsx
import { StrictMode } from "react";
import Example from "./Example";

export default function App() {
  return <StrictMode><Example /></StrictMode>;
}
```

**Think** and **Rest** change the state and emotion. The output follows the
native `face-state-change` event, not the button click. **Greet** calls
`setText` through the element ref. The default face is embedded. For named
packs, serve the archive's `faces/` alongside the emitted element module or
relative to the page's base URL.

## Why wait for the import?

- Use `import type` for declarations. A runtime import on Node fails with
  `HTMLElement is not defined`. The browser import registers the tag itself.
- The server and first client render reserve the same space. Rendering the
  tag on the server worked with late registration, but both React versions
  warned if it upgraded before hydration and added attributes. Mounting it
  only after the import resolves works in both orders, without suppressing
  warnings. There is no server-rendered canvas.
- Keep state and emotion as strings. Use the upgraded ref for methods and
  object properties. Listen with `addEventListener` on the actual node and
  remove the same listener on cleanup. The JSX declaration types only this
  example's props; merge it with any existing declaration for this tag.

Tested with React/React DOM 18.3.1 and 19.2.6, TypeScript 5.9.3, Node 22
`renderToString` and Chromium `hydrateRoot` in development StrictMode.
Checks included pre-registration, delayed or failed import, unmount during
loading, remount, state events and a mocked viewer socket closing on unmount.
This does not test a particular SSR framework or a live hosted connection.
