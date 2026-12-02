# opencode-pi-lens (unofficial fork)

A fork of `pi-lens-bridge@2.2.4`, the OpenCode V2 plugin that appends pi-lens findings to edit results. This fork fixes two problems found while testing OpenCode 2.4.3 with pi-lens 4.5.3. It is not published to npm.

## What changed

### Partial coverage is disclosed

pi-lens marks a file as incomplete when one of its analyzers cannot run. The published bridge classified that report as `partial` and returned without appending anything. The model saw a successful edit and no sign that the file was unchecked. During testing this hid two blocking Dart type errors.

A partial report now reaches the model with a label:

```text
pi-lens findings (partial coverage) — dart/lib/bad.dart: 2 blocking, 1 warning(s)
  🔴 L1 (dart:return_of_invalid_type): A value of type 'bool' can't be returned …
  🔴 L1 (RETURN_OF_INVALID_TYPE): [RETURN_OF_INVALID_TYPE] …
  ⚠ (pi-lens): coverage: opengrep, typos silent — diagnostics are incomplete
```

The report keeps the analyzer's counts. If it has no content, the bridge appends one line instead:

```text
pi-lens: <path> not fully checked — diagnostics are incomplete (no findings reported).
```

### Patch results are analyzed

OpenCode 2.4.3 returns patch targets in `metadata.files` with `status` values `added`, `deleted`, and `modified`. The published bridge read only `output.applied`, so patch results never reached the analyzer. `editedFiles` now reads both shapes, filters deletes, removes duplicates, and rejects empty paths.

## Requirements

- OpenCode 2.4.3 (tested)
- Node 22.19 or newer
- pi-lens 4.5.3, installed with the two packages it imports

pi-lens 4.5.3 imports `@earendil-works/pi-tui` and `typebox` at load time but marks both as optional peer dependencies. npm skips optional peers, and `--include=peer` does not change that, so a plain `npm install pi-lens` cannot start. Install all three in the same prefix:

```sh
# global install (typical)
npm install -g pi-lens@4.5.3 @earendil-works/pi-tui@1.7.0 typebox@1.4.7

# project-local install
npm install pi-lens@4.5.3 @earendil-works/pi-tui@1.7.0 typebox@1.4.7
```

The prefix matters. The peers must sit next to pi-lens in the same `node_modules`, because pi-lens resolves them from its own location. The bridge cannot fix this.

This is a packaging issue in pi-lens 4.5.3, the latest release at the time of writing. The upstream fix is to move both packages into `dependencies`. Until that lands, the combined install is the shortest route.

## Use

Point the OpenCode plugin entry at this directory:

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-pi-lens",
      "options": { "cooldownMs": 0 }
    }
  ],
  "formatter": false
}
```

`cooldownMs` is optional. `0` removes the delay between analyses of the same file. Leave the bridge's MCP registration enabled, and do not add a second `pi-lens` server.

You can also install the directory into a project (`npm install /path/to/opencode-pi-lens`) and use the package name `opencode-pi-lens` in the plugin entry.

## Tests

```sh
node --test test/*.test.ts
```

13 tests cover patch extraction and partial delivery. Node strips the TypeScript types, so there is no build step.

## Compatibility notes

- Full-coverage results keep the original `pi-lens findings — <path>` heading.
- The patch fix is unit-tested only. The tested OpenCode 2.4.3 setup did not expose the `patch` tool to the model, so there is no runtime trace for it.
- The TUI entry (`dist/tui.js`) is unchanged.

## Upstream

Based on the published `pi-lens-bridge@2.2.4` source. The upstream repository is not public. The original README is kept as [README.upstream.md](README.upstream.md) for the options and behavior it documents.

MIT license, see [LICENSE](LICENSE). This fork is unofficial and not affiliated with the upstream authors.
