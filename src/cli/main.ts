// roundhouse's command dispatch (bin/roundhouse imports it): loop, setup, queue, publication, replies, verification, doctor,
// status/history/tower views, the Tern block's project list and supervision. Usage: roundhouse --help
// Commands: run (the loop), next, merge, push, verify, status, history, checks, costs, tower, issue, waiting, reply, answer, handoff, unblock, plan, sync, task, approve, config, init, upgrade, state-dir, doctor, cleanup, project,
// supervise, and --dry-run, which is a flag of the bare command (no subcommand), so `roundhouse merge --dry-run` is a usage error.
// `roundhouse run --session <name>` runs the loop (the Tern plugin's Start does) as a child, once: it runs the
// code it started with until it is stopped. Bare `roundhouse` starts nothing: loops are started from the Roundhouse block.
// Each command's work lives with its domain; this only picks the module and passes the process on.
import { join } from "node:path";
import { TOOL, toolVersion } from "../runtime/tool-root.ts";

const cmd = process.argv[2];
// next, status, history, checks, costs, tower, issue, waiting, reply, answer, handoff, unblock, plan, sync, task, approve, config, init, upgrade, state-dir, project, supervise, doctor, cleanup, evidence, push and --dry-run export main({ argv })
// (they run in-process in the tests): their code is the exit code.
const modules: Record<string, string> = { next: "../loop/next.ts", status: "../status/status.ts", history: "../status/status.ts", checks: "../status/status.ts", costs: "../status/costs.ts", tower: "../tower/tower.ts", issue: "../issues/issue.ts", waiting: "../issues/reply.ts", reply: "../issues/reply.ts", answer: "../issues/answer.ts", handoff: "../issues/handoff-command.ts", unblock: "../issues/unblock.ts", plan: "../issues/plan.ts", sync: "../issues/sources.ts", task: "../loop/tasks.ts", approve: "../publish/approve.ts", config: "../config/config.ts", init: "../projects/init.ts", upgrade: "../projects/upgrade.ts", "state-dir": "../projects/state-dir.ts", project: "../projects/project.ts", supervise: "../projects/supervise.ts", doctor: "../projects/doctor.ts", cleanup: "../projects/cleanup.ts", evidence: "../issues/evidence-prune.ts", push: "../publish/push.ts" };
const inProcess = cmd === undefined ? undefined : modules[cmd];
// --dry-run belongs to the bare command: beside a subcommand it is a usage error (after -m it is a reply's text; cleanup has its own).
if (cmd && cmd !== "cleanup" && !cmd.startsWith("-") && process.argv.slice(3).some((a, i, v) => a === "--dry-run" && v[i - 1] !== "-m")) { console.error(`roundhouse: --dry-run takes no command.\n${(await import("./args.ts")).usage}`); process.exit(2); }
if (inProcess || process.argv.includes("--dry-run")) process.exit(await (await import(inProcess ?? "../loop/dry-run.ts")).main({ argv: process.argv.slice(2) }));
else if (cmd === "verify" || cmd === "merge") {
	// startVerify and startMerge end this process themselves, with their exit code, once they are done (src/publish/verify.ts, src/publish/merge.ts).
	const run = cmd === "verify" ? (await import("../publish/verify.ts")).startVerify : (await import("../publish/merge.ts")).startMerge;
	const v = run({ argv: process.argv.slice(2) });
	for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => v.signal(s));
	process.on("exit", v.cleanup); // however the process ends, what it holds goes with it
	await v.exited;
} else {
	const { helpText, paneless, parseArgs, usage } = await import("./args.ts");
	if (cmd === "help" || cmd === "--help" || cmd === "-h") { process.stdout.write(`${helpText(toolVersion(TOOL))}\n`, () => process.exit(0)); await new Promise(() => {}); } // exit once flushed: a pipe takes a long text in pieces
	if (cmd === "--version") { const v = toolVersion(TOOL); if (v) console.log(v); else console.error(`roundhouse: no version in ${join(TOOL, "plugin.toml")}`); process.exit(v ? 0 : 1); }
	// Anything not a flag that no branch above took is a typo, not a loop flag the loop should reject with bare usage.
	if (cmd && cmd !== "run" && !cmd.startsWith("-")) { console.error(`roundhouse: unknown command ${JSON.stringify(cmd)}.\n${usage}`); process.exit(2); }
	const a = parseArgs(process.argv.slice(2)); // a usage error or --help is src/loop/loop.ts's to print
	if (!a.error && !a.help && !a.session && !a.stop && !a.pause && !a.resume && !a.slotsGiven && !a.runId && !a.boost) { console.error(paneless); process.exit(2); }
	const child = Bun.spawn([process.execPath, join(TOOL, "src/loop/loop.ts"), ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
	// The loop drains on SIGTERM/SIGHUP; pass them on. Ctrl-C reaches it directly (same process group). On Windows nothing is
	// passed on: child.kill there ends the loop without its cleanup, and Ctrl-C and closing the console (SIGINT, SIGHUP)
	// reach every process of the console, the loop too.
	if (process.platform !== "win32") for (const s of ["SIGTERM", "SIGHUP"] as const) process.on(s, () => child.kill(s));
	else process.on("SIGHUP", () => {});
	process.on("SIGINT", () => {});
	process.exit((await child.exited) ?? 1);
}
