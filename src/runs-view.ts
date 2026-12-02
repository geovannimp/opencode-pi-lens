/**
 * Pure presentation rules for run records: lane symbols, result wording, and
 * the semantic tone a row binds to. The TUI maps tones to theme tokens; keeping
 * the mapping here makes it testable without a renderer.
 */

import { LANGUAGE_NONE, type RunLane, type RunOutcome, type RunRecord } from "./runs.ts"

export const LANE_SYMBOL: Readonly<Record<RunLane, string>> = {
  edit: "•",
  turnend: "▪",
  agent: "✦",
}

export const LANE_ORDER: readonly RunLane[] = ["edit", "turnend", "agent"]

/** Per-file sidebar rows kept per lane before the overflow line. */
export const RUN_FILE_LIMIT = 5

export const EMPTY_STATE = "No pi-lens runs recorded in this directory yet."

export const AMOUNT_CLEAN = "0"
export const AMOUNT_ERROR = "×"
export const AMOUNT_UNKNOWN = "?"

const TOOL_NAMESPACE = "pi-lens_"
const TOOL_WORD = "pilens_"

export type RunTone = "info" | "success" | "error" | "muted"

export interface RunRow {
  readonly id: string
  readonly lane: RunLane
  readonly symbol: string
  readonly language: string
  readonly tool: string
  readonly file: string
  readonly result: string
  /** Bounded error detail kept beside `×` in the panel. */
  readonly reason?: string
  /** Number of files the sidebar collapsed into `+N more files`. */
  readonly overflow?: number
  readonly tone: RunTone
  readonly at: number
  readonly time: string
}

/** Strips the bridge namespace plus one `pilens_` word; other names stay verbatim. */
export function toolShortName(tool: string): string {
  const namespaced = tool.startsWith(TOOL_NAMESPACE) ? tool.slice(TOOL_NAMESPACE.length) : tool
  const short = namespaced.startsWith(TOOL_WORD) ? namespaced.slice(TOOL_WORD.length) : namespaced
  return short.length === 0 ? tool : short
}

export function resultText(record: RunRecord): string {
  if (record.outcome === "findings") {
    return record.count === undefined ? AMOUNT_UNKNOWN : String(record.count)
  }
  if (record.outcome === "clean") return AMOUNT_CLEAN
  if (record.outcome === "error") return AMOUNT_ERROR
  return record.reason ?? "skipped"
}

/** One sidebar line; turn-end keeps the compact skip shape without tool or file. */
export function sidebarText(row: RunRow): string {
  if (row.overflow !== undefined) return `${row.symbol} … +${row.overflow} more files`
  if (row.lane === "turnend") return `${row.symbol} ${row.language} ${row.result}`
  return `${row.symbol} ${row.language} ${row.tool} ${row.file} ${row.result}`
}

export function toneOf(outcome: RunOutcome): RunTone {
  if (outcome === "findings") return "info"
  if (outcome === "clean") return "success"
  if (outcome === "error") return "error"
  return "muted"
}

export function rowOf(record: RunRecord): RunRow {
  return {
    id: record.id,
    lane: record.lane,
    symbol: LANE_SYMBOL[record.lane],
    language: record.language,
    tool: toolShortName(record.tool),
    file: record.file ?? LANGUAGE_NONE,
    result: resultText(record),
    ...(record.outcome === "error" && record.reason !== undefined ? { reason: record.reason } : {}),
    tone: toneOf(record.outcome),
    at: record.at,
    time: clockTime(record.at),
  }
}

/**
 * Latest retained run per (lane, file), in stable lane order. Turn-end keeps
 * one row per lane; edit and agent rows cap at five files per lane and then a
 * muted overflow line. Newest first inside each lane.
 */
export function latestRows(records: readonly RunRecord[]): readonly RunRow[] {
  const latest = new Map<string, RunRecord>()
  for (const record of records) {
    const key = groupOf(record)
    const current = latest.get(key)
    if (current === undefined || isNewer(record, current)) latest.set(key, record)
  }

  const rows: RunRow[] = []
  for (const lane of LANE_ORDER) {
    const selected = [...latest.values()].filter((record) => record.lane === lane).sort(compare)
    if (lane === "turnend") {
      const record = selected[0]
      if (record !== undefined) rows.push(rowOf(record))
      continue
    }
    const shown = selected.slice(0, RUN_FILE_LIMIT)
    for (const record of shown) rows.push(rowOf(record))
    const hidden = selected.length - shown.length
    if (hidden > 0) rows.push(overflowRow(lane, hidden))
  }
  return rows
}

function groupOf(record: RunRecord): string {
  if (record.lane === "turnend") return record.lane
  return `${record.lane}\0${record.file ?? LANGUAGE_NONE}`
}

function isNewer(candidate: RunRecord, current: RunRecord): boolean {
  if (candidate.at !== current.at) return candidate.at > current.at
  return candidate.id > current.id
}

function overflowRow(lane: RunLane, count: number): RunRow {
  return {
    id: `overflow:${lane}`,
    lane,
    symbol: LANE_SYMBOL[lane],
    language: LANGUAGE_NONE,
    tool: "",
    file: LANGUAGE_NONE,
    result: `+${count} more files`,
    overflow: count,
    tone: "muted",
    at: 0,
    time: "",
  }
}

/** Full retained history, newest first. */
export function historyRows(records: readonly RunRecord[]): readonly RunRow[] {
  return [...records].sort(compare).map(rowOf)
}

export function clockTime(at: number): string {
  const date = new Date(at)
  const hours = String(date.getHours()).padStart(2, "0")
  const minutes = String(date.getMinutes()).padStart(2, "0")
  const seconds = String(date.getSeconds()).padStart(2, "0")
  return `${hours}:${minutes}:${seconds}`
}

function compare(left: RunRecord, right: RunRecord): number {
  if (left.at !== right.at) return right.at - left.at
  if (left.id < right.id) return 1
  if (left.id > right.id) return -1
  return 0
}
