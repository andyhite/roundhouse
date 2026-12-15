// roundhouse plan <id>: opens an interactive omp tab that plans a tracker ticket's mirror (an open issue labelled `source`,
// docs/sources.md) into child issues. It reads the issue with `kata show` and refuses (exit 1, no tab) one kata doesn't know,
// one without the `source` label and a closed one. Then `tern new tab` (in the Tern session shown) in the project's checkout
// runs omp on `/roundhouse-plan <id>` (omp/prompts/roundhouse-plan.md, the same command you can type in any omp session), with
// every tool: its agent files issues. The tab opens as roundhouse unblock's does (src/issues/unblock.js openOmpTab): not a loop
// session, no claim, no record, no slot, no ROUNDHOUSE_* env, this tool's bin first on its PATH.
// Prints { block, issue } as JSON: the tab's block id and the mirror's id.
import { runCommand } from "../runtime/command.js";
import { commandOut, commands, normalizeShow } from "../loop/core.js";
import { openOmpTab } from "./unblock.js";

const usage = "usage: roundhouse plan <id>";

// argv as after `roundhouse` (plan <id>); returns the exit code. Commands run through run, so tests run it in-process.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform }) {
	const ids = argv.slice(1);
	if (ids.length !== 1 || ids[0].startsWith("-")) { stderr(usage); return 2; }
	const [id] = ids;
	const { must } = commands(run, { cwd, env });
	try {
		const root = await must(["git", "rev-parse", "--show-toplevel"]).catch((e) => { throw new Error(`${e.message}\nRun roundhouse plan inside the project's repository.`); });
		const r = await run(["kata", "show", id, "--json"], { cwd: root, env });
		if (r.code === 4) throw new Error(`kata doesn't know ${id}: no tab opened.`);
		const shown = normalizeShow(JSON.parse(commandOut(["kata", "show", id, "--json"], r)));
		if (!shown.labels.some((l) => l.label === "source")) throw new Error(`${id} isn't a tracker ticket's mirror (no source label): no tab opened. Plan other work with /roundhouse-plan in omp.`);
		if (shown.issue.status !== "open") throw new Error(`${id} is closed: no tab opened.`);
		const block = await openOmpTab({ must, root, env, platform, name: "plan", omp: ["omp", `/roundhouse-plan ${id}`] });
		stdout(JSON.stringify({ block, issue: id }));
		return 0;
	} catch (e) {
		stderr(e.message);
		return 1;
	}
}
