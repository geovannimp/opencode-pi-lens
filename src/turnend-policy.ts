/**
 * Turn-end execution policy.
 *
 * pi-lens 4.4.4 runs its turn-end test lane inside the already-running warm MCP
 * server; `pi-lens-analyze --turn-end` forwards no arguments to that server.
 * The only lever the bridge has is therefore whether to settle at all when the
 * server would run repository tests. Reading the effective `tests.enabled`
 * toggle is the honest check: enabled (the default), unreadable, or malformed
 * all count as "tests would run", so failures fail closed.
 */

import { readFileSync } from "node:fs"
import path from "node:path"
import { homeDirectory } from "./security.ts"

export interface TestLane {
  /** True when pi-lens would run its project test runner during turn-end. */
  readonly enabled: boolean
  /** Where the decision came from, for the log line. */
  readonly source: string
}

export interface TestLaneInput {
  readonly env?: NodeJS.ProcessEnv
  /** Overrides the home directory (tests and unusual layouts). */
  readonly home?: string
  readonly readFile?: (file: string) => string
}

export function readTestLane(input: TestLaneInput = {}): TestLane {
  const env = input.env ?? process.env
  const configured = env.PI_LENS_CONFIG_PATH?.trim()
  const file =
    configured !== undefined && configured.length > 0
      ? configured
      : path.join(input.home ?? homeDirectory(env), ".pi-lens", "config.json")
  const read = input.readFile ?? ((target: string) => readFileSync(target, "utf8"))

  let raw: string
  try {
    raw = read(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { enabled: true, source: "pi-lens default (tests enabled)" }
    }
    return { enabled: true, source: `unreadable pi-lens config ${file}` }
  }

  try {
    const parsed = JSON.parse(raw) as { tests?: { enabled?: unknown } }
    const enabled = parsed.tests?.enabled
    if (enabled === false) return { enabled: false, source: file }
    if (enabled === true) return { enabled: true, source: file }
    return { enabled: true, source: "pi-lens default (tests enabled)" }
  } catch {
    return { enabled: true, source: `malformed pi-lens config ${file}` }
  }
}

export interface TurnEndDecision {
  readonly run: boolean
  readonly detail?: string
}

/** `turnEndTests: true` is the only way to settle while tests would run. */
export function turnEndDecision(turnEndTests: boolean, lane: TestLane): TurnEndDecision {
  if (turnEndTests || !lane.enabled) return { run: true }
  return {
    run: false,
    detail: `turn-end settlement skipped: pi-lens's test lane is enabled (${lane.source}); set turnEndTests: true to allow repository test execution, or disable tests in pi-lens's config`,
  }
}
