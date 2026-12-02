import type { Plugin } from "@opencode/plugin"
import { fileURLToPath } from "node:url"
import { analyzeFile } from "./src/analyze.ts"
import { TRUST_ENV, normalizeExtension, resolveConfig } from "./src/config.ts"
import { createCooldown, createCoverage, isExcluded } from "./src/coverage.ts"
import { pickLauncherUrl } from "./src/entries.ts"
import { editedFiles, resolvePath } from "./src/files.ts"
import { type Runtime, createRuntime, injectSafely } from "./src/injection.ts"
import { agentRun, isAgentTool, registeredAgentTool } from "./src/lane.ts"
import { createTurnEndQueue, startLifecycle } from "./src/lifecycle.ts"
import { createLog, describe } from "./src/log.ts"
import {
  type LocalMcpConfig,
  type McpEditorLike,
  type McpRecord,
  MCP_RECORD_KEY,
  MCP_SERVER_NAME,
  createMcpConfig,
  ensurePiLensMcp,
  isSelfOwned,
  recordOf,
  recordOfValue,
} from "./src/mcp-register.ts"
import { BACKGROUND_CAP, createAnalysisPool, createBackgroundQueue } from "./src/pool.ts"
import { type Resolution, createResolver } from "./src/resolver.ts"
import { RunsRpc } from "./src/rpc.ts"
import { type RunInput, createRunStore } from "./src/runs.ts"
import { createRunsFile, readRunsFile, runsFilePath } from "./src/runs-file.ts"
import { resolveNodeExecutable } from "./src/runtime.ts"
import { analyzerEnvironment, sanitize } from "./src/security.ts"
import { readTestLane } from "./src/turnend-policy.ts"
import { createUpdateLatch } from "./src/version.ts"
import { createWarmGate } from "./src/warm.ts"
import { createRegistrationTracker } from "./src/worklist.ts"

const OFF_LABEL =
  "opencode-pi-lens inactive: pi-lens was not found — reinstall the plugin or install pi-lens; no diagnostics will be injected until then."
const RECOVERING_LABEL =
  "opencode-pi-lens unavailable: pi-lens stopped responding — rechecking; no diagnostics are injected until it recovers."
const LABELED_SESSIONS = 500
const MCP_RETRY_INITIAL_MS = 60_000
const MCP_RETRY_MAX_MS = 5 * 60_000
const MCP_LAUNCHER = pickLauncherUrl(fileURLToPath(new URL(".", import.meta.url)))

type CompletionEvent = {
  readonly sessionID: string
  readonly tool: string
  readonly input: unknown
  result: {
    readonly output?: unknown
    readonly content?: unknown
    readonly metadata?: unknown
  }
}

interface AnalysisContext {
  readonly directory: string
  readonly command: readonly string[]
  readonly timeoutMs: number
  readonly env: NodeJS.ProcessEnv
}

export default {
  id: "opencode-pi-lens",
  async setup(ctx: Plugin.Context) {
    const log = createLog()
    const { config, blockedOptions } = resolveConfig(ctx.options)
    if (blockedOptions.length > 0) {
      log(
        "trust",
        `ignored execution-sensitive options (${blockedOptions.join(", ")}); set ${TRUST_ENV}=1 in the host environment to allow them`,
      )
    }

    const coverage = createCoverage(config)
    const cooldown = createCooldown(config.cooldownMs)
    const env = analyzerEnvironment(config.inheritEnv)
    /** Session coverage-verdict cache: extension token -> covered/uncovered (design decision 4). */
    const verdicts = new Map<string, boolean>()
    const attributeExtensions = () => {
      const covered = new Set<string>()
      for (const extension of config.extensions) covered.add(normalizeExtension(extension))
      for (const [extension, verdict] of verdicts) {
        if (verdict) covered.add(`.${extension}`)
      }
      return covered
    }
    const runs = createRunStore(ctx.location.directory)
    const runsPath = runsFilePath()
    const runsFile = createRunsFile({ file: runsPath, directory: ctx.location.directory })
    const recordRun = (input: RunInput) => {
      try {
        runs.record(input)
      } catch {
        // Run metrics are a side channel; they never affect a tool result.
      }
    }
    const persisted = await readRunsFile(runsPath, ctx.location.directory)
    if (persisted !== undefined && persisted.length > 0) runs.restore({ records: persisted })
    let rpcRegistration: { readonly dispose: () => Promise<void> } | undefined
    let emitRun: ((record: RunInput) => void) | undefined
    try {
      const registration = await ctx.rpc.register(RunsRpc, {
        snapshot: async () => ({ records: [...runs.snapshot()] }),
      })
      rpcRegistration = registration
      emitRun = (record) => {
        const payload: Record<string, unknown> = { ...record }
        void registration.events
          .emit("run", payload)
          .catch((error: unknown) =>
            log("runs", `run event not delivered: ${sanitize(describe(error), 300)}`),
          )
      }
    } catch (error) {
      log("runs", `rpc channel unavailable; using the state file: ${sanitize(describe(error), 300)}`)
    }
    runs.subscribe((record) => {
      emitRun?.(record)
      runsFile.write(runs.snapshot())
    })
    const labeled = new Map<string, string>()
    const tracker = createRegistrationTracker((sessionID, kind, value) => {
      log("worklist-evict", `${kind} evicted for ${sessionID}: ${value}`)
    })
    const background = createBackgroundQueue(BACKGROUND_CAP)
    const analysisContext: { current?: AnalysisContext } = {}
    const pool = createAnalysisPool({
      runner: (file, signal) => {
        const current = analysisContext.current
        if (current === undefined) {
          return Promise.resolve({ kind: "failed" as const, detail: "analysis context is unavailable" })
        }
        return analyzeFile({
          command: current.command,
          directory: current.directory,
          file,
          timeoutMs: current.timeoutMs,
          env: current.env,
          ...(signal === undefined ? {} : { signal }),
        })
      },
    })

    let runtime: Runtime | undefined
    let resolution: Resolution | undefined
    let generation = 0
    let mcpDesired: Resolution | undefined
    let mcpTransformRegistered = false
    let mcpRecord: McpRecord | undefined
    let mcpRetryTimer: NodeJS.Timeout | undefined
    let mcpRetryDelay = MCP_RETRY_INITIAL_MS

    const warm = createWarmGate({
      coldFallback: config.coldFallback,
      list: () => ctx.mcp.list(),
    })

    const activate = (found: Resolution) => {
      resolution = found
      generation += 1
      const current = generation
      analysisContext.current = {
        directory: ctx.location.directory,
        command: found.analyze,
        timeoutMs: config.timeoutMs,
        env,
      }
      runtime = createRuntime({
        directory: ctx.location.directory,
        config,
        coverage,
        cooldown,
        analyze: found.analyze,
        env,
        tracker,
        pool,
        background,
        generation: current,
        warm: warm.available,
        onUnavailable: () => {
          if (current !== generation) return
          runtime = undefined
          resolution = undefined
          analysisContext.current = undefined
          resolver.invalidate()
        },
        onBackgroundError: (error) =>
          log("background", `background registration rejected: ${sanitize(describe(error), 300)}`),
        onRun: recordRun,
      })
      void ensureMcp(found).catch((error: unknown) => {
        log("mcp-register", `could not register the pi-lens MCP server: ${sanitize(describe(error), 300)}`)
      })
    }

    const resolver = createResolver({
      ...(config.command === undefined ? {} : { commandOverride: config.command }),
      directory: ctx.location.directory,
      node: resolveNodeExecutable({ directory: ctx.location.directory, env: process.env }),
      onActive: (found) => {
        activate(found)
      },
    })

    const applyMcp = (editor: McpEditorLike) => {
      const found = mcpDesired
      if (found === undefined) return
      const input = {
        autoSession: config.autoSession,
        ...(config.inheritEnv ? {} : { launcher: MCP_LAUNCHER }),
      }
      const existing = editor.get(MCP_SERVER_NAME)
      if (existing === undefined) {
        const created = createMcpConfig(found, input)
        editor.set(MCP_SERVER_NAME, created)
        persistMcpRecord(found, created)
        return
      }

      if (isSelfOwned(existing, mcpRecord)) {
        const expected = createMcpConfig(found, input)
        if (!isSelfOwned(existing, recordOf(found, expected))) {
          editor.set(MCP_SERVER_NAME, expected)
          persistMcpRecord(found, expected)
        }
        return
      }

      const outcome = ensurePiLensMcp(editor, found, input)
      if (outcome.health === "disabled" || outcome.health === "mismatched") {
        log(
          "mcp-entry",
          `existing pi-lens MCP entry is ${outcome.health}; the bridge will not modify it, so the warm lane may be unavailable`,
        )
      }
    }

    function persistMcpRecord(found: Resolution, configValue: LocalMcpConfig) {
      const record = recordOf(found, configValue)
      mcpRecord = record
      const stored = {
        server: record.server,
        command: [...record.command],
        ...(record.environment === undefined ? {} : { environment: { ...record.environment } }),
      }
      void ctx.storage.set(MCP_RECORD_KEY, stored).catch((error: unknown) => {
        log("mcp-register", `could not persist the pi-lens MCP record: ${sanitize(describe(error), 300)}`)
      })
    }

    async function ensureMcp(found: Resolution) {
      if (!config.mcpRegistration) return
      clearMcpRetry()
      try {
        const stored = recordOfValue(await ctx.storage.get(MCP_RECORD_KEY))
        if (stored !== undefined) mcpRecord = stored
        mcpDesired = found
        if (!mcpTransformRegistered) {
          await ctx.mcp.transform((editor) => applyMcp(editor))
          mcpTransformRegistered = true
        }
        await ctx.mcp.reload()
        mcpRetryDelay = MCP_RETRY_INITIAL_MS
      } catch (error) {
        log("mcp-register", `could not register the pi-lens MCP server: ${sanitize(describe(error), 300)}`)
        scheduleMcpRetry(found)
      }
    }

    function scheduleMcpRetry(found: Resolution) {
      if (!config.mcpRegistration || mcpRetryTimer !== undefined) return
      mcpRetryTimer = setTimeout(() => {
        mcpRetryTimer = undefined
        void ensureMcp(found).catch((error: unknown) => {
          log("mcp-register", `could not register the pi-lens MCP server: ${sanitize(describe(error), 300)}`)
        })
      }, mcpRetryDelay)
      mcpRetryTimer.unref?.()
      mcpRetryDelay = Math.min(mcpRetryDelay * 2, MCP_RETRY_MAX_MS)
    }

    function clearMcpRetry() {
      if (mcpRetryTimer === undefined) return
      clearTimeout(mcpRetryTimer)
      mcpRetryTimer = undefined
    }

    await ctx.tool.hook("execute.after", async (event) => {
      await recordAgentCall({
        tool: event.tool,
        input: event.input,
        status: event.status,
        ...(event.status === "completed"
          ? { output: event.result.output, content: event.result.content }
          : { errorText: event.error.message }),
      })
      if (event.status !== "completed") return
      try {
        if (runtime === undefined) {
          resolver.start()
          const found = resolver.snapshot()
          if (found === undefined) {
            emitLabel(event)
            return
          }
          activate(found)
        }

        const active = runtime
        if (active === undefined) return
        const block = await injectSafely(
          active,
          {
            tool: event.tool,
            input: event.input,
            output: event.result.output,
            metadata: event.result.metadata,
            sessionID: String(event.sessionID),
          },
          (error) => log("injection", `post-edit analysis failed: ${sanitize(describe(error), 300)}`),
        )
        if (block !== undefined) appendText(event, block)
      } catch (error) {
        log("injection", `post-edit analysis failed: ${sanitize(describe(error), 300)}`)
        appendText(
          event,
          `pi-lens: bridge unavailable (${sanitize(describe(error), 300)}) — the edit result is unaffected.`,
        )
      }
    })

    const stopLifecycle = startLifecycle(ctx, {
      cooldown,
      log,
      directory: ctx.location.directory,
      available: () => runtime !== undefined,
      analyze: () => resolution?.analyze,
      forceSettlement: config.forceSettlement,
      turnEndTests: config.turnEndTests,
      turnEndScans: config.turnEndScans,
      testLane: () => readTestLane(),
      worklist: {
        hasWork: (sessionID) => runtime?.tracker.hasWork(String(sessionID)) ?? false,
        drainUnregistered: (sessionID) => runtime?.tracker.drainUnregistered(String(sessionID)) ?? [],
        wait: (sessionID, timeoutMs) =>
          runtime?.waitPending(String(sessionID), timeoutMs) ?? Promise.resolve([]),
        clear: (sessionID) => {
          runtime?.tracker.clear(String(sessionID))
          runtime?.clearPending(String(sessionID))
        },
      },
      env,
      warm: warm.connected,
      queue: createTurnEndQueue(),
      onMcpStatus: () => warm.invalidate(),
      record: recordRun,
      updates: {
        storage: ctx.storage,
        packageRoot: () => resolution?.packageRoot,
        latch: createUpdateLatch(),
      },
    })

    resolver.start()

    return () => {
      stopLifecycle()
      resolver.stop()
      clearMcpRetry()
      if (rpcRegistration !== undefined) {
        void rpcRegistration
          .dispose()
          .catch((error: unknown) => log("runs", `rpc cleanup failed: ${sanitize(describe(error), 300)}`))
      }
    }

    async function recordAgentCall(event: {
      readonly tool: string
      readonly input: unknown
      readonly status: "completed" | "error"
      readonly output?: unknown
      readonly content?: unknown
      readonly errorText?: string
    }): Promise<void> {
      if (!isAgentTool(event.tool)) return
      try {
        const tools = await ctx.tool.list()
        if (!registeredAgentTool(tools, event.tool)) return
        const run = agentRun(
          {
            tool: event.tool,
            input: event.input,
            status: event.status,
            ...(event.output === undefined ? {} : { output: event.output }),
            ...(event.content === undefined ? {} : { content: event.content }),
            ...(event.errorText === undefined ? {} : { errorText: event.errorText }),
          },
          attributeExtensions(),
        )
        if (run !== undefined) recordRun(run)
      } catch (error) {
        log("runs", `agent call not recorded: ${sanitize(describe(error), 300)}`)
      }
    }

    /** OFF state speaks once per session, on the first edit outside exclusions. */
    function emitLabel(event: CompletionEvent) {
      const targeted = editedFiles({
        tool: event.tool,
        input: event.input,
        output: event.result.output,
        metadata: event.result.metadata,
      })
        .map((file) => resolvePath(ctx.location.directory, file))
        .filter((file) => !isExcluded(coverage, file))
      if (targeted.length === 0) return
      const state = resolver.status()
      if (state === "unknown" || state === "active") return
      const labelState = state === "recovering" ? "recovering" : "off"
      const sessionID = String(event.sessionID)
      if (labeled.get(sessionID) === labelState) return
      rememberLabel(labeled, sessionID, labelState)
      appendText(event, labelState === "recovering" ? RECOVERING_LABEL : OFF_LABEL)
    }
  },
}

function appendText(event: { result: { readonly content?: unknown } }, text: string) {
  const content = event.result.content
  event.result = {
    ...event.result,
    content:
      content === undefined
        ? text
        : typeof content === "string"
          ? `${content}\n\n${text}`
          : Array.isArray(content)
            ? [...content, { type: "text", text }]
            : text,
  }
}

function rememberLabel(seen: Map<string, string>, sessionID: string, state: string) {
  seen.delete(sessionID)
  seen.set(sessionID, state)
  while (seen.size > LABELED_SESSIONS) {
    const oldest = seen.keys().next()
    if (oldest.done) break
    seen.delete(oldest.value)
  }
}
