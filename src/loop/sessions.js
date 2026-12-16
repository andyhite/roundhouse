// Launching a session: its tab's name and program, its PATH and the env file it reads.
import { join } from "node:path";

// A run's saved env, beside its --config overlay (<run>.config.yml → <run>.env, JSON; neither ends in .json, so neither is
// read as a record): the env its tab's command sets, which omp/extensions/one-shot.js reads back into an omp Tern restarted without
// it (restoredEnv). Null for an overlay that isn't a run's.
export const runEnvFile = (config) => (config.endsWith(".config.yml") ? `${config.slice(0, -".config.yml".length)}.env` : null);

// A session's PATH: the tool's bin first, so its `roundhouse` is this tool's, then path, joined with platform's
// separator (`;` on Windows, `:` elsewhere).
export const sessionPath = (platform, tool, path = "") => `${join(tool, "bin")}${platform === "win32" ? ";" : ":"}${path}`;

// A tab's program: argv (omp …) with vars set. On macOS and Linux `env K=V … argv`, which execs omp, so the tab's
// program is omp itself and Tern lists it as an agent (the block's rows, Tern's banner and the needs-you count follow
// that). Windows has no env: bun runs the tool's launcher (src/runtime/launch.js), which sets vars from envFile (JSON, vars as
// saved there) and runs argv as its child, so no value is quoted on a command line.
export function tabProgram(platform, vars, envFile, argv, tool, bun = process.execPath) {
	if (platform !== "win32") return ["env", ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), ...argv];
	return [bun, join(tool, "src/runtime/launch.js"), envFile, ...argv];
}

// The name the loop gives a session's tab. Tern's rename takes NAME as a bare positional and has no `--`, so a
// title that starts with `-` would parse as a flag; its leading dashes become U+2010 (the same glyph).
export const tabName = (title, role, id, failed = false) => `${title || id} · ${failed ? "✗ " : ""}${role}`.replace(/^-+/, (d) => "\u2010".repeat(d.length));
