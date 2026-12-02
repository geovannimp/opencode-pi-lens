/**
 * Turn-end settlement: `pi-lens-analyze --turn-end` rides the warm workspace
 * socket of the running `pi-lens-mcp` server and drives the real per-turn pass
 * (knip/madge, cascade, tests, actionable warnings).
 *
 * Warm-only by design on pi-lens's side: with no server listening it prints a
 * `skipped (<reason>)` line and exits 0. That is reported, never treated as a
 * clean turn.
 */

import { spawn } from "node:child_process"
import { terminate } from "./process.ts"
import { analyzerEnvironment, sanitize } from "./security.ts"

export type TurnEnd =
  | { readonly kind: "report"; readonly text: string }
  | { readonly kind: "empty" }
  | { readonly kind: "skipped"; readonly detail: string }
  | { readonly kind: "failed"; readonly detail: string }

export interface TurnEndInput {
  readonly command: readonly string[]
  readonly directory: string
  /**
   * pi-lens caps its own turn-end pass at 3s, but the first settlement in a
   * workspace also boots its scanners; this budget is invisible to the user
   * because settlement runs after the execution already ended.
   */
  readonly timeoutMs?: number
  /** Allowlisted child environment; defaults to the analyzer allowlist. */
  readonly env?: NodeJS.ProcessEnv
}

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_OUTPUT_CHARS = 256 * 1024
const MAX_DETAIL_CHARS = 400

export function runTurnEnd(input: TurnEndInput): Promise<TurnEnd> {
  return new Promise((resolve) => {
    const [executable, ...rest] = input.command
    if (executable === undefined) {
      return resolve({ kind: "failed", detail: "no analysis command configured" })
    }

    let settled = false
    let timedOut = false
    let stdout = ""
    let stderr = ""
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS

    const child = spawn(executable, [...rest, "--turn-end", `--cwd=${input.directory}`], {
      cwd: input.directory,
      stdio: ["ignore", "pipe", "pipe"],
      env: input.env ?? analyzerEnvironment(false),
      detached: process.platform !== "win32",
      windowsHide: true,
    })

    const timer = setTimeout(() => {
      timedOut = true
      terminate(child)
    }, timeoutMs)
    timer.unref?.()

    const settle = (outcome: TurnEnd) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(outcome)
    }

    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += chunk
    })
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk
    })

    child.on("error", (error: Error) => settle({ kind: "failed", detail: detail(error.message) }))

    child.on("close", (code) => {
      if (timedOut) return settle({ kind: "failed", detail: `timed out after ${timeoutMs}ms` })
      if (code !== 0) {
        return settle({ kind: "failed", detail: firstLine(stderr) ?? `exit ${code ?? "unknown"}` })
      }
      const text = stdout.trim()
      if (text.length === 0) return settle({ kind: "empty" })
      if (text.startsWith("🔎 pi-lens turn-end skipped")) return settle({ kind: "skipped", detail: text })
      if (text.startsWith("pi-lens-analyze failed:")) return settle({ kind: "failed", detail: text })
      settle({ kind: "report", text })
    })
  })
}

function firstLine(value: string) {
  const line = value.split("\n").find((candidate) => candidate.trim().length > 0)
  return line === undefined ? undefined : detail(line.trim())
}

function detail(value: string) {
  return sanitize(value, MAX_DETAIL_CHARS).replace(/\s+/g, " ").trim()
}
