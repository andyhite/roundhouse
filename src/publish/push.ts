// roundhouse push: pushes main again for publications whose push failed or never finished. A publication record
// (<project state dir>/published/<sha>.json, written by roundhouse merge) says "failed" or "pending" until a push carries its
// commit; "submitted" ones (a pull request still to follow) are never touched.
// With no such record it prints "Nothing to push" and exits 0. With "push": false in main's committed .roundhouse/config.json it
// says pushing is disabled and exits 0, changing nothing. Under ROUNDHOUSE_MANAGED=1 (a loop's session) it refuses
// (exit 1, nothing pushed): publishing is the evaluator's, through roundhouse merge.
// Otherwise it pushes main to main's upstream remote (origin without one) once, as merge's own push runs (runPush: no
// credential prompt, stopped after ROUNDHOUSE_PUSH_TIMEOUT seconds, default 120). On success every failed or pending
// record for that remote whose commit the pushed main contains is rewritten "pushed" and it prints "PUSHED: <sha>" (main's
// tip); on failure it prints "UNPUSHED: <sha> (…: <why>)", leaves the records and exits 1. A signal stops the push: 130.
// It takes no publish lock: a record is replaced whole and atomically, and a merge publishing meanwhile only makes this
// push carry its commit too.
// main(deps) returns the exit code, for bin/roundhouse and the tests. deps: argv (as after `roundhouse`), cwd, env,
// run(cmd, { cwd, env }) (runCommand's result), push (merge's pushCommand), clock ({ now, setTimeout, clearTimeout }),
// pid (names the temp files), signals (process: where SIGINT, SIGTERM and SIGHUP arrive), stdout(text), stderr(text).
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunCommand } from "../runtime/command.ts";
import { runCommand } from "../runtime/command.ts";
import { isRecord } from "../runtime/files.ts";
import { messageOf } from "../issues/failure.ts";
import { requireState } from "../runtime/project-state.ts";
import { PUSH_RETRY } from "./published.ts";
import { clean, pushCommand, runPush, type PushOutcome, type PushProc, type PushStart } from "./merge.ts";
import type { Clock } from "./verify.ts";

const usage = "usage: roundhouse push";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

// A failed or pending publication record, as written (the rest of its fields are kept as they are).
interface Owed { sha: string; remote?: unknown; [key: string]: unknown }
// main's dependencies, as the header lists them; each defaults to the real effect.
export interface PushDeps {
	argv: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	run?: RunCommand;
	push?: PushStart;
	clock?: Clock;
	pid?: number;
	signals?: { on(signal: NodeJS.Signals, fn: () => void): unknown; off(signal: NodeJS.Signals, fn: () => void): unknown };
	stdout?: (text: string) => void;
	stderr?: (text: string) => void;
}

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, push = pushCommand, clock = { now: Date.now, setTimeout, clearTimeout }, pid = process.pid, signals = process, stdout = console.log, stderr = console.error }: PushDeps): Promise<number> {
	const end = (code: number, text?: string, out = code === 0 ? stdout : stderr) => { if (text) out(text); return code; };
	if (argv[1] === "-h" || argv[1] === "--help") return end(0, usage);
	if (argv.length > 1) return end(2, usage);
	if (env.ROUNDHOUSE_MANAGED === "1") return end(1, "Stopping: roundhouse push is for people: a loop's session publishes through roundhouse merge; nothing pushed.");
	const git = (...args: string[]) => run(["git", "-C", cwd, ...args], { cwd, env });
	const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
	if (common.code) return end(common.code, common.err || "Run roundhouse inside a git repository.");
	const root = dirname(common.out);
	let pubs: string;
	try { pubs = join((await requireState(run, cwd, { env })).dir, "published"); } catch (e) { return end(1, `Stopping: ${messageOf(e)} Nothing pushed.`); }

	// The failed or pending records, as written.
	const owed: Owed[] = [];
	let names: string[] = [];
	try { names = readdirSync(pubs).filter((n) => n.endsWith(".json")).sort(); } catch {}
	for (const n of names) {
		let p: unknown;
		try { p = JSON.parse(readFileSync(join(pubs, n), "utf8")); } catch { continue; }
		if (isRecord(p) && (p.push === "failed" || p.push === "pending") && typeof p.sha === "string" && /^[0-9a-f]+$/.test(p.sha)) owed.push({ ...p, sha: p.sha });
	}
	if (!owed.length) return end(0, "Nothing to push");

	const config = await git("show", "refs/heads/main:.roundhouse/config.json");
	let policy: unknown;
	try { policy = JSON.parse(config.out); } catch {}
	if (config.code || !isRecord(policy)) return end(1, "Stopping: can't read main's .roundhouse/config.json; nothing pushed.");
	if (policy.push === false) return end(0, 'Pushing is disabled: .roundhouse/config.json says "push": false. Nothing pushed.');
	const seconds = env.ROUNDHOUSE_PUSH_TIMEOUT || "120";
	if (!/^\d+$/.test(seconds) || seconds === "0") return end(1, `Stopping: ROUNDHOUSE_PUSH_TIMEOUT must be whole seconds above 0, got '${seconds}'.`);

	const tip = await git("rev-parse", "--verify", "-q", "refs/heads/main");
	if (tip.code) return end(1, "Stopping: cannot read main.");
	const named = await git("config", "branch.main.remote");
	const remote = named.code ? "origin" : named.out, rname = clean(remote);

	let current: PushProc | null = null, signalled = false;
	const stop = () => { signalled = true; current?.kill("SIGTERM"); };
	for (const s of SIGNALS) signals.on(s, stop);
	let sent: PushOutcome;
	try {
		sent = await runPush(push, ["git", "-C", root, "push", "--quiet", remote, "main"], {
			cwd, env, file: join(pubs, `${tip.out}.push.${pid}`), seconds: Number(seconds),
			after: (fn, ms) => clock.setTimeout(fn, ms), cancel: (t) => clock.clearTimeout(t), started: (p) => { current = p; },
		});
	} finally { for (const s of SIGNALS) signals.off(s, stop); }
	if (signalled) return 130;
	if (!sent.ok) {
		if (sent.text) stderr(sent.text);
		return end(1, `UNPUSHED: ${tip.out} (the push to ${rname} failed: ${sent.why}). Retry: ${PUSH_RETRY}`, stdout);
	}

	const at = new Date(clock.now()).toISOString().replace(/\.\d+Z$/, "Z");
	for (const p of owed) {
		if (p.remote !== rname || (await git("merge-base", "--is-ancestor", p.sha, tip.out)).code) continue;
		const { error, retry, ...kept } = p;
		try {
			mkdirSync(pubs, { recursive: true, mode: 0o700 });
			writeFileSync(join(pubs, `${p.sha}.json.${pid}`), `${JSON.stringify({ ...kept, push: "pushed", pushedAt: at, resolvedBy: tip.out })}\n`);
			renameSync(join(pubs, `${p.sha}.json.${pid}`), join(pubs, `${p.sha}.json`));
		} catch { stdout(`Warning: couldn't record the push outcome for ${p.sha} in ${pubs}.`); }
	}
	return end(0, `PUSHED: ${tip.out}`);
}
