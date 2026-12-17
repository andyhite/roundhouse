// roundhouse state-dir: prints the project's state dir (src/runtime/project-state.ts), for prompts and scripts to reach its
// files (exit 0), or why there is none and the next step on stderr (exit 1). Read-only: it makes, moves and repairs nothing.
// main(deps) (argv as after `roundhouse`) returns the exit code, printing through stdout/stderr, so tests run it in-process.
import { checkoutOf, projectState } from "../runtime/project-state.ts";
import { runCommand } from "../runtime/command.ts";
import type { CliDeps } from "./setup.ts";

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error }: CliDeps): Promise<number> {
	if (argv[1] === "--help" || argv[1] === "-h") { stdout("usage: roundhouse state-dir"); return 0; }
	if (argv.length > 1) { stderr("usage: roundhouse state-dir"); return 2; }
	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) { stderr("roundhouse state-dir runs inside a git repository."); return 1; }
	const s = await projectState(checkout, { env, run });
	if (!s.ok) { stderr(`${s.why}. ${s.next}`); return 1; }
	stdout(s.dir);
	return 0;
}
