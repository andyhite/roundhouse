// Which interactive agents each listed project's Dojo and Discuss may use (towerView's `dojo`). Pure.
//
// dojoOf(repos, interactive, agents, loops, home) -> { [listed repo's dir]: [{ pane, cwd, shown, state, aliases? }] }, by pane;
// shown is cwd as the UI shows it (~ for home), cwd stays absolute for matching.
// - interactive: { [pane]: { cwd, managed, aliases? } }, the window's agents (cx.agents:list): each one's working directory,
//   whether its command names ROUNDHOUSE_MANAGED=1 (a loop's worker: tern/window/dojo.luau decides that much, so no
//   command line leaves the window) and the other spellings of cwd verified as that folder (src/tower/tower.ts fills them in
//   from the filesystem; passed on when there are any). agents: { [pane]: state } (working, waiting_input, idle, exited).
//   loops: the panes the loops' sessions run (a Set of pane ids as strings).
// - An agent belongs to the listed repo whose folder holds its cwd at the deepest level, any spelling of it in repo.dirs
//   (its worktrees too): a project named like another, in another checkout, never gets it, and a repo inside another's
//   folder gets its own; one at the same depth in two at once (a checkout that is the other's worktree) is in both.
// - Never a Dojo agent: a loop's worker (its flag, or a pane a loop session runs), one in the repo's worktrees folder
//   (where workers run), one exited or with no state.
// What a busy one (working, waiting for input) may receive is the window's and the block's call: it is listed, state and all.
import { isObject } from "../config/load.ts";
import { homePath } from "../runtime/platform.ts";
import type { Agents, Repo } from "./facts.ts";
// interactive is the window's agents as JSON (--interactive): each one's { cwd, managed, aliases? } is checked here, not trusted.
export type Interactive = Record<string, unknown>;
export interface DojoAgent { pane: number; cwd: string; shown: string; state: string; aliases?: string[] }
export function dojoOf(repos: Repo[], interactive: Interactive | null | undefined, agents: Agents | undefined, loops: Set<string>, home?: string): Record<string, DojoAgent[]> {
	const listed = repos.filter((r) => r.listed);
	const out: Record<string, DojoAgent[]> = Object.fromEntries(listed.map((r) => [r.dir, []]));
	const under = (path: string, d: unknown) => typeof d === "string" && d !== "" && (path === d || path.startsWith(d.endsWith("/") ? d : `${d}/`));
	for (const [pane, a] of Object.entries(interactive ?? {})) {
		const state = agents?.[pane];
		if (!isObject(a) || typeof a.cwd !== "string" || a.managed !== false || loops.has(String(pane)) || typeof state !== "string" || state === "exited") continue;
		const cwd = a.cwd;
		let best: Repo[] = [], depth = 0;
		for (const r of listed) {
			const d = Math.max(0, ...[r.dir, ...(r.dirs ?? [])].filter((x) => under(cwd, x)).map((x) => x.length));
			if (d > depth) [best, depth] = [[r], d];
			else if (d && d === depth) best.push(r);
		}
		const aliases = Array.isArray(a.aliases) ? a.aliases.filter((x): x is string => typeof x === "string") : [];
		for (const r of best) if (!under(cwd, r.worktrees ?? `${r.dir}/.worktrees`)) out[r.dir].push({ pane: Number(pane), cwd, shown: homePath(cwd, home), state, ...(aliases.length ? { aliases } : {}) });
	}
	for (const list of Object.values(out)) list.sort((x, y) => x.pane - y.pane);
	return out;
}
