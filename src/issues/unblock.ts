// roundhouse unblock <id>… | --all: opens an interactive omp tab that walks you through issues waiting on your reply (the
// Roundhouse block's Unblock with agent and Walk me through all N). It reads `roundhouse waiting` (src/issues/reply.ts) in-process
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
import { TOOL } from "../runtime/tool-root.ts";
import { runCommand, commands } from "../runtime/command.ts";
import type { CommandOptions, RunCommand } from "../runtime/command.ts";
import { sessionPath, tabProgram } from "../loop/sessions.ts";
import { isObject } from "../config/load.ts";
import { messageOf } from "./failure.ts";
import { main as replyMain } from "./reply.ts";

const tool = TOOL;
const usage = "usage: roundhouse unblock <id>… | --all";

// argv as after `roundhouse` (unblock <id>… | unblock --all); returns the exit code. Commands run through run, so tests run it
// in-process (test/support/loop-harness.js); platform is the OS (process.platform's names), which picks how the tab gets its PATH.
export interface UnblockDeps { argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdout?: (text: string) => void; stderr?: (text: string) => void; platform?: NodeJS.Platform }
// what roundhouse waiting lists (src/issues/reply.ts) that unblock reads
interface Waiting { id: string; question?: unknown; proposal?: unknown; source?: unknown }
const isWaiting = (e: unknown): e is Waiting => isObject(e) && typeof e.id === "string";

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform }: UnblockDeps): Promise<number> {
	const ids = argv.slice(1), all = ids.length === 1 && ids[0] === "--all";
	if (!ids.length || (!all && ids.some((i) => i.startsWith("-")))) { stderr(usage); return 2; }
	const { must } = commands(run, { cwd, env });
	try {
		const root = await must(["git", "rev-parse", "--show-toplevel"]).catch((e: unknown) => { throw new Error(`${messageOf(e)}\nRun roundhouse unblock inside the project's repository.`); });
		let listed = "", why = "";
		const code = await replyMain({ argv: ["waiting"], cwd: root, env, run, stdout: (t) => { listed += t; }, stderr: (t) => { why += `${t}\n`; } });
		if (code) throw new Error(`roundhouse waiting: ${why.trim() || `exited ${code}`}`);
		const parsed: unknown = JSON.parse(listed);
		const waiting = (Array.isArray(parsed) ? parsed : []).filter(isWaiting).filter((e) => e.question || !e.proposal); // a proposal alone is approved, not replied to
		const picked = all ? waiting.filter((e) => !e.source) : ids.map((id) => waiting.find((e) => e.id === id) ?? id);
		const gone = picked.filter((e): e is string => typeof e === "string");
		if (gone.length) throw new Error(`${gone.join(", ")} ${gone.length === 1 ? "isn't" : "aren't"} waiting on your reply: no tab opened.`);
		if (!picked.length) throw new Error("Nothing is waiting on your reply: no tab opened.");
		const entries = picked.filter(isWaiting); // none was a name: gone is empty
		const block = await openOmpTab({ must, root, env, platform, name: "unblock", omp: ["omp", "--tools", "read,bash,glob,grep,find", `/roundhouse-unblock ${entries.map((e) => e.id).join(" ")}`] });
		stdout(JSON.stringify({ block, issues: entries.map((e) => e.id) }));
		return 0;
	} catch (e) {
		stderr(messageOf(e));
		return 1;
	}
}

// Opens a tab (`tern new tab`, in the Tern session shown) in root running omp (argv omp) and returns its block id; roundhouse
// plan (src/issues/plan.ts) opens its tab the same way. No --keep-open: quitting omp closes the tab. PATH: this tool's bin first,
// so the agent's `roundhouse …` is this one. On Windows the launcher reads it from a file of its own (no run's .env here),
// in the temp folder.
// ponytail: one small file per tab is left there for the OS to clear; remove it once omp exits if that ever matters.
export async function openOmpTab({ must, root, env, platform, name, omp }: { must: (cmd: string[], opts?: CommandOptions) => Promise<string>; root: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; name: string; omp: string[] }): Promise<unknown> {
	const vars = { PATH: sessionPath(platform, tool, env.PATH) };
	const envFile = platform === "win32" ? join(mkdtempSync(join(tmpdir(), `roundhouse-${name}-`)), "env.json") : null;
	if (envFile) writeFileSync(envFile, JSON.stringify(vars));
	const opened: unknown = JSON.parse(await must(["tern", "new", "tab", "--cwd", root, "--json", "--", ...tabProgram(platform, vars, envFile, omp, tool)]));
	return isObject(opened) ? opened.block : undefined;
}
