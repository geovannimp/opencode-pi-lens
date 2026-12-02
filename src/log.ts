/** Bounded diagnostics for the host log: one line per failure kind. */

import { sanitize } from "./security.ts"

export type Log = (kind: string, message: string) => void

export function createLog(): Log {
  const seen = new Set<string>()
  return (kind, message) => {
    if (seen.has(kind)) return
    seen.add(kind)
    console.error(`[opencode-pi-lens] ${sanitize(message, 1_000)}`)
  }
}

export function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
