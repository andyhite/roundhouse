// Where this checkout of roundhouse (the tool) is, and the paths under it more than one module reads. The one place that
// knows its own depth under src/: every module takes the root from here, so none depends on the cwd or on where it sits.
// Bun imports modules by their real path, so a checkout reached through a symlink (an installed copy) resolves to itself.
import { resolve, join, sep } from "node:path";
import { existsSync, readFileSync } from "node:fs";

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
