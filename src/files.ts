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
}

export function editedFiles(completion: ToolCompletion): readonly string[] {
  if (completion.tool === "edit" || completion.tool === "write") {
    const file = readPath(completion.input)
    return file === undefined ? [] : [file]
  }
  if (completion.tool === "patch") {
    return readApplied(completion.output)
      .filter((item) => item.type !== "delete")
      .map((item) => item.target)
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
