/**
 * Session lifecycle bridge.
 *
 * OpenCode publishes `session.execution.{succeeded,failed,interrupted}` when a
 * session reaches idle after a turn. That is the closest analogue of pi-lens's
 * Stop hook, so it drives turn-end settlement. Every non-empty settlement
 * report is offered back as bounded untrusted data in a synthetic message that
 * never resumes the session; the CLI has already acknowledged the delivery by
 * the time the bridge sees it, so dropping a report would lose it.
 */

import type { Plugin } from "@opencode/plugin"
import path from "node:path"
import type { Cooldown } from "./coverage.ts"
import { type Log, describe } from "./log.ts"
import { LANGUAGE_NONE, type RunInput } from "./runs.ts"
import { sanitize, settlementText } from "./security.ts"
import { runTurnEnd } from "./turnend.ts"
import { type TestLane, turnEndDecision } from "./turnend-policy.ts"
import { checkForUpdate, type UpdateLatch, type UpdateStamp } from "./version.ts"

export type SessionID = Parameters<Plugin.Context["session"]["get"]>[0]["sessionID"]

const PENDING_SETTLE_MS = 2_000

/**
 * Serialization invariant owner: every turn-end settlement passes through this
 * queue, so two sessions never drive pi-lens at the same time. The per-session
 * coalescing in `startLifecycle` layers on top; it is not the serialization
 * mechanism.
 */
export interface TurnEndQueue {
  readonly run: <T>(task: () => Promise<T>) => Promise<T>
  readonly active: () => number
}

export interface LifecycleDeps {
  readonly cooldown: Cooldown
  readonly log: Log
  /** False while the bridge is off (pi-lens unresolved): settlement is skipped. */
  readonly available: () => boolean
  /** Resolved analysis argv; undefined while the bridge is off. */
  readonly analyze: () => readonly string[] | undefined
  /** Run settlement even when the execution registered no covered edits. */
  readonly forceSettlement: boolean
  /** Allow settlement while pi-lens's own test lane is enabled. */
  readonly turnEndTests: boolean
  /** Allow turn-end settlement, including project scans. */
  readonly turnEndScans: boolean
  /** Reads pi-lens's effective test toggle at settlement time. */
  readonly testLane: () => TestLane
  /** This plugin instance's location, used to reject other sessions. */
  readonly directory?: string
  readonly worklist: {
    readonly hasWork: (sessionID: SessionID) => boolean
    /** Paths whose registration finished unsuccessfully, surfaced once. */
    readonly drainUnregistered: (sessionID: SessionID) => readonly string[]
    /** Waits for pending background registrations and returns those still pending. */
    readonly wait: (sessionID: SessionID, timeoutMs: number) => Promise<readonly string[]>
    readonly clear: (sessionID: SessionID) => void
  }
  /** Allowlisted child environment for the settlement subprocess. */
  readonly env?: NodeJS.ProcessEnv
  /** True when a warm pi-lens MCP server is connected. */
  readonly warm?: () => Promise<boolean>
  /** Shared serialization point for every settlement in this plugin instance. */
  readonly queue: TurnEndQueue
  /** Test seam. */
  readonly runTurnEnd?: typeof runTurnEnd
  readonly onMcpStatus?: () => void
  /** Observes one settlement attempt; never affects the synthetic message. */
  readonly record?: (run: RunInput) => void
  readonly updates?: {
    readonly storage: {
      readonly get: (key: string) => Promise<unknown>
      readonly set: (key: string, value: UpdateStamp) => Promise<void>
    }
    readonly packageRoot: () => string | undefined
    readonly latch?: UpdateLatch
  }
  readonly reconnect?: {
    readonly initialMs: number
    readonly maxMs: number
    readonly stabilityMs?: number
  }
}

/** The two session operations settlement needs, so it is testable without a host. */
export interface LifecycleHost {
  readonly session: {
    readonly get: (input: { sessionID: SessionID }) => Promise<{
      parentID?: SessionID | undefined
      location?: { readonly directory: string } | undefined
    }>
    readonly synthetic: (input: { sessionID: SessionID; text: string; resume?: boolean }) => Promise<unknown>
  }
}

export interface Terminal {
  readonly sessionID: SessionID
  readonly directory: string
}

export function createTurnEndQueue(): TurnEndQueue {
  let tail: Promise<unknown> = Promise.resolve()
  let active = 0
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const next = tail.then(async () => {
        active += 1
        try {
          return await task()
        } finally {
          active -= 1
        }
      })
      tail = next.then(
        () => undefined,
        () => undefined,
      )
      return next
    },
    active: () => active,
  }
}

export function startLifecycle(ctx: Plugin.Context, deps: LifecycleDeps): () => void {
  const controller = new AbortController()
  const handled = new Set<string>()
  // Coalescing and retry machinery layered on TurnEndQueue (the serialization
  // owner): one settlement runs per session and only the latest terminal state
  // is kept, but this is defense-in-depth, not the cross-session invariant.
  const pendingTerminal = new Map<SessionID, Terminal>()
  const activeSessions = new Set<SessionID>()

  void consume((event) => {
    if (event.type === "mcp.status.changed") {
      if (event.data.server === "pi-lens") deps.onMcpStatus?.()
      return
    }
    const terminal = terminalOf(event, ctx.location.directory)
    if (terminal === undefined) return
    if (handled.has(event.id)) return
    remember(handled, event.id)
    schedule(terminal)
  })

  return () => controller.abort()

  function schedule(terminal: Terminal) {
    if (activeSessions.has(terminal.sessionID)) {
      // The latest terminal state is the only one settlement needs.
      pendingTerminal.set(terminal.sessionID, terminal)
      return
    }
    activeSessions.add(terminal.sessionID)
    void runSettlement(terminal)
  }

  async function runSettlement(terminal: Terminal) {
    try {
      await settleTurnEnd(ctx, deps, terminal)
    } catch (error) {
      deps.log("turn-end", `turn-end settlement failed: ${sanitize(describe(error), 300)}`)
    } finally {
      activeSessions.delete(terminal.sessionID)
      const next = pendingTerminal.get(terminal.sessionID)
      pendingTerminal.delete(terminal.sessionID)
      if (next !== undefined) schedule(next)
    }
  }

  async function consume(handle: (event: SessionEvent) => void) {
    const initial = deps.reconnect?.initialMs ?? 1_000
    const maximum = deps.reconnect?.maxMs ?? 30_000
    const stability = deps.reconnect?.stabilityMs ?? 30_000
    let delay = initial
    while (!controller.signal.aborted) {
      const connectedAt = Date.now()
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          if (Date.now() - connectedAt >= stability) delay = initial
          // SAFETY: the public event union is wider than this file needs; the
          // narrowed fields are read only after terminalOf checks `type`.
          handle(event as unknown as SessionEvent)
        }
        if (controller.signal.aborted) return
        deps.log("events", "event stream ended; resubscribing")
      } catch (error) {
        if (controller.signal.aborted) return
        deps.log("events", `event stream failed: ${sanitize(describe(error), 300)}`)
      }
      await sleep(delay, controller.signal)
      delay = Math.min(delay * 2, maximum)
    }
  }
}

interface SessionEvent {
  readonly id: string
  readonly type: string
  readonly location?: { readonly directory: string }
  readonly data: {
    readonly sessionID: SessionID
    readonly server?: string
  }
}

function terminalOf(event: SessionEvent, fallback: string): Terminal | undefined {
  if (
    event.type !== "session.execution.succeeded" &&
    event.type !== "session.execution.failed" &&
    event.type !== "session.execution.interrupted"
  ) {
    return undefined
  }
  const directory = event.location?.directory ?? fallback
  return { sessionID: event.data.sessionID, directory }
}

export async function settleTurnEnd(host: LifecycleHost, deps: LifecycleDeps, terminal: Terminal) {
  let recorded = false
  const report = (input: Pick<RunInput, "outcome" | "count" | "reason">) => {
    if (recorded) return
    recorded = true
    try {
      deps.record?.({ lane: "turnend", tool: "turn-end", language: LANGUAGE_NONE, ...input })
    } catch {
      // Run metrics are a side channel; they never affect settlement.
    }
  }

  if (!deps.available()) {
    report({ outcome: "skipped", reason: "off" })
    return
  }
  const command = deps.analyze()
  if (command === undefined) {
    report({ outcome: "skipped", reason: "off" })
    return
  }

  const session = await readSession(host, deps, terminal.sessionID)
  if (session?.parentID !== undefined) {
    report({ outcome: "skipped", reason: "subagent" })
    return
  }

  const directory = session?.location?.directory ?? terminal.directory
  if (deps.directory !== undefined && !sameDirectory(directory, deps.directory)) {
    deps.log(
      "turn-end-location",
      `skipping settlement for ${terminal.sessionID}: session location ${directory} is not this plugin's location ${deps.directory}`,
    )
    report({ outcome: "skipped", reason: "other location" })
    return
  }

  try {
    if (!deps.turnEndScans) {
      deps.log(
        "turn-end-scans",
        "turn-end settlement skipped: set turnEndScans: true (with the host trust gate) to allow the settlement scans",
      )
      report({ outcome: "skipped", reason: "scans off" })
      return
    }

    const pending = await deps.worklist.wait(terminal.sessionID, PENDING_SETTLE_MS)
    if (pending.length > 0) {
      deps.log(
        "turn-end-pending",
        `${pending.length} registration(s) were still pending after ${PENDING_SETTLE_MS}ms: ${pending.slice(0, 5).join(", ")}`,
      )
    }

    const unregistered = deps.worklist.drainUnregistered(terminal.sessionID)
    if (unregistered.length > 0) {
      const shown = unregistered.slice(0, 5).join(", ")
      const extra = unregistered.length - Math.min(unregistered.length, 5)
      deps.log(
        "turn-end-unregistered",
        `not registered for turn-end settlement: ${shown}${extra > 0 ? ` and ${extra} more` : ""}`,
      )
    }

    if (!deps.forceSettlement && !deps.worklist.hasWork(terminal.sessionID)) {
      deps.log(
        "turn-end-skip",
        `no covered edit was registered for ${terminal.sessionID}; turn-end settlement skipped`,
      )
      report({ outcome: "skipped", reason: "no covered edit" })
      return
    }

    const decision = turnEndDecision(deps.turnEndTests, deps.testLane())
    if (!decision.run) {
      deps.log("turn-end-tests", decision.detail ?? "turn-end settlement skipped: test lane enabled")
      report({ outcome: "skipped", reason: "test lane" })
      return
    }

    if (deps.warm !== undefined && !(await deps.warm())) {
      deps.log(
        "turn-end-skip",
        `no warm pi-lens MCP server is connected in ${directory}; turn-end settlement skipped`,
      )
      report({ outcome: "skipped", reason: "no warm MCP" })
      return
    }

    if (deps.updates !== undefined) {
      void checkForUpdate({
        storage: deps.updates.storage,
        packageRoot: deps.updates.packageRoot(),
        log: deps.log,
        ...(deps.updates.latch === undefined ? {} : { latch: deps.updates.latch }),
      }).catch((error: unknown) =>
        deps.log("update-check", `update probe failed: ${sanitize(describe(error), 300)}`),
      )
    }

    const execute = deps.runTurnEnd ?? runTurnEnd
    const runOnce = () =>
      execute({
        command,
        directory,
        ...(deps.env === undefined ? {} : { env: deps.env }),
      })
    const outcome = await deps.queue.run(runOnce)
    if (outcome.kind === "failed") {
      deps.log("turn-end", `turn-end settlement failed in ${directory}: ${outcome.detail}`)
      report({ outcome: "error", reason: outcome.detail })
      return
    }
    if (outcome.kind === "skipped") {
      deps.log("turn-end-skip", outcome.detail)
      report({ outcome: "skipped", reason: outcome.detail })
      return
    }
    if (outcome.kind === "empty") {
      report({ outcome: "skipped", reason: "empty" })
      return
    }
    const pendingNote =
      pending.length === 0
        ? ""
        : `pi-lens: ${pending.length} file(s) were still pending at settlement and may not be covered: ${pending.slice(0, 5).join(", ")}.\n\n`
    report({ outcome: "findings" })
    await host.session.synthetic({
      sessionID: terminal.sessionID,
      text: settlementText(`${pendingNote}${outcome.text}`),
      resume: false,
    })
  } catch (error) {
    deps.log("turn-end", `turn-end settlement failed in ${directory}: ${sanitize(describe(error), 300)}`)
    report({ outcome: "error", reason: describe(error) })
  } finally {
    // The next turn's first edit must analyze instead of deferring.
    deps.cooldown.clear(terminal.sessionID)
    deps.worklist.clear(terminal.sessionID)
  }
}

async function readSession(host: LifecycleHost, deps: LifecycleDeps, sessionID: SessionID) {
  try {
    return await host.session.get({ sessionID })
  } catch (error) {
    deps.log("session-get", `could not read session ${sessionID}: ${sanitize(describe(error), 300)}`)
    return undefined
  }
}

function sameDirectory(left: string, right: string) {
  return path.resolve(left) === path.resolve(right)
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(done, ms)
    timer.unref?.()
    signal.addEventListener("abort", done, { once: true })

    function done() {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
  })
}

function remember(handled: Set<string>, id: string, capacity = 1_000) {
  handled.add(id)
  while (handled.size > capacity) {
    const oldest = handled.values().next()
    if (oldest.done) break
    handled.delete(oldest.value)
  }
}
