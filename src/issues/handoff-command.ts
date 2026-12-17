// roundhouse handoff <run id> --json: records a running session's handoff from the JSON on stdin (the omp `handoff` tool's
// parameters, held to them strictly: an unknown field is an error). The same recordHandoff as the tool (src/issues/record-handoff.ts).
// The run record decides the issue and role, never the caller. It refuses unless the run is running, the command is run from
// inside that run's worktree, and the environment (ROUNDHOUSE_SESSION, KATA_AUTHOR), when set, is that run's. Never from a
// managed omp session (ROUNDHOUSE_MANAGED=1, which subagents inherit): its handoff tool refuses subagents, so a shell would bypass that.
// Exit 0: recorded; 1: refused or failed (why on stderr, nothing written unless it says kata failed part way); 2: usage.
import { join, relative, sep, isAbsolute } from "node:path";
import { realpathSync } from "node:fs";
import { runCommand } from "../runtime/command.ts";
import type { RunCommand } from "../runtime/command.ts";
import { requireState } from "../runtime/project-state.ts";
import { loadRecords } from "../loop/records.ts";
import { parseHandoffInput, recordHandoff } from "./record-handoff.ts";

const usage = "usage: roundhouse handoff <run id> --json   (the handoff as a JSON object on stdin)";

export interface HandoffCommandDeps {
	argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdin?: { isTTY?: boolean; text: () => Promise<string> };
	stdout?: (text: string) => void; stderr?: (text: string) => void;
}

// argv as after `roundhouse`; returns the exit code. Everything it touches comes in through deps, so tests run it in-process.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdin = { isTTY: process.stdin.isTTY, text: () => Bun.stdin.text() }, stdout = console.log, stderr = console.error }: HandoffCommandDeps): Promise<number> {
	const [command, ...rest] = argv;
	let runId: string | null = null, json = false;
	for (const a of rest) {
		if (a === "--json" && !json) json = true;
		else if (!a.startsWith("-") && runId === null) runId = a;
		else { stderr(usage); return 2; }
	}
	if (command !== "handoff" || !runId || !json || stdin.isTTY) { stderr(usage); return 2; }
	if (env.ROUNDHOUSE_MANAGED === "1") { stderr("roundhouse: a managed session records its handoff with its handoff tool, not from a shell. Nothing was written."); return 1; }
	let raw: unknown;
	try { raw = JSON.parse(await stdin.text()); } catch (e) { stderr(`${usage}\nstdin is not JSON: ${e instanceof Error ? e.message : String(e)}`); return 2; }
	const input = parseHandoffInput(raw);
	if (typeof input === "string") { stderr(`${usage}\n${input}`); return 2; }
	let dir: string;
	try { dir = (await requireState(run, cwd, { env })).dir; } catch (e) { stderr(e instanceof Error ? e.message : String(e)); return 1; }
	const rec = loadRecords(join(dir, "runs")).records.find((r) => r.runId === runId);
	if (!rec || rec.state !== "running" || !rec.wt || rec.token !== runId || !["generator", "evaluator"].includes(rec.role)) { stderr("That session isn't running; nothing was written."); return 1; }
	if (env.ROUNDHOUSE_SESSION && env.ROUNDHOUSE_SESSION !== `${rec.id}-${runId}`) { stderr(`This shell belongs to another run (${env.ROUNDHOUSE_SESSION}), not ${runId}. Nothing was written.`); return 1; }
	if (env.KATA_AUTHOR && env.KATA_AUTHOR !== rec.role) { stderr(`This shell's role (${env.KATA_AUTHOR}) is not run ${runId}'s (${rec.role}). Nothing was written.`); return 1; }
	try {
		const wt = realpathSync(rec.wt);
		const inside = relative(wt, realpathSync(cwd));
		if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`Run it from inside the run's worktree (${wt}). Nothing was written.`);
		const sessionEnv = { ...env, KATA_AUTHOR: rec.role };
		const result = await recordHandoff({ cwd: wt, env: sessionEnv, id: rec.id, role: rec.role, runId, input,
			exec: async (command, args, options) => {
				const r = await run([command, ...args], { ...options, env: sessionEnv });
				return { code: r.code, stdout: r.out, stderr: r.err };
			},
		});
		stdout(JSON.stringify(result));
		return 0;
	} catch (e) { stderr(e instanceof Error ? e.message : String(e)); return 1; }
}
