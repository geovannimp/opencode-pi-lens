/**
 * Finds the pi-lens package and derives both commands from it.
 *
 * Ladder: an explicit command, the plugin's own `pi-lens` dependency, the
 * executable on PATH (including Windows shims), then the npm global root. The
 * self root is trusted because it ships with the plugin; PATH candidates inside
 * the workspace are not. Both the analysis CLI and the MCP server come from
 * the resolved package's public `bin` metadata (falling back to the historical
 * `dist/mcp` layout), so the warm side-channel can never meet a differently
 * built server and an internal file move does not turn the bridge off.
 *
 * Resolution runs in the background. A failure is not an error: it means the
 * bridge is off, with an explicit remedy, until a bounded recheck succeeds.
 */

import { execFile } from "node:child_process"
import { statSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { promisify } from "node:util"
import { isolatedNpm, npmExecutable } from "./npm.ts"
import { isInside } from "./runtime.ts"
import {
  type Resolution,
  defaultNodeExecutable,
  packageRootAt,
  packageRootOf,
  resolutionAt,
} from "./package.ts"

const run = promisify(execFile)
const NPM_ROOT_TIMEOUT_MS = 5_000
const BACKOFF_FACTORS = [1, 5, 15] as const

export type { Resolution } from "./package.ts"

export type ResolverState = "unknown" | "off" | "recovering" | "active"

export interface Resolver {
  /** Starts the first probe. Later calls are no-ops; the retry timer owns recovery. */
  readonly start: () => void
  readonly stop: () => void
  /** The resolution found so far, without attempting a new one. */
  readonly snapshot: () => Resolution | undefined
  readonly status: () => ResolverState
  /** Drops a cached resolution after a runtime failure and re-probes. */
  readonly invalidate: () => void
}

export interface Probes {
  /** The pi-lens package root bundled with the plugin. */
  readonly selfRoot?: () => string | undefined
  /** First existing pi-lens-analyze path on the process PATH. */
  readonly pathCandidate?: () => string | undefined
  /** The npm global node_modules directory. */
  readonly npmRoot?: () => Promise<string | undefined>
}

export interface ProbeDeps {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  /** Project directory; PATH candidates inside it are rejected as untrusted. */
  readonly directory?: string
  /** Test seam for the npm probe; production uses execFile. */
  readonly run?: (
    command: string,
    args: readonly string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; shell?: boolean },
  ) => Promise<{ stdout: string }>
}

export interface ResolverInput {
  /** Explicit argv that overrides the ladder's analyze command. */
  readonly commandOverride?: readonly string[]
  /** Project directory; PATH candidates inside it are rejected as untrusted. */
  readonly directory?: string
  /** Trusted Node executable used for the resolved package. */
  readonly node?: string
  /** Base recheck delay; the ladder is 1x, 5x, 15x. */
  readonly recheckMs?: number
  readonly probes?: Probes
  /** Called once each time a probe turns the bridge active. */
  readonly onActive?: (resolution: Resolution) => void
  /** Test seam for retry scheduling. */
  readonly schedule?: (run: () => void, delayMs: number) => () => void
}

export function createResolver(input: ResolverInput = {}): Resolver {
  const base = input.recheckMs ?? 60_000
  const node = input.node ?? defaultNodeExecutable()
  const probes =
    input.probes ?? defaultProbes(input.directory === undefined ? {} : { directory: input.directory })
  const schedule =
    input.schedule ??
    ((callback: () => void, delayMs: number) => {
      const timer = setTimeout(callback, delayMs)
      timer.unref?.()
      return () => clearTimeout(timer)
    })

  let cached: Resolution | undefined
  let phase: ResolverState = "unknown"
  let failures = 0
  let started = false
  let stopped = false
  let probing: Promise<void> | undefined
  let cancelRetry: (() => void) | undefined

  const clearRetry = () => {
    cancelRetry?.()
    cancelRetry = undefined
  }

  const recordFailure = () => {
    failures += 1
    const wasActive = cached !== undefined || phase === "active" || phase === "recovering"
    cached = undefined
    phase = wasActive ? "recovering" : "off"
    clearRetry()
    const factor = BACKOFF_FACTORS[Math.min(failures - 1, BACKOFF_FACTORS.length - 1)] ?? 1
    cancelRetry = schedule(() => {
      cancelRetry = undefined
      void probe()
    }, base * factor)
  }

  const probe = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    if (probing !== undefined) return probing
    probing = (async () => {
      const located = await locate(probes, input.commandOverride, node)
      if (stopped) return
      if (located === undefined) {
        recordFailure()
        return
      }
      const active = phase === "active" && cached?.packageRoot === located.packageRoot
      cached = withOverride(located, input.commandOverride)
      phase = "active"
      failures = 0
      clearRetry()
      if (!active) {
        try {
          input.onActive?.(cached)
        } catch {
          // The resolver owns retries; a failing activation is reported by the
          // callback itself and must not turn a successful probe into a failure.
        }
      }
    })()
      .catch(() => {
        if (!stopped) recordFailure()
      })
      .finally(() => {
        probing = undefined
      })
    return probing
  }

  return {
    start() {
      if (stopped || started) return
      started = true
      void probe()
    },
    stop() {
      stopped = true
      clearRetry()
    },
    snapshot: () => cached,
    status: () => phase,
    invalidate() {
      if (stopped || (cached === undefined && phase !== "active")) return
      cached = undefined
      phase = "recovering"
      failures = 0
      clearRetry()
      void probe()
    },
  }
}

async function locate(
  probes: Probes,
  commandOverride: readonly string[] | undefined,
  node: string,
): Promise<Resolution | undefined> {
  // An explicit command points inside the same package as the MCP server we
  // must register; derive the root from the script path before the ladder, so
  // non-standard npm prefixes (a custom `npm config prefix`) still resolve.
  const script = commandOverride?.findLast((part) => part.endsWith(".js"))
  if (script !== undefined) {
    const root = packageRootOf(path.resolve(script))
    if (root !== undefined) {
      const resolution = resolutionAt(root, node)
      if (resolution !== undefined) return resolution
    }
  }

  const selfRoot = probes.selfRoot?.()
  if (selfRoot !== undefined) {
    const resolution = resolutionAt(selfRoot, node)
    if (resolution !== undefined) return resolution
  }

  const candidate = probes.pathCandidate?.()
  if (candidate !== undefined) {
    const root = packageRootOf(candidate)
    if (root !== undefined) {
      const resolution = resolutionAt(root, node)
      if (resolution !== undefined) return resolution
    }
  }

  const npmRoot = await probes.npmRoot?.()
  if (npmRoot !== undefined) {
    const root = packageRootAt(path.join(npmRoot, "pi-lens"))
    if (root !== undefined) return resolutionAt(root, node)
  }
  return undefined
}

function withOverride(base: Resolution, commandOverride: readonly string[] | undefined): Resolution {
  if (commandOverride === undefined) return base
  return { ...base, analyze: commandOverride }
}

export function defaultProbes(deps: ProbeDeps = {}): Probes {
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  const execute = deps.run ?? run
  const workspace = deps.directory
  return {
    selfRoot() {
      try {
        const require = createRequire(import.meta.url)
        return path.dirname(require.resolve("pi-lens/package.json"))
      } catch {
        return undefined
      }
    },
    pathCandidate() {
      const segments = (env.PATH ?? env.Path ?? "").split(path.delimiter)
      for (const segment of segments) {
        if (segment.length === 0) continue
        for (const name of binNames(platform)) {
          const candidate = path.join(segment, name)
          // Same invariant runtime.ts enforces for node: a project-local
          // candidate must never become the analyzer or MCP source.
          if (workspace !== undefined && isInside(workspace, candidate)) continue
          try {
            statSync(candidate)
            return candidate
          } catch {}
        }
      }
      return undefined
    },
    async npmRoot() {
      const isolated = isolatedNpm(env, platform)
      try {
        const { stdout } = await execute(npmExecutable(platform), ["root", "-g"], {
          cwd: isolated.cwd,
          env: isolated.env,
          timeout: NPM_ROOT_TIMEOUT_MS,
          // Node cannot execFile a .cmd directly on Windows; the shell resolves
          // the shim. Arguments are fixed, so no untrusted quoting is involved.
          shell: platform === "win32",
        })
        const root = stdout.trim()
        return root.length > 0 ? root : undefined
      } catch {
        return undefined
      } finally {
        isolated.dispose()
      }
    },
  }
}

function binNames(platform: NodeJS.Platform): readonly string[] {
  return platform === "win32"
    ? ["pi-lens-analyze.cmd", "pi-lens-analyze.exe", "pi-lens-analyze.ps1", "pi-lens-analyze"]
    : ["pi-lens-analyze"]
}
