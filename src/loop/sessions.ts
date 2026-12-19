// Launching a session: its tab's name and program, its PATH and the env file it reads.
import { dirname, join } from "node:path";
import { BIN } from "../runtime/tool-root.ts";

// A run's saved env, beside its --config overlay (<run>.config.yml → <run>.env, JSON; neither ends in .json, so neither is
// read as a record): the env its tab's command sets, which omp/extensions/roundhouse.ts reads back into an omp Tern restarted without
// it (restoredEnv). Null for an overlay that isn't a run's.
export const runEnvFile = (config: string): string | null => (config.endsWith(".config.yml") ? `${config.slice(0, -".config.yml".length)}.env` : null);

// A session's PATH: the tool's bin first, so its `roundhouse` is this tool's, then the folder of the Bun this process
// runs on (an installed release's own runtime/, which no login shell puts on PATH), so the launchers' `bun` is that one,
// then path, joined with platform's separator (`;` on Windows, `:` elsewhere).
export const sessionPath = (platform: NodeJS.Platform, tool: string, path = "", runtime = dirname(process.execPath)): string => [join(tool, BIN), runtime, path].join(platform === "win32" ? ";" : ":");

// A tab's program: argv (omp …) with vars set. On macOS and Linux `env K=V … argv`, which execs omp, so the tab's
// program is omp itself and Tern lists it as an agent (the block's rows, Tern's banner and the needs-you count follow
// that). Windows has no env: bun runs the tool's launcher (src/runtime/launch.ts), which sets vars from envFile (JSON, vars as
// saved there) and runs argv as its child, so no value is quoted on a command line.
export function tabProgram(platform: NodeJS.Platform, vars: Record<string, string>, envFile: string | null, argv: string[], tool: string, bun = process.execPath): string[] {
	if (platform !== "win32") return ["env", ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), ...argv];
	return [bun, join(tool, "src/runtime/launch.ts"), envFile ?? "", ...argv];
}

// The name the loop gives a session's tab. Tern's rename takes NAME as a bare positional and has no `--`, so a
// title that starts with `-` would parse as a flag; its leading dashes become U+2010 (the same glyph).
export const tabName = (title: string | null | undefined, role: string, id: string, failed = false): string => `${title || id} · ${failed ? "✗ " : ""}${role}`.replace(/^-+/, (d) => "\u2010".repeat(d.length));
