// The guarded files (what sessions load and merges trust) and the proposals that change them.
import { join } from "node:path";
import { IDENTITY_FILE, PROJECT_DIR } from "../runtime/project-state.ts";
import { KATA_EXT } from "../runtime/tool-root.ts";

// What the evaluator loads (omp extensions and commands, context files, skills, MCP servers) and what its merge trusts
// (.roundhouse/, the settings above all) are not the generator's to write: a branch that changes one gets no evaluator (loop.ts
// guardEvaluator), the generator's handoff is refused for it (handoffPlan), and a session's merge refuses it (merge.ts).
// One list for all. omp reads context files CLAUDE.md, .claude/CLAUDE.md, .agents/AGENTS.md and .agent/AGENTS.md, skills
// under .claude, .agents and .codex, and MCP servers from mcp.json, .mcp.json, .claude/.mcp.json, .codex/config.toml and
// opencode.json, all from the worktree root both roles share.
export const GUARDED = [".omp", "AGENTS.md", PROJECT_DIR, "CLAUDE.md", ".claude", ".agents", ".agent", ".codex", "mcp.json", ".mcp.json", "opencode.json"];

// GUARDED as git pathspecs that ignore case: on a case-insensitive disk (default APFS, NTFS) .OMP/x.js checks out into .omp.
export const guardedSpecs = () => GUARDED.map((g) => `:(icase)${g}`);

// p as git or a patch names it; one with a .. segment is never guarded. Any case names the same file on every platform
// (see guardedSpecs). On Windows either separator does too (.omp\x.md is .omp/x.md); elsewhere a backslash is part of a
// name, so .omp\x.md is a file at the root.
export const guardedPath = (p: string, platform: NodeJS.Platform = process.platform) => {
	const parts = (platform === "win32" ? p.replaceAll("\\", "/") : p).toLowerCase().split("/");
	return !parts.includes("..") && GUARDED.some((g) => g.toLowerCase() === parts[0]);
};

// A session's proposed change to the guarded files (the handoff tool's proposal), kept outside its branch until the
// human approves or rejects it (src/publish/approve.ts): { id, branch, commit (the handoff's), by (role), at, files, patch
// (what `git diff` printed, against the branch's copies) }.
export const proposalsDir = (state: string) => join(state, "proposals");

// .roundhouse/state.json is the checkout's identity (ignored; omp worktree add clones it into every worktree), never part of a
// change or a proposal.
export const identityPath = (p: string) => p.replaceAll("\\", "/").toLowerCase() === IDENTITY_FILE;

// The guarded files a branch changes: diff is `git diff --name-only main...<branch> -- <guardedSpecs()>`, status is
// `git status --porcelain --ignored --untracked-files=all -- <guardedSpecs()>` in the worktree (what is not committed yet,
// untracked or ignored). The kata link the loop makes under .omp is expected and left out, in any case: on a
// case-insensitive disk a branch's .OMP folder holds it, and git names it .OMP/extensions/kata.js. So is the ignored identity.
export function guardedFiles(diff: string, status: string) {
	const files = new Set(diff.split("\n").filter(Boolean));
	for (const l of status.split("\n")) {
		const f = l.replace(/^\s*\S+\s+/, ""); // the status code (the output may be trimmed of its leading space) and its gap
		const lower = f.toLowerCase();
		if (f && lower !== KATA_EXT && !identityPath(f)) files.add(f);
	}
	return [...files].sort();
}

// The guarded names (GUARDED) a dependent's new text has that its old text doesn't: such an answer is never applied or
// passed on, since an issue's text must not carry an instruction to change what the evaluator loads or trusts.
export const guardedNamed = (old: string, now: string) => GUARDED.filter((g) => now.includes(g) && !old.includes(g));
