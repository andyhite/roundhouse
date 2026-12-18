// An Issue's first Task (src/issues/kind.ts) changes nothing about its delivery: a live Issue inside an epic and one
// outside it keep their publication target and role, scopes and reservations, picks and queue, collision inputs,
// acceptance counters, child counts and Run offers. A Task id never satisfies acceptance, and an edge from an issue to
// a task is reported rather than hidden. Pure functions on kata's shapes: no process, no clock.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHandoff, handoffPlan, snapshot } from "../../../src/issues/handoff.ts";
import { clashKey } from "../../../src/loop/admission.ts";
import { queue } from "../../../src/loop/next.ts";
import { membership } from "../../../src/loop/scopes.ts";
import { epicState } from "../../../src/publish/epic.ts";
import { issueChain, resolvePlan } from "../../../src/publish/plan.ts";
import { publicationOf } from "../../../src/publish/publication.ts";
import { issuesKey, issueTree } from "../../../src/tower/issues.ts";
import { towerView } from "../../../src/tower/tower-view.ts";
import { task } from "../../support/kind-fixtures.js";

const sha = "a".repeat(40), NOW = 1_800_000_000_000;
const EPIC = { "publication.integration": "epic" };
// kata list rows: an epic with a live issue (in) under it, and a live issue outside any epic (solo), each with a criterion
const row = (id, parent, over = {}) => ({ short_id: id, title: `Record ${id}`, status: "open", owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z",
	labels: [], parent: parent ? { short_id: parent, status: "open" } : null, metadata: { "intake.done": "done", "work.status": "ready" }, ...over });
const counts = (open) => ({ child_counts: { open, total: open } });
const before = [
	row("ep", null, { metadata: { "intake.done": "done", "work.status": "ready", ...EPIC }, ...counts(1) }),
	row("in", "ep", { metadata: { "intake.done": "done", "work.status": "ready", "work.branch": "rh/in" }, ...counts(1) }),
	row("inc", "in", { labels: ["acceptance"] }),
	row("solo", null, { metadata: { "intake.done": "done", "work.status": "ready", "work.branch": "rh/solo" }, ...counts(1) }),
	row("soloc", "solo", { labels: ["acceptance"] }),
];
// the same project once each live issue has its first Task (kata's child counts now count it too)
const after = [
	...before.map((r) => (r.short_id === "in" || r.short_id === "solo" ? { ...r, ...counts(2) } : r)),
	row("t1", "in", { labels: ["task"], metadata: task }),
	row("t2", "solo", { labels: ["task"], metadata: { ...task, "roundhouse.role": "evaluator" } }),
];
// kata show <ref> --json from the list: its issue, its children (with their parent, as kata gives them) and its parent link
const shows = (list) => async (ref) => {
	const issue = list.find((r) => r.short_id === ref);
	return { issue, labels: issue.labels.map((label) => ({ label })), comments: [], children: list.filter((r) => r.parent?.short_id === ref),
		links: issue.parent ? [{ type: "parent", from: { short_id: ref }, to: { short_id: issue.parent.short_id } }] : [] };
};
const both = async (f) => [await f(before), await f(after)];

test("publication: neither live issue's target, role or plan changes, under issue or epic project defaults", async () => {
	for (const defaults of [{ integration: "issue", publish: "merge", autoMerge: false, push: true }, { integration: "epic", publish: "merge", autoMerge: false, push: true }]) {
		for (const id of ["in", "solo", "ep"]) {
			const [was, now] = await both(async (list) => [resolvePlan(defaults, await issueChain(shows(list), id)), publicationOf(defaults, list, () => null, id)]);
			expect([id, now[0]]).toEqual([id, was[0]]);
			expect([id, now[1].role, now[1].path, now[1].line, now[1].editor.parent]).toEqual([id, was[1].role, was[1].path, was[1].line, was[1].editor.parent]);
		}
	}
	// the one the first Task would have turned into an epic root: solo under epic defaults lands by itself
	const solo = resolvePlan({ integration: "epic" }, await issueChain(shows(after), "solo"));
	expect(solo.plan).toMatchObject({ integration: "issue", base: "main" });
	expect(solo.plan.root).toBeUndefined();
	expect(resolvePlan({}, await issueChain(shows(after), "in")).plan).toMatchObject({ integration: "epic", epic: "ep", base: "epic/ep" });
});

test("scopes: the epic's Run reserves and builds the same members, and its publication waits on the same descendants", async () => {
	const [was, now] = await both(async (list) => { const m = await membership(shows(list), "ep"); return [[...m.all.keys()], m.work]; });
	expect(now).toEqual(was);
	expect(now).toEqual([["in"], ["in"]]);
	const statusDir = mkdtempSync(join(tmpdir(), "rh-first-task-"));
	try {
		const plan = { integration: "epic", publish: "merge", autoMerge: false, base: "main", epic: "ep", root: true, branch: "epic/ep", epicBase: sha };
		const state = (list) => epicState({ id: "ep", plan, statusDir, show: shows(list), git: async () => ({ code: 0, out: "" }), tip: sha });
		const [e0, e1] = await both(async (list) => { const s = await state(list); return [s.open, s.members]; });
		expect(e1).toEqual(e0);
		expect(e1).toEqual([["in"], ["in"]]);
	} finally { rmSync(statusDir, { recursive: true, force: true }); }
});

test("readiness and collisions: the same picks and queue, and the clash judge's inputs keep their key", async () => {
	const [q0, q1] = await both((list) => queue(list, list, { today: "2026-12-17" }));
	expect(q1.ready).toEqual(q0.ready);
	expect(q1.ready.map((p) => p.id)).toEqual(["ep", "in", "solo"]);
	const [k0, k1] = await both(async (list) => clashKey({ shown: await shows(list)("in"), files: [] }, { shown: await shows(list)("solo"), files: [] }, null));
	expect(k1).toBe(k0);
});

test("acceptance: a Task neither moves the counters nor satisfies acceptance; the evaluator still needs only the criterion", async () => {
	const held = async (list, status) => { const s = await shows(list)("in"); return { ...s, issue: { ...s.issue, metadata: { ...s.issue.metadata, "work.status": status } } }; };
	const [h0, h1] = await both(async (list) => buildHandoff(snapshot(await held(list, "building"), "old"), snapshot({ ...(await held(list, "building")), children: (await held(list, "building")).children.map((c) => ({ ...c, status: "closed" })) }, sha)).acceptance);
	expect(h1).toEqual(h0);
	expect(h1).toEqual({ changed: [{ id: "inc", from: "open", to: "closed" }], closed: 1, total: 1 });
	const input = { commit: sha, evidence: ["bun test"], blocker: null, message: "done" };
	const env = async (status) => ({ shown: await held(after, status), commit: sha, head: sha, exists: () => true });
	expect(handoffPlan("generator", "in", { ...input, acceptance: ["t1"] }, await env("building")).error).toContain("acceptance t1 is a task of in, not an acceptance criterion: it can't satisfy acceptance");
	expect(handoffPlan("evaluator", "in", { ...input, acceptance: ["t1"], verdict: "pass" }, await env("reviewing")).error).toContain("a passing evaluator must list every active acceptance criterion; missing: inc");
	expect(handoffPlan("evaluator", "in", { ...input, acceptance: ["inc"], verdict: "pass" }, await env("reviewing")).writes).toBeDefined();
});

test("tower: child counts and Run offers stay about deliverables", async () => {
	const QUEUE = { ready: [{ id: "in", role: "generator" }, { id: "solo", role: "generator" }], notReady: [] };
	const s = { running: false, slots: null, run: null, main: { status: "ok" }, pending: [], recent: [], active: [], runs: [], endedRuns: [], merging: null, config: { effective: {} } };
	const view = (list) => {
		const issues = issueTree(list, [], QUEUE, NOW);
		const v = towerView([{ dir: "/r/p", name: "p", listed: true, last: null, error: null, waiting: [], feed: [], status: s, issues }], NOW, {}, {});
		const runs = v.shellIssues[issuesKey("/r/p")].runs;
		return [Object.fromEntries(issues.filter((r) => ["ep", "in", "solo"].includes(r.id)).map((r) => [r.id, r.children])), Object.fromEntries(["ep", "in", "solo"].map((id) => [id, runs.offers[id]]))];
	};
	const [v0, v1] = await both(view);
	expect(v1).toEqual(v0);
	expect(v1[1].solo).toEqual({ kind: "issue", open: 1, ready: 1, waiting: 0, external: [] });
	expect(v1[1].in).toEqual({ kind: "issue", open: 1, ready: 1, waiting: 0, external: [] });
});

test("an issue blocked by a task waits, its reason naming the invalid edge; an issue blocker reads as before", () => {
	const list = [...after, row("dep", null, { metadata: { "intake.done": "done", "work.status": "ready" }, blocked_by: [{ short_id: "t1", status: "open" }, { short_id: "solo", status: "open" }] })];
	const ready = list.filter((r) => r.short_id !== "dep");
	expect(queue(ready, list, { today: "2026-12-17" }).notReady.find((n) => n.id === "dep").why)
		.toBe("blocked by t1 (a task: an issue waits only on issues, so remove that link), solo");
});
