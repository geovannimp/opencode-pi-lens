/**
 * Turns one completed mutating tool call into the text appended to its result.
 *
 * The tool hook runs before OpenCode returns the model-visible result, so the
 * whole pass is bounded: one deadline per call, at most two analyses at once,
 * at most three files inline, and one shared analysis per absolute path.
 * Cooldown-deferred and overflow files are handed to a bounded background
 * registration queue instead of extending the tool call.
 *
 * A timed-out inline analysis keeps running in the background; the pending
 * path joins the same shared promise instead of spawning a second analyzer.
 *
 * Nothing here can reject through `injectSafely`: every branch returns
 * `undefined` (leave the result untouched) or a block, and an unexpected throw
 * becomes a one-line note instead of a failed edit.
 */
import { analyzeFile, classifyCoverage } from "./analyze.js";
import { isExcluded } from "./coverage.js";
import { editedFiles, resolvePath } from "./files.js";
import { describe } from "./log.js";
import { BACKGROUND_CAP, createAnalysisPool, createBackgroundQueue, } from "./pool.js";
import { parseReport, renderReport } from "./report.js";
import { LANGUAGE_NONE, fileToken, languageOfFile } from "./runs.js";
import { bridgeUnavailableNote, deferredNote, failedNote, overflowNote, pendingNote, render, unavailableNote, unregisteredListNote, warmUnavailableNote, } from "./notes.js";
import { analyzerEnvironment, sanitize } from "./security.js";
import { createRegistrationTracker } from "./worklist.js";
/** One inline pass handles at most this many files; a wider patch is disclosed. */
export const INLINE_FILE_CAP = 3;
/** Overall budget for the analyses one tool call waits for. */
export const INLINE_BUDGET_MS = 6_000;
export function createRuntime(input) {
    const env = input.env ?? analyzerEnvironment(input.config.inheritEnv);
    const tracker = input.tracker ?? createRegistrationTracker();
    const background = input.background ?? createBackgroundQueue(BACKGROUND_CAP);
    const pool = input.pool ??
        createAnalysisPool({
            runner: (file, signal) => analyzeFile({
                command: input.analyze,
                directory: input.directory,
                file,
                timeoutMs: input.config.timeoutMs,
                env,
                ...(signal === undefined ? {} : { signal }),
            }),
        });
    const pending = new Map();
    const trackPending = (sessionID, file, promise) => {
        if (tracker.isRegistered(sessionID, file))
            return;
        const existing = pending.get(sessionID);
        if (existing?.has(file) === true)
            return;
        const session = existing ?? new Map();
        session.set(file, promise);
        pending.set(sessionID, session);
        tracker.pending(sessionID, file);
        const cleanup = () => {
            const current = pending.get(sessionID);
            if (current?.get(file) !== promise)
                return;
            current.delete(file);
            if (current.size === 0)
                pending.delete(sessionID);
        };
        void promise.then(cleanup, cleanup);
    };
    return {
        generation: input.generation ?? 0,
        directory: input.directory,
        config: input.config,
        coverage: input.coverage,
        cooldown: input.cooldown,
        analyze: input.analyze,
        now: input.now ?? Date.now,
        env,
        pool,
        tracker,
        background,
        warm: input.warm ?? (async () => true),
        ...(input.onUnavailable === undefined ? {} : { onUnavailable: input.onUnavailable }),
        ...(input.onBackgroundError === undefined ? {} : { onBackgroundError: input.onBackgroundError }),
        ...(input.onRun === undefined ? {} : { onRun: input.onRun }),
        inlineBudgetMs: input.inlineBudgetMs ?? INLINE_BUDGET_MS,
        trackPending,
        async waitPending(sessionID, timeoutMs) {
            const session = pending.get(sessionID);
            if (session === undefined || session.size === 0)
                return [];
            await Promise.race([
                Promise.all([...session.values()].map((promise) => promise.catch(() => undefined))),
                sleep(timeoutMs),
            ]);
            return [...(pending.get(sessionID)?.keys() ?? [])];
        },
        clearPending(sessionID) {
            pending.delete(sessionID);
        },
    };
}
export async function buildInjection(runtime, completion, observer) {
    const files = unique(editedFiles(completion)
        .map((file) => resolvePath(runtime.directory, file))
        .filter((file) => !isExcluded(runtime.coverage, file)));
    if (files.length === 0)
        return undefined;
    const language = languageOfFile(files[0] ?? "");
    const notify = (input) => {
        try {
            const handler = observer ?? runtime.onRun;
            handler?.({ lane: "edit", tool: completion.tool, language, ...input });
        }
        catch {
            // Run metrics are a side channel; they never affect the injection.
        }
    };
    const notifyFile = (file, input) => {
        const token = fileToken(file);
        notify({
            ...input,
            language: languageOfFile(file),
            ...(token === undefined ? {} : { file: token }),
        });
    };
    const sessionID = completion.sessionID ?? "";
    const notes = [];
    const surfaced = runtime.tracker.drainUnregistered(sessionID);
    if (surfaced.length > 0)
        notes.push(unregisteredListNote(runtime.directory, surfaced));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), runtime.inlineBudgetMs);
    timer.unref?.();
    if (!runtime.config.coldFallback && !(await warmAvailable(runtime, controller.signal))) {
        clearTimeout(timer);
        notes.push(warmUnavailableNote());
        notify({ outcome: "skipped", reason: "no warm MCP" });
        return render(notes);
    }
    const now = runtime.now();
    const ready = [];
    const deferred = [];
    for (const file of files) {
        if (runtime.cooldown.shouldAnalyze(sessionID, file, now))
            ready.push(file);
        else
            deferred.push(file);
    }
    for (const file of ready)
        runtime.cooldown.mark(sessionID, file, now);
    const batch = ready.slice(0, INLINE_FILE_CAP);
    const overflow = ready.slice(INLINE_FILE_CAP);
    const analyses = [];
    try {
        const settled = await Promise.all(batch.map(async (file) => ({
            file,
            analysis: await analysisOf(runtime, file, controller.signal),
        })));
        analyses.push(...settled);
    }
    finally {
        clearTimeout(timer);
    }
    const expired = controller.signal.aborted;
    const blocks = [];
    const pending = [];
    let unavailable;
    let failed;
    for (const { file, analysis } of analyses) {
        if (analysis.kind === "clean") {
            runtime.tracker.registered(sessionID, file);
            notifyFile(file, { outcome: "clean" });
            continue;
        }
        if (analysis.kind === "report") {
            runtime.tracker.registered(sessionID, file);
            const coverage = classifyCoverage(analysis.stdout);
            if (coverage === "unavailable") {
                notifyFile(file, { outcome: "skipped", reason: "not covered by pi-lens" });
                continue;
            }
            if (coverage === "partial") {
                notifyFile(file, { outcome: "skipped", reason: "coverage partial (deferred/silent)" });
                continue;
            }
            const report = parseReport(analysis.stdout);
            const total = report.findings.length + report.hidden;
            notifyFile(file, total > 0 ? { outcome: "findings", count: total } : { outcome: "clean" });
            const block = renderReport(report, runtime.config.maxFindings);
            if (block !== undefined)
                blocks.push(block);
            continue;
        }
        if (expired && analysis.kind === "failed") {
            pending.push(file);
            notifyFile(file, { outcome: "skipped", reason: "pending" });
            continue;
        }
        if (analysis.kind === "unavailable") {
            unavailable ??= unavailableNote(analysis.detail);
            runtime.tracker.unregistered(sessionID, file);
            runtime.onUnavailable?.();
            notifyFile(file, { outcome: "error", reason: analysis.detail });
            continue;
        }
        failed ??= failedNote(analysis.detail);
        runtime.tracker.unregistered(sessionID, file);
        notifyFile(file, { outcome: "error", reason: analysis.detail });
    }
    if (pending.length > 0) {
        const registered = pending.map((file) => registerInBackground(runtime, sessionID, file));
        notes.push(pendingNote(runtime.directory, pending, registered.filter((value) => value).length, runtime.inlineBudgetMs));
    }
    if (deferred.length > 0) {
        const registered = deferred.map((file) => registerInBackground(runtime, sessionID, file));
        notes.push(deferredNote(runtime.directory, runtime.config.cooldownMs, deferred, registered.filter((value) => value).length));
    }
    if (overflow.length > 0) {
        let registered = 0;
        for (const file of overflow) {
            if (registerInBackground(runtime, sessionID, file))
                registered += 1;
        }
        notes.push(overflowNote(overflow.length, registered));
    }
    if (unavailable !== undefined)
        blocks.push(unavailable);
    if (failed !== undefined)
        blocks.push(failed);
    if (analyses.length === 0 && deferred.length > 0) {
        notify({ outcome: "skipped", reason: "cooldown" });
    }
    return render([...blocks, ...notes]);
}
/**
 * Wraps `buildInjection` so a bridge-internal failure is disclosed rather than
 * silently skipping diagnostics, while the editing tool result still succeeds.
 */
export async function injectSafely(runtime, completion, onError) {
    const notify = (run) => {
        try {
            runtime.onRun?.(run);
        }
        catch {
            // Run metrics are a side channel; they never affect the tool result.
        }
    };
    try {
        return await buildInjection(runtime, completion, notify);
    }
    catch (error) {
        onError?.(error);
        notify({
            lane: "edit",
            tool: completion.tool,
            language: coveredLanguage(runtime, completion),
            outcome: "error",
            reason: describe(error),
        });
        return bridgeUnavailableNote(describe(error));
    }
}
function coveredLanguage(runtime, completion) {
    const file = editedFiles(completion)
        .map((value) => resolvePath(runtime.directory, value))
        .find((value) => !isExcluded(runtime.coverage, value));
    if (file === undefined)
        return LANGUAGE_NONE;
    return languageOfFile(file);
}
function registerInBackground(runtime, sessionID, file) {
    if (runtime.tracker.isRegistered(sessionID, file))
        return true;
    if (runtime.tracker.isPending(sessionID, file))
        return true;
    let start;
    const gate = new Promise((resolve) => {
        start = resolve;
    });
    let settle;
    const completion = new Promise((resolve) => {
        settle = resolve;
    });
    const accepted = runtime.background.tryRun(async () => {
        await gate;
        try {
            const analysis = await runtime.pool.run(file, { lane: "background" });
            if (analysis.kind === "clean" || analysis.kind === "report") {
                runtime.tracker.registered(sessionID, file);
                return;
            }
            runtime.tracker.unregistered(sessionID, file);
            if (analysis.kind === "unavailable")
                runtime.onUnavailable?.();
        }
        catch (error) {
            runtime.tracker.unregistered(sessionID, file);
            runtime.onBackgroundError?.(error);
        }
        finally {
            settle();
        }
    });
    if (!accepted)
        return false;
    runtime.trackPending(sessionID, file, completion);
    start();
    return true;
}
async function analysisOf(runtime, file, signal) {
    // The child continues after the inline deadline; the pending path joins this
    // same shared promise instead of starting a second analyzer.
    const analysis = runtime.pool.run(file, { lane: "inline" });
    if (signal.aborted)
        return { kind: "failed", detail: "cancelled" };
    return await new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled)
                return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            resolve(value);
        };
        const onAbort = () => finish({ kind: "failed", detail: "cancelled" });
        signal.addEventListener("abort", onAbort, { once: true });
        analysis.then(finish, (error) => finish({ kind: "failed", detail: sanitize(describe(error), 300) }));
    });
}
async function warmAvailable(runtime, signal) {
    if (signal.aborted)
        return false;
    return await new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled)
                return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            resolve(value);
        };
        const onAbort = () => finish(false);
        signal.addEventListener("abort", onAbort, { once: true });
        runtime.warm().then((value) => finish(value), () => finish(false));
    });
}
function unique(files) {
    const seen = new Set();
    const result = [];
    for (const file of files) {
        if (seen.has(file))
            continue;
        seen.add(file);
        result.push(file);
    }
    return result;
}
function sleep(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}
