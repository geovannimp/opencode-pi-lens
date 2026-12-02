/**
 * File fallback for run metrics.
 *
 * The RPC channel is primary, but the same records are mirrored to one small
 * state file so the TUI can recover without restarting OpenCode when the
 * channel is missing or interrupted. Writes are atomic (temp + rename) and
 * serialized; reads validate, redact, and bound every record again, so a
 * corrupt or hostile file degrades to "no history" instead of surfacing data.
 */

import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { type RunRecord, mergeRunRecords, restoreRunRecords } from "./runs.ts"
import { homeDirectory } from "./security.ts"

export const RUNS_FILE_VERSION = 1
export const RUNS_FILE_DIRECTORIES = 32

export interface RunsFile {
  readonly write: (records: readonly RunRecord[]) => void
}

export function runsFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(homeDirectory(env), ".pi-lens", "bridge", "runs.json")
}

export async function readRunsFile(
  file: string,
  directory: string,
): Promise<readonly RunRecord[] | undefined> {
  try {
    const text = await readFile(file, "utf8")
    return recordsFromFile(text, directory)
  } catch {
    return undefined
  }
}

/** Pure parse used by tests and the async reader. */
export function recordsFromFile(text: string, directory: string): readonly RunRecord[] | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed) || parsed.version !== RUNS_FILE_VERSION) return undefined
    if (!isRecord(parsed.directories)) return undefined
    const records = parsed.directories[directory]
    if (records === undefined) return []
    return restoreRunRecords(records, directory)
  } catch {
    return undefined
  }
}

export async function writeRunsFile(input: {
  readonly file: string
  readonly directory: string
  readonly records: readonly RunRecord[]
}): Promise<void> {
  const existing = await readDirectories(input.file)
  existing.set(input.directory, [...mergeRunRecords(existing.get(input.directory) ?? [], input.records)])
  const directories = prune(existing)
  const payload = { version: RUNS_FILE_VERSION, directories: Object.fromEntries(directories) }
  const parent = path.dirname(input.file)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const temp = `${input.file}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(temp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 })
    await rename(temp, input.file)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

export function createRunsFile(input: { readonly file: string; readonly directory: string }): RunsFile {
  let tail: Promise<void> = Promise.resolve()
  return {
    write(records) {
      const snapshot = [...records]
      tail = tail
        .then(() => writeRunsFile({ file: input.file, directory: input.directory, records: snapshot }))
        .catch(() => undefined)
    },
  }
}

async function readDirectories(file: string): Promise<Map<string, RunRecord[]>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"))
    if (!isRecord(parsed) || parsed.version !== RUNS_FILE_VERSION) return new Map()
    if (!isRecord(parsed.directories)) return new Map()
    const directories = new Map<string, RunRecord[]>()
    for (const [directory, value] of Object.entries(parsed.directories)) {
      const records = restoreRunRecords(value, directory)
      if (records.length > 0) directories.set(directory, [...records])
    }
    return directories
  } catch {
    return new Map()
  }
}

/** Keeps the most recently active directories, newest first. */
function prune(directories: Map<string, RunRecord[]>): Map<string, RunRecord[]> {
  const entries = [...directories.entries()]
  entries.sort((left, right) => newest(right[1]) - newest(left[1]))
  return new Map(entries.slice(0, RUNS_FILE_DIRECTORIES))
}

function newest(records: readonly RunRecord[]): number {
  let value = 0
  for (const record of records) value = Math.max(value, record.at)
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
