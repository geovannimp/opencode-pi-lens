/**
 * Deterministic exclusion decisions: which edited paths are skipped before any
 * analysis, and the per-session cooldown that paces repeat analyses. Coverage
 * itself is pi-lens's verdict — pi-lens owns which languages it supports;
 * exclusions are the one operator-cost guard that applies before the analyzer
 * runs.
 *
 * Exclusions are matched with a segment matcher, not a compiled regular
 * expression, so a configuration pattern cannot backtrack catastrophically
 * before the inline deadline.
 */

import type { Config } from "./config.ts"

export interface GlobPattern {
  /** True when the pattern started with `/` and is anchored to the filesystem root. */
  readonly anchored: boolean
  readonly segments: readonly string[]
}

export interface Coverage {
  /** Extensions recorded even when pi-lens reports them unconfigured. */
  readonly forceExtensions: ReadonlySet<string>
  readonly exclude: readonly GlobPattern[]
}

export function createCoverage(config: Config): Coverage {
  return {
    forceExtensions: new Set(config.extensions),
    exclude: config.exclude.map(parseGlob),
  }
}

/**
 * Exclusions are matched against the absolute path without its leading
 * separator. A pattern that does not start with `/` matches at any depth, the
 * way `.gitignore` entries do; a leading `/` anchors it to the filesystem root.
 */
export function isExcluded(coverage: Coverage, absolutePath: string): boolean {
  const normalized = normalizePath(absolutePath)
  return coverage.exclude.some((pattern) => matchesGlob(pattern, normalized))
}

export function parseGlob(pattern: string): GlobPattern {
  const normalized = toPosix(pattern)
  const anchored = normalized.startsWith("/")
  const body = anchored ? normalized.slice(1) : normalized
  return { anchored, segments: body.split("/") }
}

/** Matches one normalized path (no leading separator) against one parsed glob. */
export function matchesGlob(pattern: GlobPattern, normalizedPath: string): boolean {
  const pathSegments = normalizedPath.split("/")
  if (pattern.anchored) return matchSegments(pattern.segments, pathSegments, 0, 0)
  for (let start = 0; start <= pathSegments.length; start += 1) {
    if (matchSegments(pattern.segments, pathSegments, start, 0)) return true
  }
  return false
}

/** Convenience for tests and callers with an unparsed pattern. */
export function matchGlob(pattern: string, absolutePath: string): boolean {
  return matchesGlob(parseGlob(pattern), normalizePath(absolutePath))
}

function matchSegments(
  pattern: readonly string[],
  pathSegments: readonly string[],
  start: number,
  patternIndex: number,
  memo = new Map<string, boolean>(),
): boolean {
  if (patternIndex === pattern.length) return start === pathSegments.length
  const key = `${patternIndex}:${start}`
  const cached = memo.get(key)
  if (cached !== undefined) return cached

  const segment = pattern[patternIndex] ?? ""
  let result: boolean
  if (segment === "**") {
    result =
      matchSegments(pattern, pathSegments, start, patternIndex + 1, memo) ||
      (start < pathSegments.length && matchSegments(pattern, pathSegments, start + 1, patternIndex, memo))
  } else {
    result =
      start < pathSegments.length &&
      matchSegment(segment, pathSegments[start] ?? "") &&
      matchSegments(pattern, pathSegments, start + 1, patternIndex + 1, memo)
  }
  memo.set(key, result)
  return result
}

/** Single-segment matcher: `*` is any run, `?` is one character. Linear time. */
function matchSegment(pattern: string, value: string): boolean {
  let patternIndex = 0
  let valueIndex = 0
  let star = -1
  let starValue = 0
  while (valueIndex < value.length) {
    if (patternIndex < pattern.length) {
      const char = pattern.charAt(patternIndex)
      if (char === "?" || char === value.charAt(valueIndex)) {
        patternIndex += 1
        valueIndex += 1
        continue
      }
      if (char === "*") {
        star = patternIndex
        starValue = valueIndex
        patternIndex += 1
        continue
      }
    }
    if (star !== -1) {
      patternIndex = star + 1
      starValue += 1
      valueIndex = starValue
      continue
    }
    return false
  }
  while (patternIndex < pattern.length && pattern.charAt(patternIndex) === "*") {
    patternIndex += 1
  }
  return patternIndex === pattern.length
}

function normalizePath(value: string) {
  return toPosix(value).replace(/^\//, "")
}

export interface Cooldown {
  readonly shouldAnalyze: (sessionID: string, absolutePath: string, now: number) => boolean
  readonly mark: (sessionID: string, absolutePath: string, now: number) => void
  /** Clears one session, or every session when omitted. */
  readonly clear: (sessionID?: string) => void
}

const MAX_COOLDOWN_SESSIONS = 200
const MAX_COOLDOWN_PATHS = 500

/**
 * Per-session per-path wall-clock cooldown. Bounded so a long session editing
 * many files cannot retain an unbounded map; the oldest entry is evicted first.
 */
export function createCooldown(windowMs: number, capacity: number = MAX_COOLDOWN_PATHS): Cooldown {
  const sessions = new Map<string, Map<string, number>>()

  const stateOf = (sessionID: string) => {
    const existing = sessions.get(sessionID)
    if (existing !== undefined) {
      sessions.delete(sessionID)
      sessions.set(sessionID, existing)
      return existing
    }
    const created = new Map<string, number>()
    sessions.set(sessionID, created)
    while (sessions.size > MAX_COOLDOWN_SESSIONS) {
      const oldest = sessions.keys().next()
      if (oldest.done) break
      sessions.delete(oldest.value)
    }
    return created
  }

  return {
    shouldAnalyze(sessionID, absolutePath, now) {
      if (windowMs <= 0) return true
      const previous = sessions.get(sessionID)?.get(absolutePath)
      return previous === undefined || now - previous >= windowMs
    },
    mark(sessionID, absolutePath, now) {
      const seen = stateOf(sessionID)
      seen.delete(absolutePath)
      seen.set(absolutePath, now)
      while (seen.size > capacity) {
        const oldest = seen.keys().next()
        if (oldest.done) break
        seen.delete(oldest.value)
      }
    },
    clear(sessionID) {
      if (sessionID === undefined) sessions.clear()
      else sessions.delete(sessionID)
    },
  }
}

export function toPosix(value: string) {
  return value.replaceAll("\\", "/")
}
