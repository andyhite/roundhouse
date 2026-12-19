// The headless host's process helper (proc.c): compiled once with the system `cc` into the state dir, named by the source's
// hash so a changed source never runs a stale binary. It needs macOS's process attribution (docs/standalone/worker-safety.md).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateDir } from "../../runtime/platform.ts";

const SOURCE = join(import.meta.dir, "proc.c");

// The path of the compiled helper. Throws an Error saying why when it can't exist here or can't be built.
export function ensureHelper(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
	if (platform !== "darwin") throw new Error("the headless host needs macOS process attribution (proc.c); this platform has none");
	const hash = createHash("sha256").update(readFileSync(SOURCE)).digest("hex").slice(0, 12);
	const out = join(stateDir(env, platform), "bin", `proc-${hash}`);
	if (existsSync(out)) return out;
	mkdirSync(dirname(out), { recursive: true });
	const tmp = `${out}.${process.pid}.tmp`; // a racing builder renames its own: either result is the same binary
	const r = spawnSync("cc", ["-O1", "-o", tmp, SOURCE], { encoding: "utf8" });
	if (r.error || r.status !== 0) {
		rmSync(tmp, { force: true });
		throw new Error(`couldn't compile the headless host's process helper with cc (${r.error ? r.error.message : (r.stderr || `exit ${r.status}`).trim().slice(0, 300)}): install the Xcode command line tools (xcode-select --install)`);
	}
	renameSync(tmp, out);
	return out;
}
