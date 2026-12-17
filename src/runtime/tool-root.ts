// Where this checkout of roundhouse (the tool) is, and the paths under it more than one module reads. The one place that
// knows its own depth under src/: every module takes the root from here, so none depends on the cwd or on where it sits.
// Bun imports modules by their real path, so a checkout reached through a symlink (an installed copy) resolves to itself.
import { resolve, join, sep } from "node:path";
import { existsSync, readFileSync } from "node:fs";

export const TOOL = resolve(import.meta.dir, "../..");
// The slash commands linked into omp's user-level prompts (roundhouse init, the loop, doctor), every *.md here.
export const PROMPTS = "omp/prompts";
// The omp extensions sessions load: the kata contract (linked into each checkout's .omp/extensions/kata.js), the
// one-shot session rules and the generator's verify tool.
export const KATA_SOURCE = "omp/extensions/kata.ts";
export const ONE_SHOT = "omp/extensions/one-shot.ts";
export const VERIFY_TOOL = "omp/extensions/verify.ts";
// What the loop runs, so what its digest (toolHash in src/runtime/tool-root.ts) covers, recursively. The Tern plugin's files (plugin.toml and
// tern/) are left out: Tern reloads the plugin itself.
export const TOOL_DIRS = ["bin", "src", "omp"];

// roundhouse's version, plugin.toml's (the package Tern installs; tool is its root), null when unreadable: doctor and
// `roundhouse --version` print it.
export const toolVersion = (tool: string): string | null => { try { const t = Bun.TOML.parse(readFileSync(join(tool, "plugin.toml"), "utf8")); return "version" in t && typeof t.version === "string" ? t.version : null; } catch { return null; } };

// omp reads kata's contract from each checkout's .omp/extensions/kata.js (never user-level, so only
// roundhouse projects get it). The link stays out of git status via the repo's info/exclude.
export const KATA_EXT = ".omp/extensions/kata.js";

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
