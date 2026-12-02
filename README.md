# opencode-pi-lens (unofficial fork)

A fork of `pi-lens-bridge@2.2.4`, the OpenCode V2 plugin that appends pi-lens findings to edit results. This fork fixes two problems found while testing OpenCode 2.4.3 with pi-lens 4.5.3, and bundles pi-lens with the optional peers it imports so the plugin is self-contained.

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

pi-lens 4.5.3 imports `@earendil-works/pi-tui` and `typebox` at load time but marks both as optional peer dependencies. npm skips optional peers, and `--include=peer` does not change that, so a plain `npm install pi-lens` cannot start. This package declares all three as production dependencies, so a normal install places them next to pi-lens in its own `node_modules`.

That is a packaging issue in pi-lens 4.5.3, the latest release at the time of writing. The upstream fix is to move both packages into `dependencies`.

## Use

Add the plugin to your OpenCode configuration:

```jsonc
{
  "plugins": ["opencode-pi-lens"]
}
```

OpenCode installs the package from npm. That install brings pi-lens 4.5.3 and the two peers with it, and the bridge prefers the pi-lens bundled alongside the plugin before falling back to PATH or a global npm root. No separate pi-lens install or configuration is needed.

Leave the bridge's MCP registration enabled, and do not add a second `pi-lens` server.

### Local development

To load this working copy instead of the npm package, point the plugin entry at the absolute directory and install its dependencies there:

```sh
npm install
```

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-pi-lens",
      "options": { "cooldownMs": 0 }
    }
  ]
}
```

`cooldownMs` is optional. `0` removes the delay between analyses of the same file.

## Tests

```sh
node --test test/*.test.ts
```

16 tests cover patch extraction, partial delivery, and resolver ordering. Node strips the TypeScript types, so there is no build step.

## Compatibility notes

- Full-coverage results keep the original `pi-lens findings — <path>` heading.
- The patch fix is unit-tested only. The tested OpenCode 2.4.3 setup did not expose the `patch` tool to the model, so there is no runtime trace for it.
- The TUI entry (`dist/tui.js`) is unchanged.

## Publishing

Both workflows need a repository secret named `NPM_TOKEN` with an npm automation token that can publish `opencode-pi-lens`.

`Release and publish` (`.github/workflows/release.yml`) is the normal path. Run it from the Actions tab. It reads the version from `package.json`, runs the tests, creates the `v<version>` tag and GitHub release, and publishes with provenance. It is safe to re-run after a failure: an existing tag must point to the same commit, an existing release is left alone, and an already published version stops the run.

`Publish npm package` (`.github/workflows/publish.yml`) publishes when you create a release yourself, or by manual dispatch with an optional dry run. A release created by the release workflow uses `GITHUB_TOKEN`, which does not trigger another workflow; the release workflow publishes in the same run.

For npm trusted publishing, configure this repository and both workflows as the package's trusted publisher on npmjs.com, then remove the `NODE_AUTH_TOKEN` lines. The workflows already grant `id-token: write`.

## Upstream

Based on the published `pi-lens-bridge@2.2.4` source. The upstream repository is not public. The original README is kept as [README.upstream.md](README.upstream.md) for the options and behavior it documents.

MIT license, see [LICENSE](LICENSE). This fork is unofficial and not affiliated with the upstream authors.
