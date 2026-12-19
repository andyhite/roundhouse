// roundhouse's command dispatch (bin/roundhouse imports it), the @roundhouse/cli workspace: loop, setup, queue, publication, replies, verification, doctor,
// status/history/tower views, the Tern block's project list and supervision. Usage: roundhouse --help
// Commands: run (the loop), start, stop, restart, pause, resume, next, merge, push, verify, status, history, checks, costs, tower, issue, waiting, reply, answer, handoff, unblock, plan, sync, task, approve, config, init, upgrade, state-dir, worker, agent, daemon, doctor, cleanup, projects, install, release, dashboard, project,
// supervise, and --dry-run, which is a flag of the bare command (no subcommand), so `roundhouse merge --dry-run` is a usage error.
// `roundhouse run --session <name>` runs the loop (the Tern plugin's Start does) as a child, once, as does the daemon's
// worker entry (run --checkout <uuid> --launch <uuid>): it runs the code it started with until it is stopped. Any other
// `roundhouse run` (no --session, --launch or Run) asks the daemon to start the loop and follows it (src/projects/control.ts).
// dashboard and project [PROJECT] are the terminal views (apps/tui, the only code that loads OpenTUI); singular `project` is the Project
// view, and the Tern block's setup helpers are `projects candidates|prepare|check-move|setup`.
// Each command's work lives with its domain under src/; this only picks the module and passes the process on. Core never
// imports this workspace (test/typecheck.js refuses it).
import { join } from "node:path";
import { TOOL, VERSION_FILE, toolVersion } from "../../src/runtime/tool-root.ts";

const cmd = process.argv[2];
// next, status, history, checks, costs, tower, issue, waiting, reply, answer, handoff, unblock, plan, sync, task, approve, config, init, upgrade, state-dir, worker, agent, daemon, projects, start, stop, restart, pause, resume, supervise, doctor, cleanup, evidence, push, install, release and --dry-run export main({ argv })
// (they run in-process in the tests): their code is the exit code.
const modules: Record<string, string> = { next: "../../src/loop/next.ts", status: "../../src/status/status.ts", history: "../../src/status/status.ts", checks: "../../src/status/status.ts", costs: "../../src/status/costs.ts", tower: "../../src/tower/tower.ts", issue: "../../src/issues/issue.ts", waiting: "../../src/issues/reply.ts", reply: "../../src/issues/reply.ts", answer: "../../src/issues/answer.ts", handoff: "../../src/issues/handoff-command.ts", unblock: "../../src/issues/unblock.ts", plan: "../../src/issues/plan.ts", sync: "../../src/issues/sources.ts", task: "../../src/loop/tasks.ts", approve: "../../src/publish/approve.ts", config: "../../src/config/config.ts", init: "../../src/projects/init.ts", upgrade: "../../src/projects/upgrade.ts", "state-dir": "../../src/projects/state-dir.ts", install: "../../src/release/install.ts", release: "../../src/release/build.ts", worker: "../../src/integrations/headless/worker-command.ts", agent: "../../src/integrations/agent-command.ts", daemon: "../../src/daemon/daemon.ts", projects: "../../src/projects/projects.ts", start: "../../src/projects/control.ts", stop: "../../src/projects/control.ts", restart: "../../src/projects/control.ts", pause: "../../src/projects/control.ts", resume: "../../src/projects/control.ts", supervise: "../../src/projects/supervise.ts", doctor: "../../src/projects/doctor.ts", cleanup: "../../src/projects/cleanup.ts", evidence: "../../src/issues/evidence-prune.ts", push: "../../src/publish/push.ts" };
const inProcess = cmd === undefined ? undefined : modules[cmd];
// The terminal views run on import, by path: no workspace imports another, and no other command loads them.
if (cmd === "dashboard" || cmd === "project") await import(join(TOOL, "apps/tui/main.ts"));
// --dry-run belongs to the bare command: beside a subcommand it is a usage error (after -m it is a reply's text; cleanup has its own).
if (cmd && cmd !== "cleanup" && !cmd.startsWith("-") && process.argv.slice(3).some((a, i, v) => a === "--dry-run" && v[i - 1] !== "-m")) { console.error(`roundhouse: --dry-run takes no command.\n${(await import("../../src/cli/args.ts")).usage}`); process.exit(2); }
if (inProcess || process.argv.includes("--dry-run")) process.exit(await (await import(inProcess ?? "../../src/loop/dry-run.ts")).main({ argv: process.argv.slice(2) }));
else if (cmd === "verify" || cmd === "merge") {
	// startVerify and startMerge end this process themselves, with their exit code, once they are done (src/publish/verify.ts, src/publish/merge.ts).
	const run = cmd === "verify" ? (await import("../../src/publish/verify.ts")).startVerify : (await import("../../src/publish/merge.ts")).startMerge;
	const v = run({ argv: process.argv.slice(2) });
	for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => v.signal(s));
	process.on("exit", v.cleanup); // however the process ends, what it holds goes with it
	await v.exited;
} else {
	const { helpText, paneless, parseArgs, usage } = await import("../../src/cli/args.ts");
	if (cmd === "help" || cmd === "--help" || cmd === "-h") { process.stdout.write(`${helpText(toolVersion(TOOL))}\n`, () => process.exit(0)); await new Promise(() => {}); } // exit once flushed: a pipe takes a long text in pieces
	if (cmd === "--version") { const v = toolVersion(TOOL); if (v) console.log(v); else console.error(`roundhouse: no version in ${join(TOOL, VERSION_FILE)}`); process.exit(v ? 0 : 1); }
	// Anything not a flag that no branch above took is a typo, not a loop flag the loop should reject with bare usage.
	if (cmd && cmd !== "run" && !cmd.startsWith("-")) { console.error(`roundhouse: unknown command ${JSON.stringify(cmd)}.\n${usage}`); process.exit(2); }
	const a = parseArgs(process.argv.slice(2)); // a usage error or --help is src/loop/loop.ts's to print
	if (!a.error && !a.help && !a.session && a.host !== "headless" && !a.foreground && !a.stop && !a.pause && !a.resume && !a.slotsGiven && !a.runId && !a.boost) { console.error(paneless); process.exit(2); }
	if (!a.error && !a.help && a.foreground) process.exit(await (await import("../../src/projects/control.ts")).main({ argv: process.argv.slice(2) }));
	const child = Bun.spawn([process.execPath, join(TOOL, "src/loop/loop.ts"), ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
	// The loop drains on SIGTERM/SIGHUP; pass them on. Ctrl-C reaches it directly (same process group). On Windows nothing is
	// passed on: child.kill there ends the loop without its cleanup, and Ctrl-C and closing the console (SIGINT, SIGHUP)
	// reach every process of the console, the loop too.
	if (process.platform !== "win32") for (const s of ["SIGTERM", "SIGHUP"] as const) process.on(s, () => child.kill(s));
	else process.on("SIGHUP", () => {});
	process.on("SIGINT", () => {});
	process.exit((await child.exited) ?? 1);
}
