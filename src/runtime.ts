/**
 * Trusted Node resolution.
 *
 * The bridge spawns pi-lens with a Node executable. On Node, use the running
 * interpreter. On Bun, the running executable is the OpenCode binary, so find
 * `node` on PATH and reject a hit inside the workspace; a project-local shim
 * must never become the analyzer runtime.
 */

import { statSync } from "node:fs"
import path from "node:path"

export interface NodeResolutionInput {
  readonly directory: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly versions?: NodeJS.ProcessVersions
  readonly execPath?: string
}

export function resolveNodeExecutable(input: NodeResolutionInput): string {
  const versions = input.versions ?? process.versions
  if (versions.node !== undefined && versions.bun === undefined) {
    return input.execPath ?? process.execPath
  }

  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const names = platform === "win32" ? ["node.exe", "node.cmd", "node"] : ["node"]
  for (const segment of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (segment.length === 0) continue
    for (const name of names) {
      const candidate = path.join(segment, name)
      if (!exists(candidate)) continue
      if (isInside(input.directory, candidate)) continue
      return candidate
    }
  }
  return platform === "win32" ? "node.exe" : "node"
}

function exists(file: string) {
  try {
    statSync(file)
    return true
  } catch {
    return false
  }
}

export function isInside(directory: string, candidate: string) {
  const relative = path.relative(path.resolve(directory), path.resolve(candidate))
  return relative.length === 0 || (!relative.startsWith("..") && !path.isAbsolute(relative))
}
