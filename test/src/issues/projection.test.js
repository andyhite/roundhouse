// The shared plan and verification projection (src/issues/projection.ts) and its CLI reads (roundhouse issue <id> plans
// --json, a child's direct lookup), on the docs' example as the real writers leave it (test/support/plan-fixtures.js): both
// roles' plans by round, delegates, Criteria with their findings, the manifest current then stale, past attempts and live
// presence from the loop's records, with no live harness. And the tower's lists and totals stay about deliverables.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attemptsOf, main } from "../../../src/issues/issue.ts";
import { plansView } from "../../../src/issues/projection.ts";
import { normalizeShow } from "../../../src/issues/status.ts";
import { MANIFEST_KEY } from "../../../src/issues/verification.ts";
import { BOARD } from "../../../src/config/load.ts";
import { issueTree, issueView } from "../../../src/tower/issues.ts";
import { identify } from "../../support/identity.js";
import { logged, planScenario, SHA2 } from "../../support/plan-fixtures.js";

const show = async (w, id = "a1") => normalizeShow(await w.kata("show", id));
const ids = (tasks) => tasks.map((t) => t.id);

test("the projection: each role's plan by round, its lead and delegates, findings by round and the current pass", async () => {
	const { w, tasks: t } = await planScenario();
	const v = plansView(await show(w), { history: attemptsOf(logged, []).attempts });
	expect(v.issue).toMatchObject({ id: "a1", kind: "issue", state: "open", title: "Support passwordless login" });
	expect(v.presence).toEqual({ owner: "evaluator", run: "e2", live: [] });
	// the generator's one lineage carries every Task across the rejection; it no longer leads
	const g = v.plans.generator;
	expect([g.lead, g.record.writer]).toEqual([false, "g2"]);
	expect(g.rounds.map((r) => [r.lineage, r.current, ids(r.tasks), r.counts.completed])).toEqual([[1, true, [t.store, t.redeem, t.race, t.atomic], 4]]);
	expect(g.delegates).toEqual([{ task: t.race, title: "Concurrency tests", worker: "delegate-1", attempt: "g1", state: "completed", lineage: 1 },
		{ task: t.atomic, title: "Atomic redemption", worker: "delegate-2", attempt: "g2", state: "completed", lineage: 1 }]);
	expect(g.rounds[0].tasks.find((x) => x.id === t.redeem).criteria.map((c) => c.id)).toEqual(["c1", "c2"]);
	// each review round its own, the earlier one kept
	const e = v.plans.evaluator;
	expect([e.lead, e.record.lineage]).toEqual([true, 2]);
	expect(e.rounds.map((r) => [r.lineage, r.current, ids(r.tasks)])).toEqual([[1, false, [t.repro]], [2, true, [t.retest]]]);
	// Criteria and their findings: c2 failed in round 1, passed in round 2; nothing stale
	expect(v.requirements.criteria.map((c) => [c.id, c.state])).toEqual([["c1", "active"], ["c2", "active"]]);
	const c2 = v.findings.owners.find((o) => o.id === "c2");
	expect(c2.rounds.map((r) => [r.round, r.attempt, r.result, r.stale])).toEqual([[1, "e1", "failed", false], [2, "e2", "passed", false]]);
	expect(v.findings.owners.find((o) => o.kind === "issue").rounds.map((r) => r.evidence)).toEqual([[{ kind: "command", command: "bun test auth", exit: 0 }]]);
	expect(v.verification).toMatchObject({ state: "current", problems: [], archived: [], manifest: { candidate: SHA2, attempt: "e2", round: 2 } });
	// past attempts, newest first
	expect(v.history.map((a) => [a.run, a.label, a.outcome])).toEqual([["e2", "Review", "Approved"], ["g2", "Revision", "Sent for review"], ["e1", "Review", "Changes requested"], ["g1", "Implementation", "Sent for review"]]);
	expect(v.problems).toEqual([]);
});

test("verification: an edited Criterion makes the pass stale; a missing or unreadable manifest says so; unread records are unknown", async () => {
	const { w } = await planScenario();
	w.issues.c2.title = "A redeemed link never signs anyone in again";
	const v = plansView(await show(w));
	expect(v.verification.state).toBe("stale");
	expect(v.verification.problems.join(" ")).toContain("c2");
	expect(v.findings.owners.find((o) => o.id === "c2").rounds.map((r) => r.stale)).toEqual([true, true]);
	expect([v.history, v.presence.live]).toEqual([null, null]);
	w.issues.a1.metadata[MANIFEST_KEY] = "{torn";
	expect((plansView(await show(w))).verification).toMatchObject({ state: "unreadable", manifest: null });
	delete w.issues.a1.metadata[MANIFEST_KEY];
	expect((plansView(await show(w))).verification).toMatchObject({ state: "none", manifest: null, problems: [] });
});

describe("roundhouse issue <id> plans --json and a child's --json", () => {
	// the CLI on the scenario's kata, with the loop's records in a temp state dir: no loop, no session
	const cli = async (w, argv, { records = true, running = [] } = {}) => {
		const home = mkdtempSync(join(tmpdir(), "rh-plans-")), env = { HOME: home, XDG_STATE_HOME: join(home, "xdg") };
		if (records) {
			mkdirSync(join(home, ".git"));
			const dir = identify(home, env);
			mkdirSync(join(dir, "runs"), { recursive: true });
			writeFileSync(join(dir, "log.jsonl"), logged.map((r) => JSON.stringify(r)).join("\n"));
			for (const r of running) writeFileSync(join(dir, "runs", `${r.runId}.json`), JSON.stringify(r));
		}
		const out = [], err = [];
		const run = async (cmd) => {
			if (cmd[0] === "git") return records ? { code: 0, out: cmd[1] === "ls-files" ? "" : `${join(home, ".git")}\n`, err: "" } : { code: 1, out: "", err: "no git" };
			if (cmd[1] === "docbank" && cmd[3] === "ls") return { code: 0, out: JSON.stringify({ attachments: {} }), err: "" };
			try { return { code: 0, out: JSON.stringify(await w.kata(...cmd.slice(1))), err: "" }; } catch (e) { return { code: e.status, out: "", err: e.message }; }
		};
		const code = await main({ argv: ["issue", ...argv], env, run, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
		return { code, out: out.length ? JSON.parse(out.join("")) : null, err: err.join("\n") };
	};

	test("issue <id> plans --json reads plans, Tasks, Criteria, findings, delegates, past rounds and live presence from kata and the loop's records", async () => {
		const { w, tasks: t } = await planScenario();
		const r = await cli(w, ["a1", "plans", "--json"], { running: [{ runId: "e3", id: "a1", role: "evaluator", state: "running", start: Date.parse("2026-12-17T11:00:00Z") }] });
		expect([r.code, r.err]).toEqual([0, ""]);
		expect(r.out.presence).toEqual({ owner: "evaluator", run: "e2", live: [{ run: "e3", role: "evaluator", since: "2026-12-17T11:00:00.000Z" }] });
		expect(r.out.history.map((a) => a.run)).toEqual(["e3", "e2", "g2", "e1", "g1"]);
		expect(r.out.plans.generator.delegates.map((d) => d.task)).toEqual([t.race, t.atomic]);
		expect(r.out.plans.evaluator.rounds.map((x) => x.lineage)).toEqual([1, 2]);
		expect(r.out.verification.state).toBe("current");
		expect(r.out.focus).toBeNull();
		// the same read with no loop records at all: everything kata holds, history unknown
		const bare = await cli(w, ["a1", "plans", "--json"], { records: false });
		expect([bare.code, bare.out.history, bare.out.presence.live, bare.out.plans.generator.rounds[0].tasks.length]).toEqual([0, null, null, 4]);
		expect((await cli(w, ["zz", "plans", "--json"], { records: false }))).toMatchObject({ code: 1, out: null });
		expect((await cli(w, ["a1", "plans"], { records: false })).code).toBe(2);
	});

	test("a direct lookup of a Task or Criterion keeps its parent's context", async () => {
		const { w, tasks: t } = await planScenario();
		const task = await cli(w, [t.atomic, "plans", "--json"], { records: false });
		expect(task.out.issue.id).toBe("a1");
		expect(task.out.focus).toMatchObject({ id: t.atomic, kind: "task", task: { title: "Atomic redemption", worker: "delegate-2", role: "generator" }, criterion: null });
		const crit = await cli(w, ["c2", "--json"], { records: false });
		expect(crit.out).toMatchObject({ id: "c2", kind: "criterion", parent: { id: "a1", title: "Support passwordless login" } });
		expect(crit.out.context).toMatchObject({ id: "c2", kind: "criterion", criterion: { state: "active" }, task: null });
		expect(crit.out.context.findings.rounds.map((x) => x.result)).toEqual(["failed", "passed"]);
		const step = await cli(w, [t.repro, "--json"], { records: false });
		expect(step.out).toMatchObject({ kind: "task", context: { kind: "task", task: { role: "evaluator", lineage: 1 } } });
		// an issue is no child: no context
		expect((await cli(w, ["a1", "--json"], { records: false })).out).toMatchObject({ kind: "issue", context: null });
	});
});

test("lists and totals: Tasks are no rows, and neither Tasks nor Criteria count among a parent's or an epic's children", async () => {
	const { w } = await planScenario();
	// kata list rows as kata gives them: an epic over a1, a1's child_counts counting all eight of its children
	const rows = Object.values(w.issues).map((i) => ({ ...i, parent: i.parent ? { short_id: i.parent, status: "open" } : { short_id: "ep", status: "open" }, created_at: "2026-12-01T00:00:00Z" }));
	const a1 = rows.find((r) => r.short_id === "a1");
	Object.assign(a1, { metadata: { ...a1.metadata, "work.status": "approved" }, child_counts: { open: 2, total: 8 } });
	const list = [{ short_id: "ep", title: "Auth", status: "open", labels: [], metadata: { "work.status": "ready" }, child_counts: { open: 1, total: 1 }, created_at: "2026-12-01T00:00:00Z" }, ...rows];
	const tree = issueTree(list.filter((r) => r.status !== "closed"), list.filter((r) => r.status === "closed"), { ready: [], notReady: [] }, Date.parse("2026-12-17T12:00:00Z"));
	expect(tree.map((r) => r.id)).toEqual(["ep", "a1", "c1", "c2"]);
	expect(Object.fromEntries(tree.filter((r) => r.id === "ep" || r.id === "a1").map((r) => [r.id, r.children]))).toEqual({ ep: { open: 1, closed: 0 }, a1: { open: 0, closed: 0 } });
	const view = issueView("/r/p", tree, null, () => null, BOARD, Date.parse("2026-12-17T12:00:00Z"));
	expect(view.rows.find((r) => r.issue === "a1").children).toBeUndefined();
	expect(view.board.flatMap((c) => c.cards.map((k) => view.rows[k.at - 1].issue)).sort()).toEqual(["a1", "ep"]);
	expect(view.graph.levels.flatMap((l) => l.cards.map((k) => view.rows[k.at - 1].issue)).sort()).toEqual(["a1", "ep"]);
});
