import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { setImmediate as immediate } from "node:timers/promises"
import { test } from "node:test"
import { createResolver } from "../src/resolver.ts"

const temporaryDirectories: string[] = []

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "opencode-pi-lens-resolver-"))
  temporaryDirectories.push(directory)
  return directory
}

function fakePiLens(): string {
  const root = temporaryDirectory()
  mkdirSync(path.join(root, "bin"), { recursive: true })
  writeFileSync(path.join(root, "bin", "analyze.js"), "// analyze\n")
  writeFileSync(path.join(root, "bin", "mcp.js"), "// mcp\n")
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "pi-lens",
      bin: {
        "pi-lens-analyze": "bin/analyze.js",
        "pi-lens-mcp": "bin/mcp.js",
      },
    }),
  )
  return root
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return
    await immediate()
  }
  throw new Error("condition was not reached")
}

test.after(() => {
  for (const directory of temporaryDirectories) rmSync(directory, { recursive: true, force: true })
})

test("the bundled pi-lens root activates without PATH or npm", async () => {
  const root = fakePiLens()
  const resolver = createResolver({
    probes: { selfRoot: () => root, pathCandidate: () => undefined, npmRoot: async () => undefined },
    schedule: () => () => {},
  })
  try {
    resolver.start()
    await waitFor(() => resolver.snapshot() !== undefined)
    assert.equal(resolver.snapshot()?.packageRoot, root)
    assert.equal(resolver.status(), "active")
  } finally {
    resolver.stop()
  }
})

test("the bundled root wins over a PATH candidate", async () => {
  const root = fakePiLens()
  const other = fakePiLens()
  const resolver = createResolver({
    probes: {
      selfRoot: () => root,
      pathCandidate: () => path.join(other, "bin", "analyze.js"),
      npmRoot: async () => undefined,
    },
    schedule: () => () => {},
  })
  try {
    resolver.start()
    await waitFor(() => resolver.snapshot() !== undefined)
    assert.equal(resolver.snapshot()?.packageRoot, root)
    assert.equal(resolver.status(), "active")
  } finally {
    resolver.stop()
  }
})

test("PATH still activates when the bundled package is absent", async () => {
  const other = fakePiLens()
  const resolver = createResolver({
    probes: {
      selfRoot: () => undefined,
      pathCandidate: () => path.join(other, "bin", "analyze.js"),
      npmRoot: async () => undefined,
    },
    schedule: () => () => {},
  })
  try {
    resolver.start()
    await waitFor(() => resolver.snapshot() !== undefined)
    assert.equal(resolver.snapshot()?.packageRoot, other)
    assert.equal(resolver.status(), "active")
  } finally {
    resolver.stop()
  }
})
