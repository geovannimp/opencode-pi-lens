/**
 * The only place the bridge talks to pi-lens: a subprocess running the shipped
 * `pi-lens-analyze` CLI, which meets the running `pi-lens-mcp` server through
 * its warm workspace socket when one is up.
 *
 * pi-lens is a black box here. This module knows the documented exit contract
 * (0 = analyzed, clean or with findings; non-zero = failure) and nothing about
 * its internals.
 */

import { spawn } from "node:child_process"
import { terminate } from "./process.ts"
import { analyzerEnvironment, sanitize } from "./security.ts"

export type Analysis =
  | { readonly kind: "report"; readonly stdout: string }
  | { readonly kind: "clean" }
  | { readonly kind: "unavailable"; readonly detail: string }
  | { readonly kind: "failed"; readonly detail: string }

export interface AnalyzeInput {
  readonly command: readonly string[]
  readonly directory: string
  readonly file: string
  readonly timeoutMs: number
  /** Allowlisted child environment; defaults to the analyzer allowlist. */
  readonly env?: NodeJS.ProcessEnv
  /** Aborts the analysis and kills its process group. */
  readonly signal?: AbortSignal
}

const MAX_STDOUT_CHARS = 256 * 1024
const MAX_STDERR_CHARS = 64 * 1024

/**
 * Coverage verdicts carried by the CLI report itself (vendored 4.4.x):
 * the dispatcher appends a synthetic notice for every pull whose primary
 * tools could not cover the file, and prints it as a diagnostic line.
 * The phrase templates are upstream prose; fixtures pin them. A silent
 * zero-exit run with neither phrase is a covered analysis (empty publish —
 * the covered prefix — or a kind pi-lens itself declined to comment on).
 */
export type AnalysisCoverage = "findings" | "unavailable" | "partial"

const UNAVAILABLE_MARKER = "analysis unavailable"
const PARTIAL_MARKER = "diagnostics are incomplete"

export function classifyCoverage(stdout: string): AnalysisCoverage {
  if (stdout.includes(UNAVAILABLE_MARKER)) return "unavailable"
  if (stdout.includes(PARTIAL_MARKER)) return "partial"
  return "findings"
}

export function analyzeFile(input: AnalyzeInput): Promise<Analysis> {
  return new Promise((resolve) => {
    const [executable, ...rest] = input.command
    if (executable === undefined) {
      return resolve({ kind: "failed", detail: "no analysis command configured" })
    }
    if (input.signal?.aborted) return resolve({ kind: "failed", detail: "analysis cancelled" })

    let settled = false
    let timedOut = false
    let stdout = ""
    let stderr = ""

    const child = spawn(executable, [...rest, `--file=${input.file}`, `--cwd=${input.directory}`], {
      cwd: input.directory,
      // The CLI reads stdin only when `--file` is absent; closing it makes a
      // hang impossible either way.
      stdio: ["ignore", "pipe", "pipe"],
      env: input.env ?? analyzerEnvironment(false),
      detached: process.platform !== "win32",
      windowsHide: true,
    })

    const timer = setTimeout(() => {
      timedOut = true
      terminate(child)
    }, input.timeoutMs)
    timer.unref?.()

    const onAbort = () => {
      timedOut = true
      terminate(child)
    }
    input.signal?.addEventListener("abort", onAbort, { once: true })

    const settle = (analysis: Analysis) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      input.signal?.removeEventListener("abort", onAbort)
      resolve(analysis)
    }

    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < MAX_STDOUT_CHARS) stdout += chunk
    })
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < MAX_STDERR_CHARS) stderr += chunk
    })

    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "EACCES") {
        return settle({ kind: "unavailable", detail: oneLine(error.message) })
      }
      settle({ kind: "failed", detail: oneLine(error.message) })
    })

    child.on("close", (code) => {
      if (timedOut) {
        return settle({ kind: "failed", detail: `timed out after ${input.timeoutMs}ms` })
      }
      if (code === 0) {
        return settle(stdout.trim().length === 0 ? { kind: "clean" } : { kind: "report", stdout })
      }
      const detail = oneLine(firstNonEmpty(stdout, stderr) ?? `exit ${code ?? "unknown"}`)
      settle({ kind: "failed", detail })
    })
  })
}

function firstNonEmpty(...values: readonly string[]): string | undefined {
  for (const value of values) {
    const line = value.split("\n").find((candidate) => candidate.trim().length > 0)
    if (line !== undefined) return line.trim()
  }
  return undefined
}

function oneLine(value: string) {
  const cleaned = sanitize(value, 300).replace(/\s+/g, " ").trim()
  return cleaned.length <= 300 ? cleaned : `${cleaned.slice(0, 300)}…`
}
