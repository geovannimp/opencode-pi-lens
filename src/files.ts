/**
 * File-target extraction and path normalization for one completed tool call.
 *
 * OpenCode's built-in mutating tools report their targets differently: edit and
 * write carry `input.path`, while patch reports applied targets in its result.
 */

import os from "node:os"
import path from "node:path"

export interface ToolCompletion {
  readonly tool: string
  readonly input: unknown
  readonly output: unknown
  readonly metadata?: unknown
}

export function editedFiles(completion: ToolCompletion): readonly string[] {
  if (completion.tool === "edit" || completion.tool === "write") {
    const file = readPath(completion.input)
    return file === undefined ? [] : [file]
  }
  if (completion.tool === "patch") {
    return unique([
      ...readApplied(completion.output)
        .filter((item) => item.type !== "delete")
        .map((item) => item.target),
      ...readMetadataFiles(completion.metadata),
    ])
  }
  return []
}

export function display(directory: string, file: string) {
  const relative = path.relative(directory, file)
  if (relative.length === 0 || relative.startsWith("..")) return file
  // Injected text is agent-facing Markdown: keep one separator on every OS.
  return relative.split(path.sep).join("/")
}

export function resolvePath(directory: string, file: string) {
  if (file === "~") return os.homedir()
  if (file.startsWith("~/") || file.startsWith("~\\")) {
    return path.join(os.homedir(), file.slice(2).split("\\").join(path.sep))
  }
  return path.isAbsolute(file) ? path.normalize(file) : path.resolve(directory, file)
}

function readPath(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const value = (input as { path?: unknown }).path
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function readMetadataFiles(metadata: unknown): readonly string[] {
  if (typeof metadata !== "object" || metadata === null || !("files" in metadata)) return []
  const files = metadata.files
  if (!Array.isArray(files)) return []
  return files.flatMap((item) => {
    if (typeof item !== "object" || item === null || !("status" in item) || !("file" in item)) {
      return []
    }
    const { status, file } = item
    if (typeof status !== "string" || typeof file !== "string" || file.length === 0) return []
    return status === "deleted" ? [] : [file]
  })
}

function unique(files: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const file of files) {
    if (seen.has(file)) continue
    seen.add(file)
    result.push(file)
  }
  return result
}

function readApplied(output: unknown): readonly { type: string; target: string }[] {
  if (typeof output !== "object" || output === null) return []
  const applied = (output as { applied?: unknown }).applied
  if (!Array.isArray(applied)) return []
  return applied.flatMap((item) => {
    if (typeof item !== "object" || item === null) return []
    const { type, target } = item as { type?: unknown; target?: unknown }
    if (typeof type !== "string" || typeof target !== "string") return []
    return [{ type, target }]
  })
}
