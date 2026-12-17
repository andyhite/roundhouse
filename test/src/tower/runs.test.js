// What towerView says of a project's Runs (src/tower/runs.ts, and the regular vs manual split in src/tower/overview.ts): the
// starts the inspector offers, each active Run's state, its history once ended, and how manual workers count beside the
// loop's own slots in the dashboard, its head, the Project block's head and the sidebar.
import { expect, test } from "bun:test";
import { issuesKey, issueTree } from "../../../src/tower/issues.ts";
import { towerView } from "../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000, MIN = 60_000, RUN = NOW - 30 * MIN; // RUN: the loop's run, its start in ms as owner.json keeps it
const issue = (id, title, over = {}) => ({ short_id: id, title, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: { "work.status": "ready" }, ...over });
const under = (p) => ({ parent: { short_id: p } });
// WEB-142 as the design study has it: an epic of five, two ready now, one waiting on an outside approval, plus a leaf and
// its own acceptance entry that is no work
const OPEN = [
	issue("r142", "WEB-142 · Account recovery", { child_counts: { open: 5, total: 5 } }),
	issue("q1", "Create single-use recovery tokens", under("r142")),
	issue("q2", "Build the recovery form", under("r142")),
	issue("q3", "Connect the form to the recovery API", { ...under("r142"), blocked_by: [{ short_id: "q1", status: "open" }, { short_id: "q2", status: "open" }] }),
	issue("q4", "Send recovery email", { ...under("r142"), blocked_by: [{ short_id: "mail", status: "open" }] }),
	issue("a1", "Tokens expire after use", { ...under("r142"), labels: ["acceptance"] }),
	issue("mail", "Approve the recovery email template"),
	issue("s1", "Refresh the troubleshooting guide"),
];
const QUEUE = { ready: [{ id: "q1", role: "generator" }, { id: "q2", role: "generator" }, { id: "s1", role: "generator" }], notReady: [] };
const tree = (open = OPEN) => issueTree(open, [], QUEUE, NOW);
const session = (runId, id, tab, scope) => ({ runId, id, role: "generator", title: id, state: "running", start: NOW - 4 * MIN, tab, ...(scope ? { scope } : {}) });
const EPIC = { id: "run1", kind: "epic", issue: "r142", models: { generator: "@slow", evaluator: null }, plan: { integration: "epic", publish: "merge-request", root: true, branch: "feature/WEB-142" },
	revision: 0, paused: false, stopping: false, workers: 2, members: ["q1", "q2", "q3", "q4"] };
const status = (over) => ({ running: false, slots: null, run: null, main: { status: "ok" }, pending: [], recent: [], active: [], runs: [], endedRuns: [], merging: null,
	config: { effective: { model: { default: "@default", generator: "@slow" }, route: { tiers: { light: "@smol", heavy: "@slow" } } } }, ...over });
const repo = (s, issues = tree()) => ({ dir: "/r/ballast", name: "ballast", listed: true, last: null, error: null, waiting: [], feed: [], status: s, issues });
const view = (s, issues) => {
	const v = towerView([repo(s, issues)], NOW, { 7: "working", 8: "working", 9: "working", 10: "working", 11: "working" }, {});
	return { v, runs: v.shellIssues[issuesKey("/r/ballast")].runs, p: v.shell.projects[0], section: v.sections[0] };
};

test("runs: with no loop and no Run, an epic offers its counts and outside blockers, a ready leaf offers an issue Run, an acceptance entry nothing", () => {
	const { runs, p } = view(status());
	expect(runs.owner).toBe("none");
	expect(runs.offers.r142).toEqual({ kind: "epic", open: 4, ready: 2, waiting: 2, external: [{ id: "mail", title: "Approve the recovery email template" }] });
	expect(runs.offers.s1).toEqual({ kind: "issue", open: 1, ready: 1, waiting: 0, external: [] });
	expect(runs.offers.q1.kind).toBe("issue");
	expect(runs.offers.a1).toBeUndefined();
	expect(runs.offers.q3).toBeUndefined(); // blocked: the loop wouldn't pick it
	expect(runs.models).toEqual(["@default", "@slow", "@smol"]);
	// stopped with no Run: no marks at all, and the regular Start
	expect(p.marks).toBeNull();
	expect(p.buttons.map((b) => b.act)).toEqual(["start"]);
});

test("runs: a loop running Runs alone reads stopped with only blue marks, its epic Run running two workers and closed to new starts", () => {
	const s = status({ running: true, continuous: false, pid: 4242, session: "ballast", slots: 2, run: RUN, runs: [EPIC],
		active: [session("w1", "q1", "7", "run1"), session("w2", "q2", "8", "run1")] });
	const { v, runs, p, section } = view(s);
	expect(section.loop.key).toBe("stopped");
	expect(section.runsOnly).toBe(4242);
	expect(p.marks).toEqual({ busy: 0, slots: 0, extra: 2, text: "No regular slots: the loop is stopped · 2 manual workers" });
	expect(p.meter).toMatchObject({ busy: 0, slots: 0, extra: 2 });
	expect(p.detail).toBe("2 manual · stopped");
	// Start stays offered (the host detaches the Runs-only loop first); no loop control of a loop that isn't scheduling
	expect(p.buttons.map((b) => b.act)).toEqual(["start"]);
	expect(section.controls).toEqual([]);
	expect(p.sessions.map((x) => x.origin)).toEqual(["Manual Run", "Manual Run"]);
	expect(v.shell.summary).toMatchObject({ running: 0, busy: 0, slots: 0, extra: 2 });
	expect(v.sidebar.totals).toEqual({ loops: 0, busy: 0, slots: 0, extra: 2, needs: 0 });
	expect(v.title).toBe("Roundhouse · +2 extra");
	// nothing in or around the Run is offered again; work outside it still is
	expect(Object.keys(runs.offers).sort()).toEqual(["s1"]);
	// the epic's own row says the Run's state, its ticket in progress (not To do beside Running); its children keep their own
	const rows = v.shellIssues[issuesKey("/r/ballast")].rows;
	expect(rows.find((r) => r.issue === "r142")).toMatchObject({ ticket: "in-progress", activity: { key: "run", label: "Running", run: true } });
	expect(rows.find((r) => r.issue === "q1").activity?.run).toBeUndefined();
	expect(runs.owner).toBe("1799998200000");
	expect(runs.active).toEqual([{ id: "run1", kind: "epic", issue: "r142", state: "running", label: "Running", revision: 0, workers: 2, busy: 2,
		progress: { closed: 0, total: 4 }, requests: [], note: "",
		stop: "Its 2 running sessions finish and are kept; nothing new starts. What is integrated on feature/WEB-142 stays unpublished: the epic is held for you until you reply. Completed work stays and the project loop is left alone. It ends once they finish.",
		models: { generator: "@slow", evaluator: null } }]);
});

test("runs: a running loop with all three regular slots busy shows them beside two manual workers, never in its denominator", () => {
	const s = status({ running: true, continuous: true, pid: 4242, session: "ballast", slots: 3, run: RUN, runs: [EPIC],
		active: [session("g1", "x1", "9"), session("g2", "x2", "10"), session("g3", "x3", "11"), session("w1", "q1", "7", "run1"), session("w2", "q2", "8", "run1")] });
	const { v, p, section } = view(s);
	expect(section.loop.key).toBe("running");
	expect(p.marks).toEqual({ busy: 3, slots: 3, extra: 2, text: "3 of 3 regular slots busy · 2 manual workers" });
	expect(p.detail).toBe("3/3 +2 manual · running");
	expect(v.title).toBe("Roundhouse · 3/3 busy · +2 extra");
	expect(v.shell.summary).toMatchObject({ running: 1, busy: 3, slots: 3, extra: 2 });
	expect(p.sessions.map((x) => x.origin)).toEqual(["Regular slot", "Regular slot", "Regular slot", "Manual Run", "Manual Run"]);
	// the loop's own controls are unchanged by its Runs
	expect(section.controls.map((c) => c.act)).toEqual(["pause", "restart", "stop"]);
	expect(view(s).runs.owner).toBe(String(RUN));
});

test("boost: the loop's offer reaches the Queue and the dashboard row as one model, with the Queue's words for each role; a stale read, no loop or an offer with no plan key offers none", () => {
	const boost = { slots: 3, busy: 3, starts: [{ role: "generator", id: "q1", title: "q1" }, { role: "generator", id: "q2", title: "q2" }], waits: [{ id: "s1", title: "s1", why: "linked in kata", with: "q1" }], plan: "0123456789abcdef" };
	const s = status({ running: true, continuous: true, pid: 4242, slots: 3, run: 41, active: [session("g1", "x1", "9"), session("g2", "x2", "10"), session("g3", "x3", "11")], boost });
	const { v, p } = view(s);
	const want = { from: 3, add: 2, to: 5, expect: "q1,q2", plan: "0123456789abcdef", owner: "41",
		starts: [{ id: "q1", title: "Create single-use recovery tokens", role: "Implement" }, { id: "q2", title: "Build the recovery form", role: "Implement" }],
		waits: [{ id: "s1", title: "Refresh the troubleshooting guide", why: "linked in kata", text: "“Refresh the troubleshooting guide” would wait. It may change the same files as “Create single-use recovery tokens”." }] };
	expect(v.shellIssues[issuesKey("/r/ballast")].boost).toEqual(want);
	expect(p.boost).toEqual(want); // the dashboard's copy is the same offer
	expect(view(status({ ...s, boost: null })).p.boost).toBeNull(); // no gain: no offer
	expect(towerView([{ ...repo(null), last: { at: NOW - 10 * MIN, status: s } }], NOW, {}, {}).shell.projects[0].boost).toBeNull();
	expect(view(status({ boost })).p.boost).toBeNull(); // a stopped loop's leftover is no offer
	expect(view(status({ ...s, boost: { ...boost, plan: undefined } })).p.boost).toBeNull(); // an older loop's, which no confirmation could name
});

test("boost: a batch's temporary slots count as blue extras whether busy or between sessions, never in the regular denominator, and retire into History", () => {
	const lane = (id, issue) => ({ id, kind: "issue", issue, batch: true, models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" }, revision: 0, paused: false, stopping: false });
	const s = status({ running: true, continuous: true, pid: 4242, slots: 3, run: 41, runs: [lane("b1", "q1"), lane("b2", "s1")],
		active: [session("g1", "x1", "9"), session("g2", "x2", "10"), session("g3", "x3", "11"), session("w1", "q1", "7", "b1")],
		endedRuns: [{ ...lane("b0", "q2"), ended: "2026-12-02T00:00:00Z", outcome: { status: "held", reason: "Which shortcut?" }, spend: { usd: 1, unknown: 0 } }] });
	const { v, p, runs } = view(s);
	expect(p.marks).toEqual({ busy: 3, slots: 3, extra: 2, text: "3 of 3 regular slots busy · 2 temporary slots for a batch" });
	expect(p.detail).toBe("3/3 +2 extra · running");
	expect(v.shell.summary).toMatchObject({ busy: 3, slots: 3, extra: 2 });
	expect(p.sessions.map((x) => x.origin)).toEqual(["Regular slot", "Regular slot", "Regular slot", "Temporary slot"]);
	expect(v.shellIssues[issuesKey("/r/ballast")].batch).toEqual({ count: 2, slots: 3 });
	expect(runs.active.map((r) => [r.issue, r.batch])).toEqual([["q1", true], ["s1", true]]);
	expect(runs.history.q2[0].text).toBe("Temporary slot · Held for you · 1 worker · Project routing / Project routing · main · merge · $1.00");
});

test("runs: each Run's state, paused, stopping, waiting on prerequisites, awaiting approval then merge, follows live membership", () => {
	const at = (over, more = {}) => view(status({ running: true, continuous: false, pid: 1, run: RUN, runs: [{ ...EPIC, ...over }], ...more })).runs.active[0];
	expect(at({ paused: true })).toMatchObject({ state: "paused", label: "Paused", busy: 0 });
	expect(at({ stopping: true, paused: true })).toMatchObject({ state: "stopping", label: "Stopping" });
	// waiting: what its open work waits on, as kata and the loop say it, never a reason nothing shows
	expect(at({})).toMatchObject({ state: "waiting", label: "Waiting", note: "2 blocked · 2 ready to start" });
	const pr = (wait) => ({ merging: [{ id: "r142", title: "WEB-142", pr: { number: 84, url: "u" }, state: "open", wait, approvers: [], since: NOW }] });
	expect(at({}, pr("approval"))).toMatchObject({ state: "approval", label: "Awaiting approval", note: "Merge request !84 · main" });
	expect(at({}, pr("merge"))).toMatchObject({ state: "merge", label: "Awaiting merge", note: "Merge request !84 · main" });
	// a member added under the epic counts at once; one closed and gone from the list counts closed
	const added = at({ members: ["q1", "q2", "q3", "q4", "gone"] });
	expect(added.progress).toEqual({ closed: 1, total: 5 });
	// an issue Run has one worker and no progress bar
	expect(at({ kind: "issue", issue: "s1", members: undefined, workers: undefined })).toMatchObject({ kind: "issue", workers: 1, progress: null });
});

// The Run's own waits with no worker: what its members say, an interrupted claim, all closed; a stale read invents none.
test("runs: a Run with no worker says what its open work waits on, an interrupted claim, or all closed; a stale read says nothing", () => {
	const at = (open, more = {}, over = {}, issues) => view(status({ running: true, continuous: false, pid: 1, run: RUN, runs: [{ ...EPIC, ...over }], ...more }), issues ?? tree(open)).runs.active[0];
	const withMeta = (id, extra) => OPEN.map((i) => (i.short_id === id ? { ...i, ...extra } : i));
	// q1 needs you, q2 claimed with no session (its loop died under it): neither ready, q3 and q4 blocked
	const open = withMeta("q1", { metadata: { "work.status": "blocked", "work.attention": "needs-human" } })
		.map((i) => (i.short_id === "q2" ? { ...i, owner: "generator", metadata: { "work.status": "building" } } : i));
	expect(at(open).note).toBe("1 needs you · 1 interrupted · 2 blocked");
	// the same claim with its session running reads busy, not interrupted
	expect(at(open, { active: [session("w2", "q2", "8", "run1")] })).toMatchObject({ state: "running", busy: 1, note: "" });
	// every member closed: said so, not a prerequisite
	expect(at(OPEN.filter((i) => !["q1", "q2", "q3", "q4"].includes(i.short_id))).note).toBe("Every issue under it is closed");
	// an issue Run whose issue isn't in the queue: not ready, no invented reason
	expect(at(OPEN, {}, { kind: "issue", issue: "mail", members: undefined }, issueTree(OPEN, [], { ready: [], notReady: [] }, NOW))).toMatchObject({ state: "waiting", note: "Not ready to start" });
	// a stale read (the last one kept): the state as last read, no reason drawn from it
	const sr = towerView([{ ...repo(null), last: { at: NOW - 10 * MIN, status: status({ running: true, continuous: false, pid: 1, run: RUN, runs: [EPIC] }) } }], NOW, {}, {})
		.shellIssues[issuesKey("/r/ballast")].runs;
	expect(sr.active[0]).toMatchObject({ state: "waiting", note: "" });
});

// An epic integrating each child as its own request (integration issue): the children's requests the loop follows are the
// Run's waits, and Stop says they can still merge; an epic on its own branch with no request is held unpublished.
test("runs: pending child requests are the Run's waits, told apart, and Stop discloses they can still merge; unsubmitted epic work is held", () => {
	const ISSUE_EPIC = { ...EPIC, plan: { integration: "issue", publish: "merge-request", root: false, base: "main" } };
	const req = (id, number, over) => ({ id, title: id, pr: { number, url: "u" }, state: "open", wait: null, kind: "pending", checking: false, approvers: [], since: NOW, ...over });
	const at = (run, merging, active = []) => view(status({ running: true, continuous: true, pid: 1, run: RUN, runs: [run], merging, active })).runs.active[0];
	// one child's checks running: Checks running, which request and whose, nothing invented about prerequisites
	expect(at(ISSUE_EPIC, [req("q2", 13, { checking: true })])).toMatchObject({ state: "checks", label: "Checks running",
		requests: [{ id: "q2", number: 13, wait: "checks" }], note: "Merge request !13 · Build the recovery form" });
	// a child's request the forge is merging, and one unreadable this round
	expect(at(ISSUE_EPIC, [req("q2", 13)])).toMatchObject({ state: "merging", label: "Merging" });
	expect(at(ISSUE_EPIC, [req("q2", 13, { state: "not followed: gh failed", kind: null })])).toMatchObject({ state: "request", label: "Merge request open" });
	// two children: approval comes first, each said with its own wait
	const two = at(ISSUE_EPIC, [req("q2", 13, { checking: true }), req("q1", 12, { wait: "approval", kind: null })]);
	expect(two).toMatchObject({ state: "approval", label: "Awaiting approval", note: "2 merge requests open · !12 awaiting approval · !13 checks running" });
	expect(two.stop).toBe("Nothing new starts. Merge requests !12 and !13 were already submitted: the stop doesn't close or cancel them, so each can still merge. The loop follows each with no new work. Completed work stays and the project loop is left alone. It ends once every request has merged or closed.");
	// a request not the Run's is not its wait
	expect(at(ISSUE_EPIC, [req("s1", 20, { wait: "approval" })])).toMatchObject({ state: "waiting", requests: [] });
	// stopping with a session still running and a child request open: both said
	const stopping = at({ ...ISSUE_EPIC, stopping: true }, [req("q1", 12, { wait: "merge", kind: null })], [session("w2", "q2", "8", "run1")]);
	expect(stopping).toMatchObject({ state: "stopping", note: "1 session finishing · Merge request !12 · Create single-use recovery tokens" });
	expect(stopping.stop).toBe("Its running session finishes and is kept; nothing new starts. Merge request !12 was already submitted: the stop doesn't close or cancel it, so it can still merge. The loop follows it with no new work. Completed work stays and the project loop is left alone. It ends once it finishes and the request merges or closes.");
	// the epic's own branch: unsubmitted, Stop holds it unpublished; submitted, it is followed instead, never held
	expect(at(EPIC, []).stop).toBe("Nothing new starts. What is integrated on feature/WEB-142 stays unpublished: the epic is held for you until you reply. Completed work stays and the project loop is left alone. It ends now.");
	const sub = at(EPIC, [req("r142", 84, { wait: "approval", kind: null })]);
	expect(sub).toMatchObject({ state: "approval", note: "Merge request !84 · main" });
	expect(sub.stop).not.toContain("held");
	expect(sub.stop).toContain("Merge request !84 was already submitted: the stop doesn't close or cancel it, so it can still merge.");
});

test("runs: an ended Run stays in its issue's History, newest first, as one line", () => {
	const ended = [
		{ ...EPIC, workers: 2, models: { generator: null, evaluator: null }, ended: "2026-12-02T00:00:00Z", outcome: { status: "closed", reason: "done" }, spend: { usd: 3.5, unknown: 0 }, publication: { state: "published" } },
		{ ...EPIC, id: "run0", ended: "2026-12-01T00:00:00Z", outcome: { status: "stopped", reason: "stopped by you" }, spend: { usd: null, unknown: 2 }, publication: { state: "not published" } },
	];
	const { runs } = view(status({ endedRuns: ended }));
	expect(runs.history.r142).toEqual([
		{ id: "run1", text: "Manual Run · Merged · 2 workers · Project routing / Project routing · feature/WEB-142 · merge-request · $3.50", reason: "done", ended: "2026-12-02T00:00:00Z" },
		{ id: "run0", text: "Manual Run · Stopped · 2 workers · @slow / Project routing · feature/WEB-142 · merge-request", reason: "stopped by you", ended: "2026-12-01T00:00:00Z" },
	]);
});

test("runs: a stale read offers no start; a running loop naming no usable run offers no control owner, no loop offers none", () => {
	const s = status();
	const stale = towerView([{ ...repo(null), last: { at: NOW - 10 * MIN, status: s } }], NOW, {}, {}).shellIssues[issuesKey("/r/ballast")].runs;
	expect(stale.offers).toEqual({});
	const owner = (over) => view(status({ running: true, pid: 1, ...over })).runs.owner;
	expect(owner({ run: 0 })).toBe("0");
	// from before Runs, or anything but the integer the loop writes (a string included): refused here, never sent
	for (const run of [undefined, null, "", "loop1", "1799998200000", 1.5, -1, Number.MAX_SAFE_INTEGER + 2, true, {}, []]) expect([run, owner({ run })]).toEqual([run, null]);
	expect(view(status({ running: false, run: RUN })).runs.owner).toBe("none");
});
