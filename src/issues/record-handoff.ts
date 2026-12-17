// Records a managed session's handoff (work.handoff, attention, status, an optional proposal), checked against git and kata:
// the one implementation behind the omp `handoff` tool (omp/internal/handoff.ts) and `roundhouse handoff` (src/issues/handoff-command.ts).
// A refusal throws before anything is written.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { kataProject } from "../projects/setup.ts";
import { identityPath, guardedFiles, guardedSpecs, proposalsDir } from "../publish/guarded.ts";
import { runCommand } from "../runtime/command.ts";
import { atomicWrite } from "../runtime/files.ts";
import { IDENTITY_FILE, requireState } from "../runtime/project-state.ts";
import { isObject, errorMessage } from "../config/load.ts";
import { handoffPlan, snapshot, validBranch } from "./handoff.ts";
import type { HandoffInput } from "./handoff.ts";
import { normalizeShow } from "./status.ts";

// The caller supplies command execution in the session worktree.
export type Exec = (command: string, args: string[], options: { cwd: string; timeout: number }) => Promise<{ code: number; stdout: string; stderr: string }>;

export async function recordHandoff({ exec, cwd, env, id, role, input, runId }: { exec: Exec; cwd: string; env: NodeJS.ProcessEnv; id: string; role: string | undefined; input: HandoffInput; runId?: string }): Promise<{ text: string; writes: string[][] }> {
	const git = async (...args: string[]) => {
		const r = await exec("git", args, { cwd, timeout: 10_000 });
		return r.code === 0 ? r.stdout.trim() : null;
	};
	const r0 = await exec("kata", ["show", id, "--json"], { cwd, timeout: 10_000 });
	if (r0.code !== 0) throw new Error(r0.stderr);
	const shown = normalizeShow(JSON.parse(r0.stdout));
	if (runId && (shown.issue.owner !== role || shown.issue.metadata?.["work.run"] !== runId)) {
		throw new Error(`The run no longer holds ${id} as ${role}. Nothing was written.`);
	}
	const branch = snapshot(shown).branch;
	const head = validBranch(branch) ? await git("rev-parse", "--verify", "--quiet", `${branch}^{commit}`) : null;
	// A generator's branch with a guarded file gets no evaluator (guardEvaluator): refuse here, while it can still be fixed.
	const guarded = role === "generator" && head
		? guardedFiles(await git("diff", "--name-only", `main...${branch}`, "--", ...guardedSpecs()) ?? "", await git("status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...guardedSpecs()) ?? "")
		: [];
	// A generator's commits main lacks, each message held to the commit shape (commitProblems in src/issues/handoff.ts): subject,
	// whole message, and the Refs trailers as git itself parses them (the last paragraph only).
	const log = role === "generator" && head ? await git("log", "--format=%h%x1d%s%x1d%B%x1d%(trailers:key=Refs,valueonly,separator=%x1f)%x1e", `main..${head}`) : null;
	const commits = (log ?? "").split("\x1e").map((r) => r.replace(/^\n/, "")).filter(Boolean).map((r) => {
		const [sha, subject, body, refs] = r.split("\x1d");
		return { sha, subject, body, refs: refs ? refs.split("\x1f") : [] };
	});
	const top = await git("rev-parse", "--show-toplevel");
	// The proposal must parse, apply to this branch's copies (main's, as the guard keeps them) and touch only guarded files.
	let patch: string | null = null, proposal: { files: string[]; error: string | null } | null = null;
	if (input.proposal) {
		const file = resolve(cwd, input.proposal);
		try { patch = readFileSync(file, "utf8"); } catch (e) { proposal = { files: [], error: `can't read it (${typeof e === "object" && e !== null && "code" in e ? e.code : e instanceof Error ? e.message : String(e)})` }; }
		if (patch !== null) {
			const r = await exec("git", ["apply", "--check", "--numstat", file], { cwd, timeout: 10_000 });
			const files = r.stdout.split("\n").filter(Boolean).map((l) => l.split("\t").slice(2).join("\t"));
			proposal = r.code !== 0
				? { files: [], error: `git apply can't apply it to this branch's copies: ${r.stderr.trim()}` }
				: files.some(identityPath)
					? { files: [], error: `it changes ${IDENTITY_FILE}, the checkout's identity, which is never part of a change` }
					: { files, error: null };
		}
	}
	const plan = handoffPlan(role ?? "", id, input, {
		shown,
		commit: await git("rev-parse", "--verify", "--quiet", `${input.commit}^{commit}`),
		head,
		exists: (p) => existsSync(join(cwd, p)),
		guarded,
		commits,
		project: top ? kataProject(top) : null,
		proposal,
	});
	if ("error" in plan) throw new Error(plan.error);
	// Saved before the kata writes, so no handoff is recorded without its proposal; a retry saves it again.
	if (patch !== null && proposal) {
		let state: string;
		try { state = (await requireState(runCommand, cwd, { env })).dir; } catch (e) { throw new Error(`can't save the proposal: ${errorMessage(e)}. Nothing was written.`); }
		mkdirSync(proposalsDir(state), { recursive: true, mode: 0o700 });
		atomicWrite(join(proposalsDir(state), `${id}.json`), `${JSON.stringify({ id, branch, commit: head, by: role, at: new Date().toISOString(), files: proposal.files, patch })}\n`);
	}
	for (const [i, args] of plan.writes.entries()) {
		const r = await exec("kata", args, { cwd, timeout: 10_000 });
		if (r.code !== 0) throw new Error(`kata ${args.slice(0, 2).join(" ")} failed after ${i} of ${plan.writes.length} writes: ${r.stderr.trim()}. Fix that and call handoff again.`);
	}
	return { text: `Recorded the handoff on ${id}: ${plan.writes.map((w) => w.slice(0, 2).concat(w[3]).join(" ")).join(", ")}.${patch !== null && proposal ? ` Saved the proposal (${proposal.files.join(", ")}) for the human: roundhouse approve ${id}.` : ""}`, writes: plan.writes };
}

const FIELDS = ["commit", "acceptance", "evidence", "blocker", "message", "attention", "verdict", "cause", "proposal", "question"];
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

// The CLI's input, held to the tool's schema (the omp tool gets that from zod): an unknown key, a wrong type or an unknown
// enum value is an error, never ignored. question's own shape is questionProblems', as for the tool.
export function parseHandoffInput(v: unknown): HandoffInput | string {
	if (!isObject(v)) return "the handoff must be a JSON object";
	const extra = Object.keys(v).filter((k) => !FIELDS.includes(k));
	if (extra.length) return `unknown field${extra.length > 1 ? "s" : ""}: ${extra.join(", ")}`;
	if (typeof v.commit !== "string") return "commit must be a string";
	if (!strings(v.acceptance)) return "acceptance must be an array of strings";
	if (!strings(v.evidence)) return "evidence must be an array of strings";
	if (typeof v.message !== "string") return "message must be a string";
	if (v.blocker !== null && typeof v.blocker !== "string") return "blocker must be a string or null";
	const enums: [string, string[]][] = [["attention", ["ok", "stuck", "needs-human"]], ["verdict", ["pass", "fail"]], ["cause", ["review", "verification", "conflict"]]];
	for (const [k, ok] of enums) if (v[k] !== undefined && !(typeof v[k] === "string" && ok.includes(v[k]))) return `${k} must be one of ${ok.join(", ")}`;
	if (v.proposal !== undefined && typeof v.proposal !== "string") return "proposal must be a string";
	if (v.question !== undefined && !isObject(v.question)) return "question must be an object";
	return { commit: v.commit, acceptance: v.acceptance, evidence: v.evidence, message: v.message, blocker: v.blocker,
		...(typeof v.attention === "string" && { attention: v.attention }), ...(typeof v.verdict === "string" && { verdict: v.verdict }),
		...(typeof v.cause === "string" && { cause: v.cause }), ...(v.proposal !== undefined && { proposal: v.proposal }), question: v.question };
}
