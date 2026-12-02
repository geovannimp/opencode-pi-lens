/**
 * MCP self-registration.
 *
 * A bare install has no `pi-lens` MCP entry; registering one from the resolved
 * package root gives the pull lane without any config editing. An entry the
 * user already wrote is never touched. The bridge records the entry it created
 * so a later server-path change updates only that entry.
 *
 * When the bridge owns the entry and full environment inheritance is not
 * opted in, the command goes through a small launcher that filters the child
 * environment. OpenCode merges the host environment into the MCP child, so a
 * config-level environment map alone cannot remove host secrets.
 */
export const MCP_SERVER_NAME = "pi-lens";
export const AUTO_SESSION_ENV = "PI_LENS_MCP_AUTO_SESSION";
export const MCP_RECORD_KEY = "pi-lens-mcp-registration";
/** Registers only when absent and reports the health of an existing entry. */
export function ensurePiLensMcp(editor, resolution, input = { autoSession: false }) {
    const existing = editor.get(MCP_SERVER_NAME);
    if (existing !== undefined) {
        return { registered: false, health: inspect(existing, resolution) };
    }
    const config = createMcpConfig(resolution, input);
    editor.set(MCP_SERVER_NAME, config);
    return { registered: true, health: "ok" };
}
/** Returns true when this call registered the entry. */
export function registerPiLensMcp(editor, resolution, input = { autoSession: false }) {
    return ensurePiLensMcp(editor, resolution, input).registered;
}
export function createMcpConfig(resolution, input) {
    const command = input.launcher === undefined
        ? [resolution.node, resolution.server]
        : [resolution.node, input.launcher, resolution.server];
    return {
        type: "local",
        command,
        ...(input.autoSession || input.environment !== undefined
            ? {
                environment: {
                    ...(input.autoSession ? { [AUTO_SESSION_ENV]: "1" } : {}),
                    ...input.environment,
                },
            }
            : {}),
    };
}
/** True when the existing entry is the exact config the bridge records as its own. */
export function isSelfOwned(existing, record) {
    if (record === undefined)
        return false;
    if (typeof existing !== "object" || existing === null)
        return false;
    const config = existing;
    return (Array.isArray(config.command) &&
        sameStrings(config.command, record.command) &&
        sameEnvironment(config.environment, record.environment));
}
export function recordOf(resolution, config) {
    return {
        server: resolution.server,
        command: config.command,
        ...(config.environment === undefined ? {} : { environment: config.environment }),
    };
}
export function recordOfValue(value) {
    if (typeof value !== "object" || value === null)
        return undefined;
    const record = value;
    if (typeof record.server !== "string" || !Array.isArray(record.command))
        return undefined;
    if (record.command.some((part) => typeof part !== "string"))
        return undefined;
    if (record.environment !== undefined &&
        (typeof record.environment !== "object" || record.environment === null)) {
        return undefined;
    }
    return {
        server: record.server,
        command: record.command,
        ...(record.environment === undefined
            ? {}
            : { environment: record.environment }),
    };
}
function inspect(existing, resolution) {
    if (typeof existing !== "object" || existing === null)
        return "mismatched";
    const config = existing;
    if (config.disabled === true)
        return "disabled";
    if (config.type !== "local" || !Array.isArray(config.command))
        return "mismatched";
    return config.command.includes(resolution.server) ? "ok" : "mismatched";
}
function sameStrings(left, right) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}
function sameEnvironment(left, right) {
    if (left === undefined && right === undefined)
        return true;
    if (typeof left !== "object" || left === null || right === undefined)
        return false;
    const entries = Object.entries(left);
    if (entries.length !== Object.keys(right).length)
        return false;
    return entries.every(([key, value]) => right[key] === value);
}
