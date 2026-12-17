// roundhouse's command dispatch (bin/roundhouse imports it): loop, setup, queue, publication, replies, verification, doctor,
// status/history/tower views, the Tern block's project list and supervision. Usage: roundhouse --help
// Commands: run (the loop), next, merge, push, verify, status, history, checks, costs, tower, issue, waiting, reply, answer, unblock, plan, sync, task, approve, config, init, doctor, cleanup, project,
// supervise, and --dry-run, which is a flag of the bare command (no subcommand), so `roundhouse merge --dry-run` is a usage error.
// `roundhouse run --session <name>` runs the loop (the Tern plugin's Start does) as a child, once: it runs the
// code it started with until it is stopped. Bare `roundhouse` starts nothing: loops are started from the Roundhouse block.
// Each command's work lives with its domain; this only picks the module and passes the process on.
import { join } from "node:path";
import { TOOL, toolVersion } from "../runtime/tool-root.js";

const cmd = process.argv[2];
// next, status, history, checks, costs, tower, issue, waiting, reply, answer, unblock, plan, sync, task, approve, config, init, project, supervise, doctor, cleanup, evidence, push and --dry-run export main({ argv })
// (they run in-process in the tests): their code is the exit code.
const inProcess = { next: "../loop/next.js", status: "../status/status.js", history: "../status/status.js", checks: "../status/status.js", costs: "../status/costs.js", tower: "../tower/tower.js", issue: "../issues/issue.js", waiting: "../issues/reply.js", reply: "../issues/reply.js", answer: "../issues/answer.js", unblock: "../issues/unblock.js", plan: "../issues/plan.js", sync: "../issues/sources.js", task: "../loop/tasks.js", approve: "../publish/approve.js", config: "../config/config.js", init: "../projects/init.js", project: "../projects/project.js", supervise: "../projects/supervise.js", doctor: "../projects/doctor.js", cleanup: "../projects/cleanup.js", evidence: "../issues/evidence-prune.js", push: "../publish/push.js" }[cmd];
// --dry-run belongs to the bare command: beside a subcommand it is a usage error (after -m it is a reply's text; cleanup has its own).
if (cmd && cmd !== "cleanup" && !cmd.startsWith("-") && process.argv.slice(3).some((a, i, v) => a === "--dry-run" && v[i - 1] !== "-m")) { console.error(`roundhouse: --dry-run takes no command.\n${(await import("./args.js")).usage}`); process.exit(2); }
if (inProcess || process.argv.includes("--dry-run")) process.exit(await (await import(inProcess ?? "../loop/dry-run.js")).main({ argv: process.argv.slice(2) }));
else if (cmd === "verify" || cmd === "merge") {
	// startVerify and startMerge end this process themselves, with their exit code, once they are done (src/publish/verify.js, src/publish/merge.js).
	const run = cmd === "verify" ? (await import("../publish/verify.js")).startVerify : (await import("../publish/merge.js")).startMerge;
	const v = run({ argv: process.argv.slice(2) });
	for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => v.signal(s));
	process.on("exit", v.cleanup); // however the process ends, what it holds goes with it
	await v.exited;
} else {
	const { helpText, paneless, parseArgs, usage } = await import("./args.js");
	if (cmd === "help" || cmd === "--help" || cmd === "-h") { process.stdout.write(`${helpText(toolVersion(TOOL))}\n`, () => process.exit(0)); await new Promise(() => {}); } // exit once flushed: a pipe takes a long text in pieces
	if (cmd === "--version") { const v = toolVersion(TOOL); if (v) console.log(v); else console.error(`roundhouse: no version in ${join(TOOL, "plugin.toml")}`); process.exit(v ? 0 : 1); }
	// Anything not a flag that no branch above took is a typo, not a loop flag the loop should reject with bare usage.
	if (cmd && cmd !== "run" && !cmd.startsWith("-")) { console.error(`roundhouse: unknown command ${JSON.stringify(cmd)}.\n${usage}`); process.exit(2); }
	const a = parseArgs(process.argv.slice(2)); // a usage error or --help is src/loop/loop.js's to print
	if (!a.error && !a.help && !a.session && !a.stop && !a.pause && !a.resume && !a.slotsGiven && !a.runId && !a.boost) { console.error(paneless); process.exit(2); }
	const child = Bun.spawn([process.execPath, join(TOOL, "src/loop/loop.js"), ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
	// The loop drains on SIGTERM/SIGHUP; pass them on. Ctrl-C reaches it directly (same process group). On Windows nothing is
	// passed on: child.kill there ends the loop without its cleanup, and Ctrl-C and closing the console (SIGINT, SIGHUP)
	// reach every process of the console, the loop too.
	if (process.platform !== "win32") for (const s of ["SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s));
	else process.on("SIGHUP", () => {});
	process.on("SIGINT", () => {});
	process.exit((await child.exited) ?? 1);
}
