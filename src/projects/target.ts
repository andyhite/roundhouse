// Which registered project a CLI command means: an id, a path (one with a separator, ~, . or ..; resolved to the main
// checkout it sits in and that checkout's identity), a display name only one listed project has, or, with no target,
// the checkout the command runs in. Never a folder name or a guess: a name two projects share is refused with both ids.
import { homedir } from "node:os";
import { resolve } from "node:path";
import { isUuid } from "../runtime/project-state.ts";
import { RegistryError, resolvePath, type Listed, type RegistryDeps } from "./registry.ts";

const short = (id: string) => id.slice(0, 8);
const pathLike = (s: string) => s === "." || s === ".." || s.startsWith("~") || /[\\/]/.test(s);
// A path as typed: ~ for HOME, relative to cwd.
export const typedPath = (p: string, cwd: string, env: NodeJS.ProcessEnv) => resolve(cwd, p.replace(/^~(?=$|[\\/])/, env.HOME || homedir()));

export async function resolveTarget(deps: RegistryDeps & { cwd: string }, listed: Listed[], arg: string | undefined): Promise<Listed> {
	if (arg !== undefined && isUuid(arg)) {
		const hit = listed.find((p) => p.id === arg);
		if (!hit) throw new RegistryError("refused", `${arg} isn't a registered project`, "List them with roundhouse projects list.");
		return hit;
	}
	if (arg === undefined || pathLike(arg)) {
		const r = await resolvePath(deps, arg === undefined ? deps.cwd : typedPath(arg, deps.cwd, deps.env ?? process.env));
		if (!r.ok) throw new RegistryError("refused", r.why, r.next);
		const hit = listed.find((p) => p.id === r.id);
		if (!hit) throw new RegistryError("refused", `${r.root} isn't a registered project`, `Add it: roundhouse projects add ${r.root}`);
		return hit;
	}
	const hits = listed.filter((p) => p.shown === arg);
	if (hits.length === 1 && hits[0]) return hits[0];
	if (hits.length) throw new RegistryError("refused", `${hits.length} projects are named ${arg}: ${hits.map((p) => `${short(p.id)} at ${p.path ?? "(no location)"}`).join(", ")}`, "Name it by its id or its path.");
	throw new RegistryError("refused", `no project is named ${arg}`, "Name it by its display name, id or path (roundhouse projects list).");
}
