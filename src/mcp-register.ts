/**
 * MCP self-registration.
 *
 * A bare install has no `pi-lens` MCP entry; registering one from the resolved
 * package root gives the pull lane without any config editing. An entry the
 * user already wrote is never touched. The bridge records the entry it created
 * so a later server-path change updates only that entry.
 *
 * When the bridge owns the entry and full environment inheritance is not
 * opted in, the command goes through a small launcher that filters the child
 * environment. OpenCode merges the host environment into the MCP child, so a
 * config-level environment map alone cannot remove host secrets.
 */

import type { Resolution } from "./resolver.ts"

export const MCP_SERVER_NAME = "pi-lens"
export const AUTO_SESSION_ENV = "PI_LENS_MCP_AUTO_SESSION"
export const MCP_RECORD_KEY = "pi-lens-mcp-registration"

/** The local MCP entry shape this module writes. */
export interface LocalMcpConfig {
  readonly type: "local"
  readonly command: string[]
  readonly environment?: Record<string, string>
}

/** The slice of the plugin's MCP editor this module needs. */
export interface McpEditorLike {
  readonly get: (name: string) => unknown
  readonly set: (name: string, config: LocalMcpConfig) => void
}

export type McpEntryHealth = "absent" | "ok" | "disabled" | "mismatched"

export interface EnsureInput {
  /** Add automatic pi-lens session initialization; off unless the user opts in. */
  readonly autoSession: boolean
  /** Bridge-owned launcher used to filter the child environment. */
  readonly launcher?: string
  /** Additional environment overrides for the entry. */
  readonly environment?: Record<string, string>
}

export interface EnsureResult {
  readonly registered: boolean
  readonly health: McpEntryHealth
}

export interface McpRecord {
  readonly server: string
  readonly command: readonly string[]
  readonly environment?: Record<string, string>
}

/** Registers only when absent and reports the health of an existing entry. */
export function ensurePiLensMcp(
  editor: McpEditorLike,
  resolution: Resolution,
  input: EnsureInput = { autoSession: false },
): EnsureResult {
  const existing = editor.get(MCP_SERVER_NAME)
  if (existing !== undefined) {
    return { registered: false, health: inspect(existing, resolution) }
  }
  const config = createMcpConfig(resolution, input)
  editor.set(MCP_SERVER_NAME, config)
  return { registered: true, health: "ok" }
}

/** Returns true when this call registered the entry. */
export function registerPiLensMcp(
  editor: McpEditorLike,
  resolution: Resolution,
  input: EnsureInput = { autoSession: false },
): boolean {
  return ensurePiLensMcp(editor, resolution, input).registered
}

export function createMcpConfig(resolution: Resolution, input: EnsureInput): LocalMcpConfig {
  const command =
    input.launcher === undefined
      ? [resolution.node, resolution.server]
      : [resolution.node, input.launcher, resolution.server]
  return {
    type: "local",
    command,
    ...(input.autoSession || input.environment !== undefined
      ? {
          environment: {
            ...(input.autoSession ? { [AUTO_SESSION_ENV]: "1" } : {}),
            ...input.environment,
          },
        }
      : {}),
  }
}

/** True when the existing entry is the exact config the bridge records as its own. */
export function isSelfOwned(existing: unknown, record: McpRecord | undefined): boolean {
  if (record === undefined) return false
  if (typeof existing !== "object" || existing === null) return false
  const config = existing as { command?: unknown; environment?: unknown }
  return (
    Array.isArray(config.command) &&
    sameStrings(config.command, record.command) &&
    sameEnvironment(config.environment, record.environment)
  )
}

export function recordOf(resolution: Resolution, config: LocalMcpConfig): McpRecord {
  return {
    server: resolution.server,
    command: config.command,
    ...(config.environment === undefined ? {} : { environment: config.environment }),
  }
}

export function recordOfValue(value: unknown): McpRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as { server?: unknown; command?: unknown; environment?: unknown }
  if (typeof record.server !== "string" || !Array.isArray(record.command)) return undefined
  if (record.command.some((part) => typeof part !== "string")) return undefined
  if (
    record.environment !== undefined &&
    (typeof record.environment !== "object" || record.environment === null)
  ) {
    return undefined
  }
  return {
    server: record.server,
    command: record.command as string[],
    ...(record.environment === undefined
      ? {}
      : { environment: record.environment as Record<string, string> }),
  }
}

function inspect(existing: unknown, resolution: Resolution): McpEntryHealth {
  if (typeof existing !== "object" || existing === null) return "mismatched"
  const config = existing as { type?: unknown; command?: unknown; disabled?: unknown }
  if (config.disabled === true) return "disabled"
  if (config.type !== "local" || !Array.isArray(config.command)) return "mismatched"
  return config.command.includes(resolution.server) ? "ok" : "mismatched"
}

function sameStrings(left: readonly unknown[], right: readonly string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function sameEnvironment(left: unknown, right: Record<string, string> | undefined) {
  if (left === undefined && right === undefined) return true
  if (typeof left !== "object" || left === null || right === undefined) return false
  const entries = Object.entries(left as Record<string, unknown>)
  if (entries.length !== Object.keys(right).length) return false
  return entries.every(([key, value]) => right[key] === value)
}
