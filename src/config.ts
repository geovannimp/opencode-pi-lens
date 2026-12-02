/**
 * Plugin options, resolved once when the plugin loads.
 *
 * Every option has a working default: the plugin is registered with an empty
 * options object in the common case. Invalid option values fail setup loudly
 * instead of silently falling back, because a mistyped extension list would
 * otherwise read as "pi-lens found nothing".
 *
 * Security-relevant behavior is opt-in: the bridge does not execute
 * repository-controlled tests, project-local tool binaries, or a
 * configuration-supplied command unless the user asks for it.
 */

export const TRUST_ENV = "PILENS_BRIDGE_TRUSTED_OPTIONS"
export const MAX_EXCLUDE_PATTERNS = 256
export const MAX_EXCLUDE_PATTERN_CHARS = 512

export interface Config {
  /**
   * Explicit argv prefix for the pi-lens analysis CLI. Requires
   * `allowCommandOverride` and the host trust gate so a shared project
   * configuration cannot silently introduce an execution path.
   */
  readonly command?: readonly string[]
  /** Explicit consent for `command`. */
  readonly allowCommandOverride: boolean
  /** File extensions analyzed and recorded even when pi-lens reports them unconfigured. */
  readonly extensions: readonly string[]
  /** Glob patterns for paths that are never analyzed (absolute-path matching). */
  readonly exclude: readonly string[]
  /** Minimum time between analyses of the same path. `0` disables the cooldown. */
  readonly cooldownMs: number
  /** Findings rendered per injection; the remainder is reported as a count. */
  readonly maxFindings: number
  /** Wall-clock budget for one per-edit analysis subprocess. */
  readonly timeoutMs: number
  /** Allow turn-end settlement while pi-lens's own test lane is enabled. */
  readonly turnEndTests: boolean
  /** Allow turn-end settlement, including project scans, when the test lane is off. */
  readonly turnEndScans: boolean
  /** Allow edit-time analysis without a connected warm pi-lens MCP server. */
  readonly coldFallback: boolean
  /** Forward the full host environment to analyzer children. */
  readonly inheritEnv: boolean
  /** Add `PI_LENS_MCP_AUTO_SESSION=1` to the self-registered MCP entry. */
  readonly autoSession: boolean
  /** Run turn-end settlement even when the execution registered no covered edit. */
  readonly forceSettlement: boolean
  /** Add the bridge's pi-lens MCP entry when the user has none. */
  readonly mcpRegistration: boolean
}

export interface ConfigResolution {
  readonly config: Config
  /** Execution-sensitive options ignored because the host trust gate is absent. */
  readonly blockedOptions: readonly string[]
  readonly trusted: boolean
}

const DEFAULT_EXCLUDE = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/target/**",
  "**/vendor/**",
  "**/.venv/**",
  "**/__pycache__/**",
]

export const defaultConfig: Config = {
  allowCommandOverride: false,
  extensions: [],
  exclude: DEFAULT_EXCLUDE,
  cooldownMs: 3_000,
  maxFindings: 10,
  timeoutMs: 20_000,
  turnEndTests: false,
  turnEndScans: false,
  coldFallback: false,
  inheritEnv: false,
  autoSession: false,
  forceSettlement: false,
  mcpRegistration: true,
}

export function trustedOptions(source: NodeJS.ProcessEnv = process.env): boolean {
  return source[TRUST_ENV] === "1"
}

export function resolveConfig(
  options: Readonly<Record<string, unknown>>,
  trusted: boolean = trustedOptions(),
): ConfigResolution {
  const blocked = new Set<string>()
  const allowCommandOverride = readGatedBoolean(
    options.allowCommandOverride,
    "allowCommandOverride",
    trusted,
    blocked,
  )
  return {
    config: {
      command: readCommand(options.command, allowCommandOverride, trusted, blocked),
      allowCommandOverride,
      extensions: (readStrings(options.extensions, "extensions") ?? []).map(normalizeExtension),
      exclude: readExclude(options.exclude),
      cooldownMs: readNumber(options.cooldownMs, "cooldownMs") ?? defaultConfig.cooldownMs,
      maxFindings: readNumber(options.maxFindings, "maxFindings") ?? defaultConfig.maxFindings,
      timeoutMs: readNumber(options.timeoutMs, "timeoutMs") ?? defaultConfig.timeoutMs,
      turnEndTests: readGatedBoolean(options.turnEndTests, "turnEndTests", trusted, blocked),
      turnEndScans: readGatedBoolean(options.turnEndScans, "turnEndScans", trusted, blocked),
      coldFallback: readGatedBoolean(options.coldFallback, "coldFallback", trusted, blocked),
      inheritEnv: readGatedBoolean(options.inheritEnv, "inheritEnv", trusted, blocked),
      autoSession: readGatedBoolean(options.autoSession, "autoSession", trusted, blocked),
      forceSettlement:
        readBoolean(options.forceSettlement, "forceSettlement") ?? defaultConfig.forceSettlement,
      mcpRegistration:
        readBoolean(options.mcpRegistration, "mcpRegistration") ?? defaultConfig.mcpRegistration,
    },
    blockedOptions: [...blocked],
    trusted,
  }
}

function readGatedBoolean(value: unknown, name: string, trusted: boolean, blocked: Set<string>): boolean {
  const fallback = defaultConfig[name as keyof Config] as boolean
  if (value === undefined) return fallback
  if (!trusted) {
    if (value !== false) blocked.add(name)
    return false
  }
  return readBoolean(value, name) ?? fallback
}

export function normalizeExtension(extension: string) {
  const lower = extension.toLowerCase()
  return lower.startsWith(".") ? lower : `.${lower}`
}

function readCommand(
  value: unknown,
  allowCommandOverride: boolean,
  trusted: boolean,
  blocked: Set<string>,
): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!trusted) {
    blocked.add("command")
    return undefined
  }
  if (!allowCommandOverride) {
    throw new Error(
      "opencode-pi-lens: options.command requires options.allowCommandOverride: true because it executes a configuration-supplied program",
    )
  }
  const command = readStrings(value, "command")
  if (command === undefined || command.length === 0) {
    throw new Error("opencode-pi-lens: options.command must be a non-empty array of strings")
  }
  return command
}

function readExclude(value: unknown): readonly string[] {
  const patterns = readStrings(value, "exclude") ?? defaultConfig.exclude
  if (patterns.length > MAX_EXCLUDE_PATTERNS) {
    throw new Error(`opencode-pi-lens: options.exclude must contain at most ${MAX_EXCLUDE_PATTERNS} patterns`)
  }
  if (patterns.some((pattern) => pattern.length > MAX_EXCLUDE_PATTERN_CHARS)) {
    throw new Error(
      `opencode-pi-lens: options.exclude patterns must be at most ${MAX_EXCLUDE_PATTERN_CHARS} characters`,
    )
  }
  return patterns
}

function readStrings(value: unknown, name: string): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim().length === 0)) {
    throw new Error(`opencode-pi-lens: options.${name} must be an array of non-empty strings`)
  }
  return value as readonly string[]
}

function readNumber(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`opencode-pi-lens: options.${name} must be a finite number >= 0`)
  }
  return value
}

function readBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "boolean") {
    throw new Error(`opencode-pi-lens: options.${name} must be a boolean`)
  }
  return value
}
