// Single entry point for the loop's omp -e. A restored tab needs its role and paths before any tool registers.
import { readFileSync } from "node:fs";
import { isObject } from "../../src/config/load.ts";
import { runEnvFile } from "../../src/loop/sessions.ts";
import type { OmpApi } from "../internal/api.ts";
import { registerGuards } from "../internal/guards.ts";
import { registerSession } from "../internal/session.ts";
import { registerVerify } from "../internal/verify.ts";

// A Tern restart (its daemon quit, crashed or the machine rebooted) runs a session's omp again in its tab with
// `--restore <session>`; tern 0.9.55–0.9.60 keep the `env …` the loop put before omp, but tern 0.9.40 dropped it: the env of
// an omp that runs without ROUNDHOUSE_MANAGED, read back from the file the loop saved beside its run's --config overlay
// (runEnvFile in src/loop/sessions.ts), or null when the env is there or the overlay is no run's.
export function restoredEnv(argv: string[], env: NodeJS.ProcessEnv): Record<string, unknown> | null {
	if (env.ROUNDHOUSE_MANAGED === "1") return null;
	for (let i = argv.indexOf("--config"); i >= 0; i = argv.indexOf("--config", i + 1)) {
		const file = runEnvFile(argv[i + 1] ?? "");
		if (file) try { const saved: unknown = JSON.parse(readFileSync(file, "utf8")); if (isObject(saved)) return saved; } catch {}
	}
	return null;
}

export default function roundhouse(pi: OmpApi) {
	Object.assign(process.env, restoredEnv(process.argv, process.env));
	if (process.env.ROUNDHOUSE_MANAGED !== "1") return;
	registerGuards(pi);
	registerVerify(pi);
	registerSession(pi);
}
