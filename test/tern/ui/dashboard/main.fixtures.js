// The tower answers the dashboard cases draw, each the whole answer as the watcher prints it (towerView's), the dashboard
// reading its `shell` from it. Seven projects at the approved study's density, under a home of /home/sam:
//   desk:          roundhouse running 4 slots, main failing (repair r1), three sessions: fixing r1 and two reviewing at
//                  one stage (r2 under "Project block", r3 under "Worker recovery"), one of them with no known cost;
//                  ballast running 3 slots, three sessions under a three-level hierarchy (Window restoration › Session
//                  layout › Preserve split positions reviewing, › Restore the selected tab fixing; Release preparation ›
//                  Publish Homebrew formula implementing); vig running 2, one session; brainforge running 2, idle;
//                  audit-toolkit paused, 7 ready; atlas stopped with 8 ready; ballast-2 (a similar name) stopped, idle.
//                  Needs you: a timed-out question, a proposal and a blocked run; Activity: a landing, a failed main
//                  check, a claim, oldest last.
//   desk-moved:    a minute later: ballast renamed "Ballast app" in the list (the same dir), r3 ended, vig's session gone
//   desk-draining: ballast draining (its Stop offers only Stop now), the rest as desk
//   desk-gone:     desk without vig (removed while a bulk dialog was open)
//   desk-failed:   desk with ballast-2's last start failed (Retry)
//   desk-starting: desk with ballast-2 wanted and not up yet (Cancel)
//   desk-empty:    nothing listed
//   desk-down:     desk as the watcher's outage draws it (its error kept)
//   desk-runs:     desk with atlas's loop running two manual workers (an epic Run of t1, t2) and its scheduling off
//   desk-mixed:    desk with atlas running 3 slots, all busy (t3–t5), beside the same two manual workers
// and desk-limits, the bounds the shell keeps (SHELL_*).
import { issueTree } from "../../../../src/tower/issues.ts";
import { SHELL_BYTES, SHELL_ROWS, SHELL_SESSIONS } from "../../../../src/tower/overview.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000, HOME = "/home/sam";
const iso = (ago) => new Date(NOW - ago).toISOString();
const issue = (project, id, title, work, extra = {}) => ({ short_id: id, qualified_id: `${project}#${id}`, project, title, status: "open", priority: 2, labels: [],
	created_at: iso(5 * DAY), updated_at: iso(2 * 60 * MIN), child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, ...extra });
const ref = (project, id) => ({ short_id: id, project, qualified_id: `${project}#${id}`, status: "open" });
const repo = (name, status, issues, more = {}) => ({ dir: `${HOME}/Code/${name}`, name, listed: true, last: null, error: null, waiting: [], feed: [],
	status: status.running ? { pid: 4000 + name.length, session: name, ...status } : status, issues, ...more });
const run = (runId, id, role, title, tab, ago, over = {}) => ({ runId, id, role, title, state: "running", start: NOW - ago * MIN, tab, omp: { cost: 1.25 }, ...over });
const tool = (name, intent) => ({ steps: { count: 4, recent: [], current: { name, intent, target: intent, at: NOW - 20_000 } } });
const tree = (open, ready = []) => issueTree(open, [], { ready: ready.map((id) => ({ id })), notReady: [] }, NOW, 3);
const idle = (over = {}) => ({ running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [], ...over });
const readyIssues = (project, n) => Array.from({ length: n }, (_, i) => issue(project, `t${i + 1}`, `Ready issue ${i + 1}`, "ready"));

function roundhouse() {
	const k = (id, title, work, extra) => issue("roundhouse", id, title, work, extra);
	const open = [
		k("r1", "Repair failing main check", null, { owner: "generator", metadata: { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" } }),
		k("pb", "Project block", "ready", { child_counts: { open: 1, total: 2 } }),
		k("r2", "Keep the issue inspector open on refresh", "reviewing", { owner: "evaluator", parent: ref("roundhouse", "pb") }),
		k("wr", "Worker recovery", "ready", { child_counts: { open: 1, total: 1 } }),
		k("r3", "Restore detached workers", "reviewing", { owner: "evaluator", parent: ref("roundhouse", "wr") }),
		...readyIssues("roundhouse", 6),
	];
	const active = [run("x1", "r1", "generator", "Repair failing main check", "11", 8, tool("bash", "Running the recovery tests")),
		run("x2", "r2", "evaluator", "Keep the issue inspector open on refresh", "12", 4, tool("read", "Reading the selection diff")),
		run("x3", "r3", "evaluator", "Restore detached workers", "13", 2, { omp: {}, ...tool("bash", "Running the Tern smoke test") })];
	const pending = [{ runId: "x9", id: "r9", role: "generator", title: "Decide how to retry window recovery", state: "blocked", reason: "the retry limit was reached", start: NOW - 42 * MIN }];
	return repo("roundhouse", { running: true, slots: 4, main: { status: "fail", repair: { issue: "r1" } }, pending, recent: [], active }, tree(open));
}

function ballast(over = {}) {
	const k = (id, title, work, extra) => issue("ballast", id, title, work, extra);
	const under = (id) => ({ parent: ref("ballast", id) });
	const open = [
		k("win", "Window restoration", "ready", { child_counts: { open: 1, total: 1 } }),
		k("lay", "Session layout", "ready", { ...under("win"), child_counts: { open: 2, total: 2 } }),
		k("b1", "Preserve split positions", "reviewing", { ...under("lay"), owner: "evaluator" }),
		k("b2", "Restore the selected tab", null, { ...under("lay"), owner: "generator", metadata: { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" } }),
		k("rel", "Release preparation", "ready", { child_counts: { open: 1, total: 1 } }),
		k("b3", "Publish Homebrew formula", "building", { ...under("rel"), owner: "generator" }),
		...readyIssues("ballast", 4),
	];
	const active = [run("y1", "b1", "evaluator", "Preserve split positions", "21", 4, tool("read", "Checking saved window layouts")),
		run("y2", "b2", "generator", "Restore the selected tab", "22", 9, tool("edit", "Editing SessionStore.swift")),
		run("y3", "b3", "generator", "Publish Homebrew formula", "23", 6, tool("edit", "Updating the release script"))];
	return repo("ballast", { running: true, slots: 3, main: { status: "ok" }, pending: [], recent: [{ runId: "y0", id: "b0", role: "generator", end: iso(30 * MIN), omp: { cost: 2.5 } }], active, ...over }, tree(open), {
		waiting: [{ id: "b9", uid: "u-b9", title: "Which shortcut should open project search?", question: { author: "generator", at: iso(7 * MIN), body: "Which shortcut?" },
			ask: { decision: "Which shortcut should open project search?", options: [{ answer: "⌘K", consequence: "Matches Tern" }, { answer: "⌘P", consequence: "Matches editors" }] } }],
		feed: [{ time: iso(17 * MIN), level: "info", text: "b0 landed at abc1234 · Fix window restoration on a second display", issue: "b0" }],
	});
}

function vig({ quiet = false } = {}) {
	const open = [issue("vig", "v1", "Refresh the project index", "building", { owner: "generator" })];
	return repo("vig", idle({ active: quiet ? [] : [run("z1", "v1", "generator", "Refresh the project index", "31", 3, tool("bash", "Running integration tests"))] }), tree(open), {
		feed: [{ time: iso(3 * MIN), level: "info", text: "▶ generator v1 claimed", issue: "v1" }] });
}

const brainforge = () => repo("brainforge", idle(), tree([]), {
	waiting: [{ id: "f1", uid: "u-f1", title: "Review the new verification instructions", proposal: { files: ["AGENTS.md", ".roundhouse/config.json"], diff: "--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old\n+new\n", at: iso(27 * MIN), by: "generator" } }] });
const audit = () => repo("audit-toolkit", idle({ paused: true }), tree(readyIssues("audit-toolkit", 7)));
const atlas = () => repo("atlas", { running: false, slots: null, main: { status: "ok" }, pending: [], active: [], recent: [] }, tree(readyIssues("atlas", 8)), {
	feed: [{ time: iso(8 * MIN), level: "error", text: "main fails the check at def5678", issue: null }] });
const ballast2 = (over = {}, more = {}) => ({ ...repo("ballast-2", { running: false, slots: null, main: {}, pending: [], active: [], recent: [], ...over }, tree([])), ...more });
// atlas with a Run's two workers (scope run1): its loop running them alone, or beside its own three slots, all busy
const atlasRuns = (mixed) => {
	const manual = [run("m1", "t1", "generator", "Ready issue 1", "32", 6, { scope: "run1" }), run("m2", "t2", "evaluator", "Ready issue 2", "33", 3, { scope: "run1" })];
	const regular = mixed ? [3, 4, 5].map((n) => run(`g${n}`, `t${n}`, "generator", `Ready issue ${n}`, String(31 + n), n)) : [];
	const runs = [{ id: "run1", kind: "epic", issue: "t8", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge" }, revision: 0, paused: false, stopping: false, workers: 2, members: ["t1", "t2"] }];
	return { ...atlas(), status: { pid: 4005, session: "atlas", running: true, continuous: mixed, slots: mixed ? 3 : 2, run: NOW - 40 * MIN, main: { status: "ok" }, pending: [], recent: [], active: [...manual, ...regular], runs } };
};

const desk = (parts = {}) => [roundhouse(), parts.ballast ?? ballast(), ...(parts.noVig ? [] : [parts.vig ?? vig()]), brainforge(), audit(), atlas(), parts.ballast2 ?? ballast2()];
const AGENTS = { 11: "working", 12: "working", 13: "working", 21: "working", 22: "working", 23: "working", 31: "working", 32: "working", 33: "working", 34: "working", 35: "working", 36: "working" };
const answer = (repos, outage = null) => JSON.stringify(towerView(repos, NOW, AGENTS, {}, outage, null, HOME));

export function fixtures() {
	const renamed = { ...ballast(), name: "Ballast app" };
	renamed.status = { ...renamed.status, active: renamed.status.active };
	const moved = desk({ ballast: renamed, vig: vig({ quiet: true }) }).map((r) => (r.name === "roundhouse" ? { ...r, status: { ...r.status, active: r.status.active.slice(0, 2) } } : r));
	return {
		desk: answer(desk()),
		"desk-moved": answer(moved),
		"desk-draining": answer(desk({ ballast: ballast({ draining: true }) })),
		"desk-gone": answer(desk({ noVig: true })),
		"desk-failed": answer(desk({ ballast2: ballast2({ startError: "The checkout moved: choose the current folder before retrying" }) })),
		"desk-starting": answer(desk({ ballast2: ballast2({}, { wanted: true }) })),
		"desk-empty": answer([]),
		"desk-runs": answer(desk().map((r) => (r.name === "atlas" ? atlasRuns(false) : r))),
		"desk-mixed": answer(desk().map((r) => (r.name === "atlas" ? atlasRuns(true) : r))),
		"desk-down": answer(desk(), "roundhouse tower --watch exited 1"),
		"desk-limits": JSON.stringify({ bytes: SHELL_BYTES, rows: SHELL_ROWS, sessions: SHELL_SESSIONS }),
	};
}
