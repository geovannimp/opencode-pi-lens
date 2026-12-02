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
- pi-lens 4.5.3, resolvable from `PATH` or the npm global root
- Node 22.19 or newer

pi-lens 4.5.3 imports `@earendil-works/pi-tui` and `typebox` at load time but lists them as optional peer dependencies. Install them explicitly if pi-lens fails with `ERR_MODULE_NOT_FOUND`:

```sh
npm install --save-exact @earendil-works/pi-tui@1.7.0 typebox@1.4.7 --ignore-scripts
```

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
