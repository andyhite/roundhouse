// Where this checkout of roundhouse (the tool) is, and the paths under it more than one module reads. The one place that
// knows its own depth under src/: every module takes the root from here, so none depends on the cwd or on where it sits.
// Bun imports modules by their real path, so a checkout reached through a symlink (an installed copy) resolves to itself.
import { resolve } from "node:path";

export const TOOL = resolve(import.meta.dir, "../..");
// The slash commands linked into omp's user-level prompts (roundhouse init, the loop, doctor), every *.md here.
export const PROMPTS = "omp/prompts";
// The omp extensions sessions load: the kata contract (linked into each checkout's .omp/extensions/kata.js), the
// one-shot session rules and the generator's verify tool.
export const KATA_SOURCE = "omp/extensions/kata.js";
export const ONE_SHOT = "omp/extensions/one-shot.js";
export const VERIFY_TOOL = "omp/extensions/verify.js";
// What the loop runs, so what its digest (core toolHash) covers, recursively. The Tern plugin's files (plugin.toml,
// host.luau and host/, window.luau, ui/, sidebar/) are left out: Tern reloads the plugin itself.
export const TOOL_DIRS = ["bin", "src", "omp"];
