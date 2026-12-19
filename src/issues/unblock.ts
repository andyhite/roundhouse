// roundhouse unblock <id>… | --all [--tern] [--checkout <uuid>]: runs an interactive omp whose agent walks you through issues waiting on your reply
// (the Roundhouse block's Unblock with agent and Walk me through all N). It reads `roundhouse waiting` (src/issues/reply.ts)
// in-process and takes the named issues, or with --all every issue there with a question to answer (not one waiting only on
// its proposed change, nor a tracker ticket's mirror: roundhouse plan plans those), oldest first. omp runs in the project's
// checkout on `/roundhouse-unblock <id>…` (omp/prompts/roundhouse-unblock.md, the same command you can type in any omp
// session) with only read-only tools; the agent reads each question from `roundhouse waiting`, explains the decision and,
// once you decide, posts your answer with `roundhouse reply` (this tool's, first on its PATH), which unblocks the issue as a
// reply from the block does. Where omp runs (openOmp): by default in this terminal, in the foreground (no Tern needed; exit:
// omp's), refused with no terminal; with --tern in a new tab of the Tern session shown, printing { block, issues } as JSON
// (the tab's block id and the issue ids, in order), which the block does. Either way it is not a loop session: no claim,
// no record, no slot, nothing in the state dir, no ROUNDHOUSE_* env. --checkout <uuid> (the Project view passes its
// project's id): refused (exit 1, nothing read or opened) unless the checkout cwd is in holds that identity now.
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
import { isUuid, notProject } from "../runtime/project-state.ts";

const tool = TOOL;
const usage = "usage: roundhouse unblock <id>… | --all [--tern] [--checkout <uuid>]";

// argv after the command: --tern and --checkout <uuid> taken out, the rest left in order; null when --checkout has no uuid.
export function ompFlags(argv: string[]): { tern: boolean; checkout: string | null; rest: string[] } | null {
	let tern = false, checkout: string | null = null;
	const rest: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--tern") tern = true;
		else if (argv[i] === "--checkout" && checkout === null) { const v = argv[++i]; if (!isUuid(v)) return null; checkout = v; }
		else rest.push(argv[i]);
	}
	return { tern, checkout, rest };
}

// Runs cmd in cwd with env on this terminal (its stdin, stdout and stderr) and resolves to its exit code.
export type Foreground = (cmd: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<number>;
// Ctrl-C reaches omp (the same process group) and ends its turn, not this process, which waits for omp to exit.
export const runForeground: Foreground = async (cmd, { cwd, env }) => {
	const ignore = () => {};
	process.on("SIGINT", ignore);
	try { return (await Bun.spawn(cmd, { cwd, env, stdio: ["inherit", "inherit", "inherit"] }).exited) ?? 1; } finally { process.off("SIGINT", ignore); }
};
export const isTerminal = (): boolean => Boolean(process.stdin.isTTY && process.stdout.isTTY);

// argv as after `roundhouse` (unblock <id>… | unblock --all); returns the exit code. Commands run through run, so tests run it
// in-process (test/support/loop-harness.js); platform is the OS (process.platform's names), which picks how the tab gets its PATH;
// tty: whether this process has a terminal to run omp on; foreground runs it there.
export interface OmpDeps { tty?: boolean; foreground?: Foreground }
export interface UnblockDeps extends OmpDeps { argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdout?: (text: string) => void; stderr?: (text: string) => void; platform?: NodeJS.Platform }
// what roundhouse waiting lists (src/issues/reply.ts) that unblock reads
interface Waiting { id: string; question?: unknown; proposal?: unknown; source?: unknown }
const isWaiting = (e: unknown): e is Waiting => isObject(e) && typeof e.id === "string";

// Without --tern omp needs this terminal: a script or a pipe gets this refusal (exit 2) before anything is read.
export const noTerminal = (name: string) => `roundhouse ${name} runs omp in this terminal, and there is none (stdin and stdout must be a terminal): run it in one, or pass --tern to open it in a Tern tab. Nothing was opened.`;

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform, tty = isTerminal(), foreground = runForeground }: UnblockDeps): Promise<number> {
	const flags = ompFlags(argv.slice(1)), ids = flags?.rest ?? [], all = ids.length === 1 && ids[0] === "--all";
	if (!flags || !ids.length || (!all && ids.some((i) => i.startsWith("-")))) { stderr(usage); return 2; }
	const { tern, checkout } = flags;
	if (!tern && !tty) { stderr(noTerminal("unblock")); return 2; }
	const { must } = commands(run, { cwd, env });
	try {
		if (checkout !== null) { const why = await notProject(run, cwd, env, checkout); if (why) throw new Error(`${why} Nothing was opened.`); }
		const root = await must(["git", "rev-parse", "--show-toplevel"]).catch((e: unknown) => { throw new Error(`${messageOf(e)}\nRun roundhouse unblock inside the project's repository.`); });
		let listed = "", why = "";
		const code = await replyMain({ argv: ["waiting"], cwd: root, env, run, stdout: (t) => { listed += t; }, stderr: (t) => { why += `${t}\n`; } });
		if (code) throw new Error(`roundhouse waiting: ${why.trim() || `exited ${code}`}`);
		const parsed: unknown = JSON.parse(listed);
		const waiting = (Array.isArray(parsed) ? parsed : []).filter(isWaiting).filter((e) => e.question || !e.proposal); // a proposal alone is approved, not replied to
		const picked = all ? waiting.filter((e) => !e.source) : ids.map((id) => waiting.find((e) => e.id === id) ?? id);
		const gone = picked.filter((e): e is string => typeof e === "string");
		if (gone.length) throw new Error(`${gone.join(", ")} ${gone.length === 1 ? "isn't" : "aren't"} waiting on your reply: nothing was opened.`);
		if (!picked.length) throw new Error("Nothing is waiting on your reply: nothing was opened.");
		const entries = picked.filter(isWaiting); // none was a name: gone is empty
		const opened = await openOmp({ must, root, env, platform, name: "unblock", tern, foreground, omp: ["omp", "--tools", "read,bash,glob,grep,find", `/roundhouse-unblock ${entries.map((e) => e.id).join(" ")}`] });
		if ("code" in opened) return opened.code;
		stdout(JSON.stringify({ block: opened.block, issues: entries.map((e) => e.id) }));
		return 0;
	} catch (e) {
		stderr(messageOf(e));
		return 1;
	}
}

// Runs omp (argv omp) in root, with this tool's bin first on its PATH so the agent's `roundhouse …` is this one, and returns
// { code } (omp's exit, run in this terminal) or, with tern, { block } (the block id of a new tab in the Tern session shown, `tern
// new tab`; no --keep-open: quitting omp closes the tab). roundhouse plan (src/issues/plan.ts) opens its omp the same way. In
// this terminal it gets this process's environment without ROUNDHOUSE_* (it is no loop session, even when run from one). On
// Windows the tab's launcher reads PATH from a file of its own (no run's .env here), in the temp folder.
// ponytail: one small file per tab is left there for the OS to clear; remove it once omp exits if that ever matters.
export async function openOmp({ must, root, env, platform, name, omp, tern, foreground }: { must: (cmd: string[], opts?: CommandOptions) => Promise<string>; root: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; name: string; omp: string[]; tern: boolean; foreground: Foreground }): Promise<{ block: unknown } | { code: number }> {
	const vars = { PATH: sessionPath(platform, tool, env.PATH) };
	if (!tern) {
		const program = Bun.which(omp[0], { PATH: vars.PATH });
		if (!program) throw new Error(`${omp[0]} isn't on PATH: install it, or put it on PATH. Nothing was opened.`);
		const own = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("ROUNDHOUSE_")));
		return { code: await foreground([program, ...omp.slice(1)], { cwd: root, env: { ...own, ...vars } }) };
	}
	const envFile = platform === "win32" ? join(mkdtempSync(join(tmpdir(), `roundhouse-${name}-`)), "env.json") : null;
	if (envFile) writeFileSync(envFile, JSON.stringify(vars));
	const opened: unknown = JSON.parse(await must(["tern", "new", "tab", "--cwd", root, "--json", "--", ...tabProgram(platform, vars, envFile, omp, tool)]));
	return { block: isObject(opened) ? opened.block : undefined };
}
