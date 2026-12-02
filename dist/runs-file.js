/**
 * File fallback for run metrics.
 *
 * The RPC channel is primary, but the same records are mirrored to one small
 * state file so the TUI can recover without restarting OpenCode when the
 * channel is missing or interrupted. Writes are atomic (temp + rename) and
 * serialized; reads validate, redact, and bound every record again, so a
 * corrupt or hostile file degrades to "no history" instead of surfacing data.
 */
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { mergeRunRecords, restoreRunRecords } from "./runs.js";
import { homeDirectory } from "./security.js";
export const RUNS_FILE_VERSION = 1;
export const RUNS_FILE_DIRECTORIES = 32;
export function runsFilePath(env = process.env) {
    return path.join(homeDirectory(env), ".pi-lens", "bridge", "runs.json");
}
export async function readRunsFile(file, directory) {
    try {
        const text = await readFile(file, "utf8");
        return recordsFromFile(text, directory);
    }
    catch {
        return undefined;
    }
}
/** Pure parse used by tests and the async reader. */
export function recordsFromFile(text, directory) {
    try {
        const parsed = JSON.parse(text);
        if (!isRecord(parsed) || parsed.version !== RUNS_FILE_VERSION)
            return undefined;
        if (!isRecord(parsed.directories))
            return undefined;
        const records = parsed.directories[directory];
        if (records === undefined)
            return [];
        return restoreRunRecords(records, directory);
    }
    catch {
        return undefined;
    }
}
export async function writeRunsFile(input) {
    const existing = await readDirectories(input.file);
    existing.set(input.directory, [...mergeRunRecords(existing.get(input.directory) ?? [], input.records)]);
    const directories = prune(existing);
    const payload = { version: RUNS_FILE_VERSION, directories: Object.fromEntries(directories) };
    const parent = path.dirname(input.file);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const temp = `${input.file}.${process.pid}.${Date.now()}.tmp`;
    try {
        await writeFile(temp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
        await rename(temp, input.file);
    }
    catch (error) {
        await unlink(temp).catch(() => undefined);
        throw error;
    }
}
export function createRunsFile(input) {
    let tail = Promise.resolve();
    return {
        write(records) {
            const snapshot = [...records];
            tail = tail
                .then(() => writeRunsFile({ file: input.file, directory: input.directory, records: snapshot }))
                .catch(() => undefined);
        },
    };
}
async function readDirectories(file) {
    try {
        const parsed = JSON.parse(await readFile(file, "utf8"));
        if (!isRecord(parsed) || parsed.version !== RUNS_FILE_VERSION)
            return new Map();
        if (!isRecord(parsed.directories))
            return new Map();
        const directories = new Map();
        for (const [directory, value] of Object.entries(parsed.directories)) {
            const records = restoreRunRecords(value, directory);
            if (records.length > 0)
                directories.set(directory, [...records]);
        }
        return directories;
    }
    catch {
        return new Map();
    }
}
/** Keeps the most recently active directories, newest first. */
function prune(directories) {
    const entries = [...directories.entries()];
    entries.sort((left, right) => newest(right[1]) - newest(left[1]));
    return new Map(entries.slice(0, RUNS_FILE_DIRECTORIES));
}
function newest(records) {
    let value = 0;
    for (const record of records)
        value = Math.max(value, record.at);
    return value;
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
