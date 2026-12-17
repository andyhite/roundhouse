// A synthetic project shaped like the redesign's Graph study (docs/redesign/references/graph*.png), for the Graph's
// tower cases (test/src/tower/graph.test.js) and its Luau cases (test/tern/ui/project/graph.fixtures.js). Kata's own
// reads (issue objects as `kata list` gives them), never live data:
//   win  Window restoration (epic): save, disp (closed: Done), n601 (needs you: a question, urgent) after save, lay
//        (Session layout, a nested parent) over split (reviewing, after save) and tab (fixing, after disp), ratio (held
//        back, after disp, a 300-character title), recov (after n601, split and tab)
//   rel  Release preparation (epic) after keys itself: sign (after recov: outside win), impl (implementing), notes (after kn1)
//   keys Keyboard navigation (epic): kn1 (needs you)
//   appr Approve the recovery email template (no parent)
//   web  WEB-142 · Account recovery (epic): w1 (after appr), w2 (after docs#d12: another project's open issue), w3, w4, w5
//   chk, guide, perf (backlog, unconnected), help (closed: Done, unconnected)
// Children block their own epic too (kata links many such): containment, never drawn.
export const NOW = 1_800_000_000_000;
const MIN = 60_000, DAY = 86_400_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
export const TITLE300 = "Retain split ratios across display changes, ".repeat(7).slice(0, 300);

export function ballastIssues({ project = "ballast", progress = false } = {}) {
	let n = 0;
	const ref = (id, status = "open") => ({ short_id: id, project, qualified_id: `${project}#${id}`, status });
	const k = (id, title, work, extra = {}) => ({ short_id: id, qualified_id: `${project}#${id}`, project, title, status: "open", priority: 2, labels: [],
		created_at: iso(30 * DAY - n++ * MIN), updated_at: iso(2 * 60 * MIN), child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, ...extra });
	const under = (id) => ({ parent: ref(id) });
	const after = (...ids) => ({ blocked_by: ids.map((x) => (x.includes("#") ? { short_id: x.split("#")[1], project: x.split("#")[0], qualified_id: x, status: "open" } : ref(x, ["save", "disp", "help"].includes(x) ? "closed" : "open"))) });
	const done = (id, title, extra = {}) => k(id, title, null, { status: "closed", closed_at: iso(DAY), closed_reason: "done", metadata: { "work.status": "approved" }, ...extra });
	const ask = { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.attention_msg": "Which window wins?", "work.status_reason": "question" };
	const open = [
		k("win", "Window restoration", null, { priority: 1, child_counts: { open: 5, total: 7 }, metadata: {}, ...after("lay") }),
		k("n601", "Restore windows after a crash without reopening the last active document", null, { ...under("win"), priority: 0, metadata: ask, ...after("save") }),
		k("lay", "Session layout", null, { ...under("win"), priority: 0, child_counts: { open: 2, total: 2 }, metadata: {} }),
		k("split", "Preserve split positions", progress ? "building" : "reviewing", { ...under("lay"), owner: "evaluator", ...after("save") }),
		k("tab", "Restore the selected tab", null, { ...under("lay"), owner: "generator", metadata: { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" }, ...after("disp") }),
		k("ratio", TITLE300, "ready", { ...under("win"), priority: 3, ...after("disp") }),
		k("recov", "Recover unsaved documents when a display disconnects during restore", "ready", { ...under("win"), ...after("n601", "split", "tab") }),
		k("rel", "Release preparation", null, { priority: 1, child_counts: { open: 3, total: 3 }, metadata: {}, ...after("keys") }),
		k("sign", "Test recovery in the signed build", "ready", { ...under("rel"), ...after("recov", "rel") }),
		k("impl", "Write the release notes draft", "building", { ...under("rel"), owner: "generator" }),
		k("notes", "Document the new shortcuts", "ready", { ...under("rel"), ...after("kn1") }),
		k("keys", "Keyboard navigation", null, { child_counts: { open: 1, total: 1 }, metadata: {} }),
		k("kn1", "Pick the focus order for the sidebar", null, { ...under("keys"), metadata: ask }),
		k("appr", "Approve the recovery email template", "triage"),
		k("web", "WEB-142 · Account recovery", null, { priority: 1, child_counts: { open: 5, total: 5 }, metadata: {} }),
		k("w1", "Send the recovery email", "ready", { ...under("web"), ...after("appr") }),
		k("w2", "Link the help center article", "ready", { ...under("web"), ...after(`docs#d12`) }),
		k("w3", "Create single-use recovery tokens", "ready", under("web")),
		k("w4", "Build the recovery form", "ready", { ...under("web"), ...after("w3") }),
		k("w5", "Rate-limit recovery requests", "triage", under("web")),
		k("chk", "Add a release checklist", "triage"),
		k("guide", "Refresh the troubleshooting guide", "triage"),
		k("perf", "Check launch performance", "triage"),
	];
	// win names its own child lay as a blocker and sign its own epic rel: containment, never an edge
	const closed = [
		done("save", "Save window frames", under("win")),
		done("disp", "Restore display selection", under("win")),
		done("help", "Fix the outdated help link"),
	];
	const queue = { ready: [{ id: "w3" }, { id: "w1" }], notReady: [{ id: "ratio", why: "shares files with Preserve split positions" }] };
	return { open, closed, queue };
}

// A project too large for the shell (shellIssuesOf keeps its first rows): epics P (p1, p2), Q (q1) and A (a0 … a599, so its
// last children are past the cut). p1 blocks a599 alone (top: a dashed P > A whose last pair is cut; level P: an External
// a599 cut), Q blocks A itself and q1 blocks a0 and a598 (top: a solid and dashed Q > A with one pair cut; level Q: the
// External a0 kept, a598 cut).
export function trimmedIssues(project = "ballast") {
	let n = 0;
	const ref = (id) => ({ short_id: id, project, qualified_id: `${project}#${id}`, status: "open" });
	const k = (id, extra = {}) => ({ short_id: id, qualified_id: `${project}#${id}`, project, title: `Issue ${id}`, status: "open", priority: 2, labels: [],
		created_at: iso(30 * DAY - n++ * MIN), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, ...extra });
	const after = (...ids) => ({ blocked_by: ids.map(ref) });
	const by = { a0: after("q1"), a598: after("q1"), a599: after("p1") };
	const open = [k("P"), k("p1", { parent: ref("P") }), k("p2", { parent: ref("P") }), k("Q"), k("q1", { parent: ref("Q") }), k("A", after("Q")),
		...Array.from({ length: 600 }, (_, i) => k(`a${i}`, { parent: ref("A"), ...by[`a${i}`] }))];
	return { open, closed: [], queue: { ready: [], notReady: [] } };
}

// The ballast project as towerView reads it: its loop running three sessions (split reviewing, tab fixing, impl implementing).
export function ballastRepo(issueTree, opts = {}) {
	const { open, closed, queue } = ballastIssues(opts);
	const run = (runId, id, role, tab, ago) => ({ runId, id, role, title: id, state: "running", start: NOW - ago * MIN, tab });
	return { dir: "/r/ballast", dirs: ["/r/ballast"], name: "ballast", listed: true, last: null, error: null, waiting: [], feed: [],
		status: { running: true, slots: 3, main: { status: "ok" }, pending: [], recent: [],
			active: [run("r1", "split", "evaluator", "7", 4), run("r2", "tab", "generator", "8", 9), run("r3", "impl", "generator", "9", 12)] },
		issues: issueTree(open, closed, queue, NOW, 3) };
}
