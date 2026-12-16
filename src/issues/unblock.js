// roundhouse unblock <id>… | --all: opens an interactive omp tab that walks you through issues waiting on your reply (the
// Roundhouse block's Unblock with agent and Walk me through all N). It reads `roundhouse waiting` (src/issues/reply.js) in-process
// and takes the named issues, or with --all every issue there with a question to answer (not one waiting only on its proposed
// change, nor a tracker ticket's mirror: roundhouse plan plans those), oldest first. Then `tern new tab` (in the Tern session shown) in the project's checkout runs omp on
// `/roundhouse-unblock <id>…` (omp/prompts/roundhouse-unblock.md, the same command you can type in any omp session) with only
// read-only tools; the agent reads each question from `roundhouse waiting`, explains the decision and, once you decide, posts
// your answer with `roundhouse reply` (this tool's, first on its PATH), which unblocks the issue as a reply from the block does.
// The tab is not a loop session: no claim, no record, no slot, nothing under .git/roundhouse, no ROUNDHOUSE_* env.
// Prints { block, issues } as JSON: the tab's block id and the issue ids, in order.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL } from "../runtime/tool-root.js";
import { runCommand, commands } from "../runtime/command.js";
import { sessionPath, tabProgram } from "../loop/sessions.js";
import { main as replyMain } from "./reply.js";

const tool = TOOL;
const usage = "usage: roundhouse unblock <id>… | --all";

// argv as after `roundhouse` (unblock <id>… | unblock --all); returns the exit code. Commands run through run, so tests run it
// in-process (test/support/loop-harness.js); platform is the OS (process.platform's names), which picks how the tab gets its PATH.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform }) {
	const ids = argv.slice(1), all = ids.length === 1 && ids[0] === "--all";
	if (!ids.length || (!all && ids.some((i) => i.startsWith("-")))) { stderr(usage); return 2; }
	const { must } = commands(run, { cwd, env });
	try {
		const root = await must(["git", "rev-parse", "--show-toplevel"]).catch((e) => { throw new Error(`${e.message}\nRun roundhouse unblock inside the project's repository.`); });
		let listed = "", why = "";
		const code = await replyMain({ argv: ["waiting"], cwd: root, env, run, stdout: (t) => { listed += t; }, stderr: (t) => { why += `${t}\n`; } });
		if (code) throw new Error(`roundhouse waiting: ${why.trim() || `exited ${code}`}`);
		const waiting = JSON.parse(listed).filter((e) => e.question || !e.proposal); // a proposal alone is approved, not replied to
		const picked = all ? waiting.filter((e) => !e.source) : ids.map((id) => waiting.find((e) => e.id === id) ?? id);
		const gone = picked.filter((e) => typeof e === "string");
		if (gone.length) throw new Error(`${gone.join(", ")} ${gone.length === 1 ? "isn't" : "aren't"} waiting on your reply: no tab opened.`);
		if (!picked.length) throw new Error("Nothing is waiting on your reply: no tab opened.");
		const block = await openOmpTab({ must, root, env, platform, name: "unblock", omp: ["omp", "--tools", "read,bash,glob,grep,find", `/roundhouse-unblock ${picked.map((e) => e.id).join(" ")}`] });
		stdout(JSON.stringify({ block, issues: picked.map((e) => e.id) }));
		return 0;
	} catch (e) {
		stderr(e.message);
		return 1;
	}
}

// Opens a tab (`tern new tab`, in the Tern session shown) in root running omp (argv omp) and returns its block id; roundhouse
// plan (src/issues/plan.js) opens its tab the same way. No --keep-open: quitting omp closes the tab. PATH: this tool's bin first,
// so the agent's `roundhouse …` is this one. On Windows the launcher reads it from a file of its own (no run's .env here),
// in the temp folder.
// ponytail: one small file per tab is left there for the OS to clear; remove it once omp exits if that ever matters.
export async function openOmpTab({ must, root, env, platform, name, omp }) {
	const vars = { PATH: sessionPath(platform, tool, env.PATH) };
	const envFile = platform === "win32" ? join(mkdtempSync(join(tmpdir(), `roundhouse-${name}-`)), "env.json") : null;
	if (envFile) writeFileSync(envFile, JSON.stringify(vars));
	return JSON.parse(await must(["tern", "new", "tab", "--cwd", root, "--json", "--", ...tabProgram(platform, vars, envFile, omp, tool)])).block;
}
