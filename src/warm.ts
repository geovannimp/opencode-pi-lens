/**
 * Warm-lane health.
 *
 * `pi-lens-analyze` silently falls back to a cold analyzer when no warm MCP
 * server is listening. That fallback loads the project graph and may run
 * project-local tool binaries, so it is opt-in. The bridge asks the host for
 * the `pi-lens` server's connection state first, cached briefly because the
 * tool hook is the hot path.
 *
 * `connected` ignores the cold-fallback option: turn-end settlement is
 * warm-only on pi-lens's side, so it must never be treated as available just
 * because the user allowed cold analysis.
 */

import { MCP_SERVER_NAME } from "./mcp-register.ts"

const CACHE_MS = 5_000

export interface WarmGateInput {
  readonly coldFallback: boolean
  readonly list: () => Promise<{ readonly data: readonly McpStatus[] }>
  readonly now?: () => number
  readonly cacheMs?: number
}

export interface McpStatus {
  readonly name: string
  readonly status: { readonly status: string }
}

export interface WarmGate {
  /** Analysis may run: a connected server, or cold fallback if allowed. */
  readonly available: () => Promise<boolean>
  /** A warm pi-lens MCP server is actually connected. */
  readonly connected: () => Promise<boolean>
  /** Drops the cached status after an MCP status event. */
  readonly invalidate: () => void
}

export function createWarmGate(input: WarmGateInput): WarmGate {
  const now = input.now ?? Date.now
  const cacheMs = input.cacheMs ?? CACHE_MS
  let checkedAt: number | undefined
  let connected = false
  let inflight: Promise<boolean> | undefined

  const check = async () => {
    const current = now()
    if (checkedAt !== undefined && current - checkedAt < cacheMs) return connected
    if (inflight !== undefined) return inflight
    inflight = (async () => {
      try {
        const result = await input.list()
        const entry = result.data.find((server) => server.name === MCP_SERVER_NAME)
        connected = entry?.status.status === "connected"
      } catch {
        connected = false
      } finally {
        checkedAt = now()
        inflight = undefined
      }
      return connected
    })()
    return inflight
  }

  return {
    available: async () => input.coldFallback || (await check()),
    connected: check,
    invalidate: () => {
      checkedAt = undefined
    },
  }
}
