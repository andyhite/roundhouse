// roundhouse unblock <id>… | --all: opens an interactive omp tab that walks you through issues waiting on your reply (the
// Roundhouse block's Unblock with agent and Walk me through all N). It reads `roundhouse waiting` (src/reply.js) in-process,
// takes the named issues, or with --all every issue there with a question to answer (not one waiting only on its proposed
// change), oldest first, and writes them (id, title, why, the question) to a message file. Then `tern new tab` (in the
// Tern session shown) in the project's checkout runs omp with prompts/roundhouse-unblock.md appended to its system prompt,
// that file as its first message, and only read-only tools; the agent explains each decision and, once you decide, posts
// your answer with `roundhouse reply` (this tool's, first on its PATH), which unblocks the issue as a reply from the block does.
// The tab is not a loop session: no claim, no record, no slot, nothing under .git/roundhouse, no ROUNDHOUSE_* env.
// Prints { block, issues } as JSON: the tab's block id and the issue ids, in order.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCommand } from "./command.js";
import { commands } from "./core.js";
import { main as replyMain } from "./reply.js";

const tool = resolve(import.meta.dir, "..");
const usage = "usage: roundhouse unblock <id>… | --all";

// What the agent's first message says about the issues: each one's waiting entry, the question quoted in full.
export function unblockMessage(entries) {
	const one = (e) => [
		`## ${e.id}: ${e.title ?? "(no title)"}`,
		...(e.why ? [`Why it waits: ${e.why}`] : []),
		e.question ? `Latest question, from ${e.question.author ?? "unknown"} at ${e.question.at ?? "unknown"}:\n\n${e.question.body.replace(/^/gm, "> ")}` : "No question was asked: read the issue's comments for what it waits on.",
	].join("\n");
	const ids = entries.map((e) => e.id).join(", ");
	return [`Walk me through ${entries.length === 1 ? `this issue waiting on my reply: ${ids}` : `these ${entries.length} issues waiting on my reply, one at a time, in this order: ${ids}`}.`, ...entries.map(one)].join("\n\n") + "\n";
}

// argv as after `roundhouse` (unblock <id>… | unblock --all); returns the exit code. Commands run through run, so tests run it
// in-process (test/loop-harness.js).
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error }) {
	const ids = argv.slice(1), all = ids.length === 1 && ids[0] === "--all";
	if (!ids.length || (!all && ids.some((i) => i.startsWith("-")))) { stderr(usage); return 2; }
	const { must } = commands(run, { cwd, env });
	try {
		const root = await must(["git", "rev-parse", "--show-toplevel"]).catch((e) => { throw new Error(`${e.message}\nRun roundhouse unblock inside the project's repository.`); });
		let listed = "", why = "";
		const code = await replyMain({ argv: ["waiting"], cwd: root, env, run, stdout: (t) => { listed += t; }, stderr: (t) => { why += `${t}\n`; } });
		if (code) throw new Error(`roundhouse waiting: ${why.trim() || `exited ${code}`}`);
		const waiting = JSON.parse(listed).filter((e) => e.question || !e.proposal); // a proposal alone is approved, not replied to
		const picked = all ? waiting : ids.map((id) => waiting.find((e) => e.id === id) ?? id);
		const gone = picked.filter((e) => typeof e === "string");
		if (gone.length) throw new Error(`${gone.join(", ")} ${gone.length === 1 ? "isn't" : "aren't"} waiting on your reply: no tab opened.`);
		if (!picked.length) throw new Error("Nothing is waiting on your reply: no tab opened.");
		const file = join(mkdtempSync(join(tmpdir(), "roundhouse-unblock-")), "issues.md");
		writeFileSync(file, unblockMessage(picked));
		// No --keep-open: quitting omp closes the tab. PATH: this tool's bin first, so the agent's `roundhouse reply` is this one.
		const out = await must(["tern", "new", "tab", "--cwd", root, "--json", "--", "env", `PATH=${join(tool, "bin")}:${env.PATH ?? ""}`,
			"omp", "--tools", "read,bash,glob,grep,find", "--append-system-prompt", join(tool, "prompts/roundhouse-unblock.md"), `@${file}`]);
		stdout(JSON.stringify({ block: JSON.parse(out).block, issues: picked.map((e) => e.id) }));
		return 0;
	} catch (e) {
		stderr(e.message);
		return 1;
	}
}
