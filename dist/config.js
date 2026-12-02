/**
 * Plugin options, resolved once when the plugin loads.
 *
 * Every option has a working default: the plugin is registered with an empty
 * options object in the common case. Invalid option values fail setup loudly
 * instead of silently falling back, because a mistyped extension list would
 * otherwise read as "pi-lens found nothing".
 *
 * Security-relevant behavior is opt-in: the bridge does not execute
 * repository-controlled tests, project-local tool binaries, or a
 * configuration-supplied command unless the user asks for it.
 */
export const TRUST_ENV = "PILENS_BRIDGE_TRUSTED_OPTIONS";
export const MAX_EXCLUDE_PATTERNS = 256;
export const MAX_EXCLUDE_PATTERN_CHARS = 512;
const DEFAULT_EXCLUDE = [
    "**/node_modules/**",
    "**/.git/**",
    "**/dist/**",
    "**/build/**",
    "**/target/**",
    "**/vendor/**",
    "**/.venv/**",
    "**/__pycache__/**",
];
export const defaultConfig = {
    allowCommandOverride: false,
    extensions: [],
    exclude: DEFAULT_EXCLUDE,
    cooldownMs: 3_000,
    maxFindings: 10,
    timeoutMs: 20_000,
    turnEndTests: false,
    turnEndScans: false,
    coldFallback: false,
    inheritEnv: false,
    autoSession: false,
    forceSettlement: false,
    mcpRegistration: true,
};
export function trustedOptions(source = process.env) {
    return source[TRUST_ENV] === "1";
}
export function resolveConfig(options, trusted = trustedOptions()) {
    const blocked = new Set();
    const allowCommandOverride = readGatedBoolean(options.allowCommandOverride, "allowCommandOverride", trusted, blocked);
    return {
        config: {
            command: readCommand(options.command, allowCommandOverride, trusted, blocked),
            allowCommandOverride,
            extensions: (readStrings(options.extensions, "extensions") ?? []).map(normalizeExtension),
            exclude: readExclude(options.exclude),
            cooldownMs: readNumber(options.cooldownMs, "cooldownMs") ?? defaultConfig.cooldownMs,
            maxFindings: readNumber(options.maxFindings, "maxFindings") ?? defaultConfig.maxFindings,
            timeoutMs: readNumber(options.timeoutMs, "timeoutMs") ?? defaultConfig.timeoutMs,
            turnEndTests: readGatedBoolean(options.turnEndTests, "turnEndTests", trusted, blocked),
            turnEndScans: readGatedBoolean(options.turnEndScans, "turnEndScans", trusted, blocked),
            coldFallback: readGatedBoolean(options.coldFallback, "coldFallback", trusted, blocked),
            inheritEnv: readGatedBoolean(options.inheritEnv, "inheritEnv", trusted, blocked),
            autoSession: readGatedBoolean(options.autoSession, "autoSession", trusted, blocked),
            forceSettlement: readBoolean(options.forceSettlement, "forceSettlement") ?? defaultConfig.forceSettlement,
            mcpRegistration: readBoolean(options.mcpRegistration, "mcpRegistration") ?? defaultConfig.mcpRegistration,
        },
        blockedOptions: [...blocked],
        trusted,
    };
}
function readGatedBoolean(value, name, trusted, blocked) {
    const fallback = defaultConfig[name];
    if (value === undefined)
        return fallback;
    if (!trusted) {
        if (value !== false)
            blocked.add(name);
        return false;
    }
    return readBoolean(value, name) ?? fallback;
}
export function normalizeExtension(extension) {
    const lower = extension.toLowerCase();
    return lower.startsWith(".") ? lower : `.${lower}`;
}
function readCommand(value, allowCommandOverride, trusted, blocked) {
    if (value === undefined)
        return undefined;
    if (!trusted) {
        blocked.add("command");
        return undefined;
    }
    if (!allowCommandOverride) {
        throw new Error("opencode-pi-lens: options.command requires options.allowCommandOverride: true because it executes a configuration-supplied program");
    }
    const command = readStrings(value, "command");
    if (command === undefined || command.length === 0) {
        throw new Error("opencode-pi-lens: options.command must be a non-empty array of strings");
    }
    return command;
}
function readExclude(value) {
    const patterns = readStrings(value, "exclude") ?? defaultConfig.exclude;
    if (patterns.length > MAX_EXCLUDE_PATTERNS) {
        throw new Error(`opencode-pi-lens: options.exclude must contain at most ${MAX_EXCLUDE_PATTERNS} patterns`);
    }
    if (patterns.some((pattern) => pattern.length > MAX_EXCLUDE_PATTERN_CHARS)) {
        throw new Error(`opencode-pi-lens: options.exclude patterns must be at most ${MAX_EXCLUDE_PATTERN_CHARS} characters`);
    }
    return patterns;
}
function readStrings(value, name) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim().length === 0)) {
        throw new Error(`opencode-pi-lens: options.${name} must be an array of non-empty strings`);
    }
    return value;
}
function readNumber(value, name) {
    if (value === undefined)
        return undefined;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new Error(`opencode-pi-lens: options.${name} must be a finite number >= 0`);
    }
    return value;
}
function readBoolean(value, name) {
    if (value === undefined)
        return undefined;
    if (typeof value !== "boolean") {
        throw new Error(`opencode-pi-lens: options.${name} must be a boolean`);
    }
    return value;
}
