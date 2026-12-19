// roundhouse plan <id> [--tern] [--checkout <uuid>]: runs an interactive omp that plans a tracker ticket's mirror (an open issue labelled `source`,
// docs/sources.md) into child issues. It reads the issue with `kata show` and refuses (exit 1, nothing opened) one kata doesn't
// know, one without the `source` label and a closed one. Then omp runs in the project's checkout on `/roundhouse-plan <id>`
// (omp/prompts/roundhouse-plan.md, the same command you can type in any omp session), with every tool: its agent files
// issues. It runs as roundhouse unblock's does (src/issues/unblock.ts openOmp): by default in this terminal, in the foreground
// (exit: omp's; refused with no terminal), or with --tern in a new tab of the Tern session shown, printing { block, issue } as
// JSON (the tab's block id and the mirror's id). Not a loop session: no claim, no record, no slot, no ROUNDHOUSE_* env,
// this tool's bin first on its PATH. --checkout <uuid> (the Project view passes its project's id): refused (exit 1,
// nothing read or opened) unless the checkout cwd is in holds that identity now.
import { runCommand, commandOut, commands } from "../runtime/command.ts";
import type { RunCommand } from "../runtime/command.ts";
import { messageOf } from "./failure.ts";
import { normalizeShow } from "./status.ts";
import { notProject } from "../runtime/project-state.ts";
import { isTerminal, noTerminal, ompFlags, openOmp, runForeground } from "./unblock.ts";
import type { OmpDeps } from "./unblock.ts";

const usage = "usage: roundhouse plan <id> [--tern] [--checkout <uuid>]";

export interface PlanDeps extends OmpDeps { argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdout?: (text: string) => void; stderr?: (text: string) => void; platform?: NodeJS.Platform }

// argv as after `roundhouse` (plan <id>); returns the exit code. Commands run through run, so tests run it in-process.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform, tty = isTerminal(), foreground = runForeground }: PlanDeps): Promise<number> {
	const flags = ompFlags(argv.slice(1)), ids = flags?.rest ?? [];
	if (!flags || ids.length !== 1 || ids[0].startsWith("-")) { stderr(usage); return 2; }
	const { tern, checkout } = flags;
	if (!tern && !tty) { stderr(noTerminal("plan")); return 2; }
	const [id] = ids;
	const { must } = commands(run, { cwd, env });
	try {
		if (checkout !== null) { const why = await notProject(run, cwd, env, checkout); if (why) throw new Error(`${why} Nothing was opened.`); }
		const root = await must(["git", "rev-parse", "--show-toplevel"]).catch((e: unknown) => { throw new Error(`${messageOf(e)}\nRun roundhouse plan inside the project's repository.`); });
		const r = await run(["kata", "show", id, "--json"], { cwd: root, env });
		if (r.code === 4) throw new Error(`kata doesn't know ${id}: nothing was opened.`);
		const shown = normalizeShow(JSON.parse(commandOut(["kata", "show", id, "--json"], r)));
		if (!shown.labels.some((l) => l.label === "source")) throw new Error(`${id} isn't a tracker ticket's mirror (no source label): nothing was opened. Plan other work with /roundhouse-plan in omp.`);
		if (shown.issue.status !== "open") throw new Error(`${id} is closed: nothing was opened.`);
		const opened = await openOmp({ must, root, env, platform, name: "plan", tern, foreground, omp: ["omp", `/roundhouse-plan ${id}`] });
		if ("code" in opened) return opened.code;
		stdout(JSON.stringify({ block: opened.block, issue: id }));
		return 0;
	} catch (e) {
		stderr(messageOf(e));
		return 1;
	}
}
