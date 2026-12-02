/**
 * Bounded analysis scheduling.
 *
 * One promise per absolute path is shared across callers and lanes, so two
 * edits to the same file cannot spawn two analyzers. Inline work is capped at
 * two concurrent analyses; background registration is capped separately so a
 * wide patch cannot queue unbounded processes.
 */

import type { Analysis } from "./analyze.ts"

export type Lane = "inline" | "background"

export const INLINE_CONCURRENCY = 2
export const BACKGROUND_CAP = 4

export interface AnalysisPool {
  /** Coalesces one promise per absolute path across lanes. */
  readonly run: (file: string, options: { signal?: AbortSignal; lane: Lane }) => Promise<Analysis>
  /** Drops a coalesced entry without waiting for its child to settle. */
  readonly forget: (file: string) => void
}

export interface BackgroundQueue {
  /** Returns false when every registration slot is busy. */
  readonly tryRun: (task: () => Promise<void>) => boolean
  readonly size: () => number
}

export function createAnalysisPool(input: {
  runner: (file: string, signal?: AbortSignal) => Promise<Analysis>
  concurrency?: number
}): AnalysisPool {
  const inline = createLimiter(input.concurrency ?? INLINE_CONCURRENCY)
  const background = createLimiter(BACKGROUND_CAP)
  const shared = new Map<string, Promise<Analysis>>()

  return {
    run(file, options) {
      const existing = shared.get(file)
      if (existing !== undefined) return existing
      const limit = options.lane === "inline" ? inline : background
      const promise = limit(() => input.runner(file, options.signal)).finally(() => {
        if (shared.get(file) === promise) shared.delete(file)
      })
      shared.set(file, promise)
      return promise
    },
    forget(file) {
      shared.delete(file)
    },
  }
}

export function createBackgroundQueue(limit: number): BackgroundQueue {
  let active = 0
  return {
    tryRun(task) {
      if (active >= limit) return false
      active += 1
      void task()
        .catch(() => undefined)
        .finally(() => {
          active -= 1
        })
      return true
    },
    size: () => active,
  }
}

function createLimiter(limit: number) {
  let active = 0
  const waiting: (() => void)[] = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve))
    }
    active += 1
    try {
      return await task()
    } finally {
      active -= 1
      waiting.shift()?.()
    }
  }
}
