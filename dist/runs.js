/**
 * Bounded run history for pi-lens activity.
 *
 * One record is one concluded occurrence: an edit injection pass, a turn-end
 * settlement attempt, or an agent-initiated pi-lens MCP call. Records carry
 * only bounded summaries — never raw analyzer output, tool output, or paths'
 * contents. Every text field passes the bridge's redaction boundary on entry.
 *
 * The store is a per-directory ring with oldest-first eviction and a
 * non-observed subscriber list, so a recorder or delivery failure cannot alter
 * a tool result, a settlement message, or an MCP call outcome.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { sanitize } from "./security.js";
export const RUN_LIMIT = 20;
export const RUN_REASON_CAP = 160;
export const RUN_TOOL_CAP = 80;
export const RUN_FILE_CAP = 120;
export const LANGUAGE_NONE = "--";
const LANES = new Set(["edit", "turnend", "agent"]);
const OUTCOMES = new Set(["findings", "clean", "error", "skipped"]);
export function createRunStore(directory, options = {}) {
    const limit = Math.max(1, options.limit ?? RUN_LIMIT);
    const now = options.now ?? Date.now;
    let records = [];
    const handlers = new Set();
    const snapshot = () => [...records];
    return {
        record(input) {
            try {
                const record = normalize(input, directory, `run_${randomUUID()}`, now());
                if (record === undefined)
                    return undefined;
                records = [...records, record];
                if (records.length > limit)
                    records = records.slice(records.length - limit);
                for (const handler of handlers) {
                    try {
                        handler(record);
                    }
                    catch {
                        // A subscriber is a side channel; it cannot fail the recorder.
                    }
                }
                return record;
            }
            catch {
                return undefined;
            }
        },
        snapshot,
        subscribe(handler) {
            handlers.add(handler);
            return () => {
                handlers.delete(handler);
            };
        },
        restore(value) {
            try {
                records = restoreRunRecords(value, directory, limit);
            }
            catch {
                // A corrupt or hostile state source is ignored, never surfaced.
            }
        },
        serialize() {
            return JSON.stringify({ version: 1, records: snapshot() });
        },
    };
}
/** Validates and bounds persisted records; used by the state file reader too. */
export function restoreRunRecords(value, directory, limit = RUN_LIMIT) {
    const raw = recordsArray(value);
    const restored = [];
    for (const item of raw) {
        const record = restoreRecord(item, directory);
        if (record !== undefined)
            restored.push(record);
    }
    return restored.slice(Math.max(0, restored.length - Math.max(1, limit)));
}
/** True when two directories refer to the same location. */
export function sameDirectory(left, right) {
    try {
        return path.resolve(left) === path.resolve(right);
    }
    catch {
        return left === right;
    }
}
/** Lowercased extension token for a covered path, or `--`. */
export function languageOfFile(file) {
    return languageToken(path.extname(file));
}
export function languageToken(value) {
    if (typeof value !== "string")
        return LANGUAGE_NONE;
    const token = value.replace(/^\./, "").toLowerCase();
    if (/^[a-z0-9+#]{1,12}$/.test(token))
        return token;
    return LANGUAGE_NONE;
}
/** Last path segment of a run's file, redacted and bounded; `undefined` otherwise. */
export function fileToken(value) {
    if (typeof value !== "string")
        return undefined;
    const name = value.split(/[\\/]/).pop() ?? "";
    if (name.length === 0 || name === "." || name === "..")
        return undefined;
    return cleanText(name, RUN_FILE_CAP);
}
/** Merges two bounded histories by id, oldest first, keeping the newest `limit`. */
export function mergeRunRecords(current, incoming, limit = RUN_LIMIT) {
    const byID = new Map();
    for (const record of current)
        byID.set(record.id, record);
    for (const record of incoming)
        byID.set(record.id, record);
    const merged = [...byID.values()].sort(compare);
    return merged.slice(Math.max(0, merged.length - Math.max(1, limit)));
}
function compare(left, right) {
    if (left.at !== right.at)
        return left.at - right.at;
    if (left.id < right.id)
        return -1;
    if (left.id > right.id)
        return 1;
    return 0;
}
function normalize(input, directory, id, at) {
    if (!LANES.has(input.lane))
        return undefined;
    if (!OUTCOMES.has(input.outcome))
        return undefined;
    const tool = cleanText(input.tool, RUN_TOOL_CAP);
    if (tool === undefined)
        return undefined;
    const reason = cleanText(input.reason, RUN_REASON_CAP);
    const file = fileToken(input.file);
    const sessionID = cleanText(input.sessionID, RUN_TOOL_CAP);
    const count = validCount(input.count);
    return {
        id,
        directory,
        lane: input.lane,
        tool,
        language: languageToken(input.language),
        outcome: input.outcome,
        ...(count === undefined ? {} : { count }),
        ...(file === undefined ? {} : { file }),
        ...(reason === undefined ? {} : { reason }),
        at,
        ...(sessionID === undefined ? {} : { sessionID }),
    };
}
function restoreRecord(value, directory) {
    if (!isRecord(value))
        return undefined;
    if (typeof value.id !== "string" || value.id.length === 0)
        return undefined;
    if (typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0)
        return undefined;
    if (typeof value.directory !== "string" || value.directory.length === 0)
        return undefined;
    const target = directory ?? value.directory;
    if (!sameDirectory(value.directory, target))
        return undefined;
    if (typeof value.lane !== "string" || !LANES.has(value.lane))
        return undefined;
    if (typeof value.outcome !== "string" || !OUTCOMES.has(value.outcome))
        return undefined;
    return normalize({
        lane: value.lane,
        outcome: value.outcome,
        tool: typeof value.tool === "string" ? value.tool : "pi-lens",
        ...(typeof value.language === "string" ? { language: value.language } : {}),
        ...(typeof value.count === "number" ? { count: value.count } : {}),
        ...(typeof value.file === "string" ? { file: value.file } : {}),
        ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
        ...(typeof value.sessionID === "string" ? { sessionID: value.sessionID } : {}),
    }, target, value.id, value.at);
}
function recordsArray(value) {
    if (Array.isArray(value))
        return value;
    if (!isRecord(value))
        return [];
    if (Array.isArray(value.records))
        return value.records;
    return [];
}
function validCount(value) {
    if (typeof value !== "number")
        return undefined;
    if (!Number.isInteger(value) || value < 0)
        return undefined;
    return value;
}
function cleanText(value, cap) {
    if (typeof value !== "string")
        return undefined;
    const text = sanitize(value, cap).replace(/\s+/g, " ").trim();
    if (text.length === 0)
        return undefined;
    return text;
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
