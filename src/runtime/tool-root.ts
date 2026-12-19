// Where this checkout of roundhouse (the tool) is, and the paths under it more than one module reads. The one place that
// knows its own depth under src/: every module takes the root from here, so none depends on the cwd or on where it sits.
// Bun imports modules by their real path, so a checkout reached through a symlink (an installed copy) resolves to itself.
import { resolve, join, sep } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { isRecord } from "./files.ts";

export const TOOL = resolve(import.meta.dir, "../..");
// The slash commands linked into omp's user-level prompts (roundhouse init, the loop, doctor), every *.md here.
export const PROMPTS = "omp/prompts";
// The only extension the loop loads. The optional global Kata hook is independent.
export const MANAGED_EXTENSION = "omp/extensions/roundhouse.ts";
// The launchers (roundhouse, roundhouse.cmd): the folder the loop puts first on its sessions' PATH and doctor looks for.
export const BIN = "bin";
// What the loop runs, so what its digest (toolHash below) covers, recursively: the launchers, the core, omp's files and the
// Bun workspaces (apps/*, the CLI dispatch among them). The Tern plugin's files (plugin.toml and tern/) are left out:
// Tern reloads the plugin itself.
export const TOOL_DIRS = [BIN, "src", "omp", "apps"];
// The one release version: the root package.json's, independent of plugin.toml's (the Tern package's own).
export const VERSION_FILE = "package.json";

// roundhouse's version (VERSION_FILE's `version`; tool is the checkout's root), null when unreadable: doctor and
// `roundhouse --version` print it.
export const toolVersion = (tool: string): string | null => {
	try {
		const p: unknown = JSON.parse(readFileSync(join(tool, VERSION_FILE), "utf8"));
		return p && typeof p === "object" && "version" in p && typeof p.version === "string" ? p.version : null;
	} catch { return null; }
};

// An installed release (src/release/) carries RELEASE_FILE at its root: { version, platform, bun, sha256 }. A development
// checkout has none.
export const RELEASE_FILE = "RELEASE.json";
export interface Release { version: string; platform: string; bun: string; sha256?: string }
export const releaseOf = (tool: string): Release | null => {
	try {
		const r: unknown = JSON.parse(readFileSync(join(tool, RELEASE_FILE), "utf8"));
		return isRecord(r) && typeof r.version === "string" && typeof r.platform === "string" && typeof r.bun === "string"
			? { version: r.version, platform: r.platform, bun: r.bun, ...(typeof r.sha256 === "string" && { sha256: r.sha256 }) } : null;
	} catch { return null; }
};

// The prompt a managed session starts on (the loop's `/<name> <role> <id> …`). A checkout's sessions run the shared
// user-level /roundhouse-next; an installed release's run their own release's, linked under its version (the omp
// harness links it), because one shared link can't be two releases' at once while loops of both run.
export const SESSION_PROMPT = "roundhouse-next";
export const sessionPrompt = (tool: string): string => { const r = releaseOf(tool); return r ? `${SESSION_PROMPT}@${r.version}` : SESSION_PROMPT; };

// One digest of the tool's own files (names and contents): a loop records the one it started with (owner.json
// hash), and `roundhouse tower` tells an installed update from it. Only what the loop runs counts (TOOL_DIRS, every
// nested file: modules under src/, omp's extensions and prompts): dotfiles (Finder's .DS_Store, vim's .x.swp) and editor
// leftovers (x.swp, x~) are skipped, so they never read as an update. The Tern plugin's files aren't hashed: Tern
// reloads the plugin itself and the loop doesn't run them, so a plugin-only update needs no Stop and Start and shows no
// update notice.
const EDITOR_LEFTOVER = /(\.sw[a-p]|~)$/;

export function toolHash(dir: string): string {
	const h = new Bun.CryptoHasher("sha1");
	for (const d of TOOL_DIRS) {
		if (!existsSync(join(dir, d))) continue;
		const files = [...new Bun.Glob("**").scanSync({ cwd: join(dir, d) })].filter((f) => !EDITOR_LEFTOVER.test(f)).map((f) => f.replaceAll(sep, "/")).sort(); // one digest on every OS
		for (const f of files) h.update(`${d}/${f}\0`).update(readFileSync(join(dir, d, f))).update("\0");
	}
	return h.digest("hex");
}
