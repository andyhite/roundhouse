// roundhouse next: prints the role and kata issue the next build session takes, such as "evaluator 4xr6", or
// nothing when no issue is ready. /roundhouse-next and the loop both pick through it.
// Highest priority first; within a priority, issues a generator has already worked on (review, rejected) come before
// untouched ones, the earliest started first (work.started_at, else created_at), then the oldest created_at. Owned issues, ones a session holds
// (work.status building or reviewing), approved ones (published or a submitted pull request the loop follows), ones
// intake hasn't admitted (triage), blocked ones, ones waiting on you (work.attention stuck or needs-human: a reply
// clears it) and source ones (a tracker ticket's mirror: planned into child issues, never built) are skipped. kata's project is the one bound at the cwd.
// --exclude <id> (repeatable) skips issues already being worked, for parallel sessions;
// --only <id> (repeatable) asks what comes next among those issues alone (the loop, between sessions; an epic Run, among
//   its issues); owned and building/reviewing issues are skipped for it too.
// --claim takes the pick atomically (kata claim --if-unowned as that role, work.run, work.started_at (once: --if-absent, so a later claim leaves the first), work.status building or
// reviewing on the condition that it is still what was picked, work.attention ok) and prints it. If another session
// claimed it first, or its status moved since it was read (a lost race: the claim is given back), or its setup failed
// and it was released, the next eligible issue is tried (exit 1 only if none was claimed and a setup failed; a release
// that fails stops at once, exit 1); any other kata error exits 1. Without --claim nothing changes. The loop picks without
// --claim, then claims its pick with --only <id> --role <role> --run <token>: the token (work.run) is
// one it saved first, so a crash mid-claim can be told from someone else's claim. --role (with --claim) skips picks of the other role.
// --released <id> (repeatable) picks as if that issue's claim were already given back (no owner, its claim's status
// released: releasedRow in src/issues/status.js): --dry-run, for a dead loop's claim its startup recovery will release.
// --queue prints every pick in order instead, as JSON, for the loop's status (the block's Queue column):
// {"ready": [{role, id, title, priority}], "notReady": [{id, title, priority, why}]}. ready is the order the picks
// above come from (picks); notReady, in the same order, is the open issues no role would pick yet and why
// (queue): blocked by open issues, scheduled for later, someday, waiting for intake, or a source issue (sourceWhy). It claims nothing, so it
// takes no --claim, --role or --run; nor do --role and --run come without --claim. Both are usage errors (exit 2).
//
// main(deps) runs it in this process, its kata calls through run (src/status/status.js's deps), so the tests give it a
// fake kata; nextRun is the same for the loop and --dry-run, with runCommand's result.
import { randomUUID } from "node:crypto";
import { runCommand } from "../runtime/command.js";
import { issueStatus, releasedRow, sourceWhy, statusWrites, waitsOnYou } from "../issues/status.js";

export const usage = "usage: roundhouse next [--exclude <id>]... [--released <id>]... [--only <id>]... [--claim [--role <role>] [--run <token>] | --queue]";

const lab = (i, l) => (i.labels ?? []).includes(l);
const issues = (v) => (Array.isArray(v) ? v : v.issues);
// The pick order, the one both the picks and --queue use: highest priority first (none set: last), then in-flight
// issues (review, rejected) before untouched ones, in-flight by work.started_at (the first claim; none: created_at),
// untouched by created_at, oldest first.
const inFlight = (i) => ["review", "rejected"].includes(issueStatus(i));
const when = (i) => Date.parse((inFlight(i) && i.metadata?.["work.started_at"]) || i.created_at) || 0;
const rank = (a, b) => (a.priority ?? 1e9) - (b.priority ?? 1e9) || inFlight(b) - inFlight(a) || when(a) - when(b);

// kata ready's issues -> every pick in order, [{role, id, title, priority}]; acceptance entries (status null) are never picked.
// only: an id or a list of them (none: every issue).
export function picks(ready, { exclude = [], released = [], only = [] } = {}) {
	const within = [only].flat().filter(Boolean);
	return issues(ready)
		.filter((i) => !exclude.includes(i.short_id) && (!within.length || within.includes(i.short_id)))
		.map((i) => (released.includes(i.short_id) ? releasedRow(i) : i))
		.filter((i) => i.owner == null && !waitsOnYou(i) && ["review", "rejected", "ready"].includes(issueStatus(i)))
		.sort(rank)
		.map((i) => ({ role: issueStatus(i) === "review" ? "evaluator" : "generator", id: i.short_id, title: i.title ?? null, priority: i.priority ?? null }));
}

// kata ready's and kata list's issues -> --queue's {ready, notReady}; today is YYYY-MM-DD (UTC); children: Map of a
// source issue's id -> its children (kata show's, closed ones too).
export function queue(ready, open, { today, children = new Map(), ...opts }) {
	const q = picks(ready, opts), picked = new Set(q.map((p) => p.id)), readyIds = new Set(issues(ready).map((i) => i.short_id));
	const why = (i) => {
		if (lab(i, "source")) return sourceWhy(children.get(i.short_id));
		if (waitsOnYou(i)) return "waiting on you";
		if (readyIds.has(i.short_id)) return "waits for intake";
		if ((i.scheduled_on ?? "").slice(0, 10) > today) return `scheduled for ${i.scheduled_on.slice(0, 10)}`;
		if (i.metadata?.someday === true) return "someday";
		const by = (i.blocked_by ?? []).filter((b) => b.status !== "closed").map((b) => b.short_id);
		return by.length ? `blocked by ${by.join(", ")}` : "blocked";
	};
	const notReady = issues(open)
		// a source issue has no status (it's never built): it waits on you while its work.attention says so
		.filter((i) => !picked.has(i.short_id) && i.owner == null && (lab(i, "source") ? i.metadata?.["work.attention"] !== "needs-human" : ["triage", "ready", "review", "rejected"].includes(issueStatus(i))))
		.sort(rank)
		.map((i) => ({ id: i.short_id, title: i.title ?? null, priority: i.priority ?? null, why: why(i) }));
	return { ready: q, notReady };
}

// The kata calls --queue makes (json(...args): one call's parsed JSON, throwing on a failure) -> { open: kata list's open
// issues, queue: --queue's answer }. roundhouse tower reads a project's issues through it, so its open issues cost no call more.
export async function readQueue(json, { today = new Date().toISOString().slice(0, 10), ...opts } = {}) {
	const ready = await json("ready", "--limit", "0", "--json"), open = issues(await json("list", "--limit", "0", "--json"));
	const children = new Map();
	for (const i of open.filter((i) => lab(i, "source"))) children.set(i.short_id, (await json("show", i.short_id, "--json")).children);
	return { open, queue: queue(ready, open, { ...opts, children, today }) };
}

// argv as after `roundhouse` (next …); returns the exit code. cli: run as the command (bin/roundhouse), where a loop's
// session (ROUNDHOUSE_MANAGED=1), which already holds its issue, may not --claim; the loop's own in-process claim
// (nextRun) passes false.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, cli = true }) {
	const exclude = [], released = [], only = [];
	let claim = false, role = "", token = "", listing = false;
	for (let i = 1; i < argv.length; i++) {
		const a = argv[i], has = i + 1 < argv.length;
		if (a === "--exclude" || a === "--released" || a === "--only" || a === "--run") {
			if (!has) { stderr(a === "--run" ? "--run needs a token" : `${a} needs an id`); return 2; }
			const v = argv[++i];
			if (a === "--exclude") exclude.push(v); else if (a === "--released") released.push(v); else if (a === "--only") only.push(v); else token = v;
		} else if (a === "--role") {
			if (argv[i + 1] !== "generator" && argv[i + 1] !== "evaluator") { stderr("--role needs generator or evaluator"); return 2; }
			role = argv[++i];
		} else if (a === "--claim") claim = true;
		else if (a === "--queue") listing = true;
		else if (a === "-h" || a === "--help") { stdout(usage); return 0; }
		else { stderr(usage); return 2; }
	}
	// --role and --run only shape a claim; --queue claims nothing, so either with it is a mistake, not a no-op.
	if (listing && (claim || role || token)) { stderr(`--queue takes no --claim, --role or --run. ${usage}`); return 2; }
	if (!claim && (role || token)) { stderr(`--role and --run need --claim. ${usage}`); return 2; }
	if (claim && cli && env.ROUNDHOUSE_MANAGED === "1") { stderr("roundhouse next --claim is the loop's: a loop's session (ROUNDHOUSE_MANAGED=1) already holds its issue, so it claims no other. Nothing claimed."); return 1; }

	const kata = (...a) => run(["kata", ...a], { cwd, env });
	const json = async (...a) => {
		const r = await kata(...a);
		if (r.code) throw new Error(r.err);
		return JSON.parse(r.out);
	};
	let ready, listed;
	try {
		if (listing) { stdout(JSON.stringify((await readQueue(json, { exclude, released, only })).queue)); return 0; }
		ready = await json("ready", "--limit", "0", "--json");
		listed = issues(ready);
		ready = picks(ready, { exclude, released, only }).filter((p) => !role || p.role === role);
	} catch (e) {
		if (e.message) stderr(e.message);
		return 1;
	}
	if (!ready.length) return 0;
	if (!claim) { stdout(`${ready[0].role} ${ready[0].id}`); return 0; }

	let failed = false; // a candidate's setup failed and was released: exit 1 only if no later one is claimed
	for (const { role: r, id } of ready) {
		const as = (...a) => kata("--as", r, ...a);
		const shown = listed.find((i) => i.short_id === id), row = released.includes(id) ? releasedRow(shown) : shown; // as picks saw it
		const [from, to] = r === "evaluator" ? ["review", "reviewing"] : [["ready", "rejected"], "building"];
		let claimed;
		try { claimed = statusWrites(id, row, from, to, { by: r }); } catch (e) { if (e.lost) continue; throw e; } // moved since kata ready: as a lost claim
		const c = await as("claim", id, "--if-unowned");
		// kata exits 5 when the issue already has an owner: another session got there first.
		if (c.code === 5) continue;
		if (c.code) { stderr(`kata claim ${id} failed (${c.code}): ${[c.out, c.err].filter(Boolean).join("\n")}`); return 1; }
		// work.run is this claim's token: a later claim by the same actor gets a different one. A failed step's
		// stderr says why the setup failed, so it goes out before the release (unassign stays quiet). The status move
		// is conditional: refused (kata's 5), the issue moved since it was read, so the claim is given back and nothing
		// more is written.
		let set = true, moved = false, lost = false;
		for (const a of [["meta", "set", id, "work.run", token || randomUUID()], ["meta", "set", id, "work.started_at", new Date().toISOString(), "--if-absent"], ...claimed, ["meta", "set", id, "work.attention", "ok"]]) {
			const s = await as(...a);
			if (s.code === 5 && a[3] === "work.started_at") continue; // already set by the first claim
			if (s.code === 5 && a[3] === "work.status") { lost = true; set = false; break; }
			if (s.code) { if (s.err?.trim()) stderr(s.err.trimEnd()); set = false; break; }
			if (a[3] === "work.status") moved = true;
		}
		if (set) { stdout(`${r} ${id}`); return 0; }
		// Claimed but not set up: hand the issue back so it isn't stranded, its status back to what it was picked in.
		if (moved) for (const a of statusWrites(id, { ...row, metadata: { ...row.metadata, "work.status": to } }, to, issueStatus(row), { by: r })) await as(...a);
		if ((await as("unassign", id, "--expect-owner", r)).code) {
			stderr(`Claimed ${id} as ${r} but could not finish setup or release it; run: kata --as ${r} unassign ${id} --expect-owner ${r}`);
			return 1;
		}
		if (lost) { stderr(`${id} moved while it was being claimed: another session got there first; released it.`); continue; }
		stderr(`Setup of ${id} failed after claiming; released it.`);
		failed = true;
	}
	return failed ? 1 : 0;
}

// `roundhouse next <argv…>` in this process, for the loop and --dry-run: runCommand's result ({code, out, err,
// timedOut}). timedOut: one of its kata calls hit its deadline, so a claim's outcome is unknown.
export async function nextRun(argv, { cwd, env, run }) {
	const out = [], err = [];
	let timedOut = false;
	const code = await main({
		argv: ["next", ...argv], cwd, env, cli: false,
		run: async (cmd, opts) => { const r = await run(cmd, opts); if (r.timedOut) timedOut = true; return r; },
		stdout: (t) => out.push(t), stderr: (t) => err.push(t),
	});
	return { code, out: out.join("\n").trim(), err: err.join("\n").trim(), signal: null, timedOut };
}
