/**
 * Bounded analysis scheduling.
 *
 * One promise per absolute path is shared across callers and lanes, so two
 * edits to the same file cannot spawn two analyzers. Inline work is capped at
 * two concurrent analyses; background registration is capped separately so a
 * wide patch cannot queue unbounded processes.
 */
export const INLINE_CONCURRENCY = 2;
export const BACKGROUND_CAP = 4;
export function createAnalysisPool(input) {
    const inline = createLimiter(input.concurrency ?? INLINE_CONCURRENCY);
    const background = createLimiter(BACKGROUND_CAP);
    const shared = new Map();
    return {
        run(file, options) {
            const existing = shared.get(file);
            if (existing !== undefined)
                return existing;
            const limit = options.lane === "inline" ? inline : background;
            const promise = limit(() => input.runner(file, options.signal)).finally(() => {
                if (shared.get(file) === promise)
                    shared.delete(file);
            });
            shared.set(file, promise);
            return promise;
        },
        forget(file) {
            shared.delete(file);
        },
    };
}
export function createBackgroundQueue(limit) {
    let active = 0;
    return {
        tryRun(task) {
            if (active >= limit)
                return false;
            active += 1;
            void task()
                .catch(() => undefined)
                .finally(() => {
                active -= 1;
            });
            return true;
        },
        size: () => active,
    };
}
function createLimiter(limit) {
    let active = 0;
    const waiting = [];
    return async (task) => {
        if (active >= limit) {
            await new Promise((resolve) => waiting.push(resolve));
        }
        active += 1;
        try {
            return await task();
        }
        finally {
            active -= 1;
            waiting.shift()?.();
        }
    };
}
