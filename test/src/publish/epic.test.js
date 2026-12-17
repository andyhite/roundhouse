// Epic integration through roundhouse merge (src/publish/merge.js, src/publish/plan.js, src/publish/epic.js), in-process on
// the merge harness's fake git, lock, verify, push and GitHub (test/support/merge-harness.js): an epic's issues integrate
// into its branch, checked there, and main moves only when the epic itself publishes, once.
import { expect } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { concurrent as test } from "../../support/loop-fixture.js";
import { mergeWorld } from "../../support/merge-harness.js";
import { bothPlatforms } from "../../support/verify-harness.js";
import { problemKey } from "../../../src/publish/epic.js";

const decision = bothPlatforms(test);
const answer = (code = 0, out = "", err = "") => ({ code, out, err, signal: null, timedOut: false });
// A merge's refusal as it says it: SHA the integrated commit, TIP the epic's tip, KEY the problem's key (kind, of c1's record).
const said = (why, w, tip, kind) => why.replaceAll("SHA", w.sha.slice(0, 12)).replaceAll("TIP", tip.slice(0, 12)).replaceAll("KEY", problemKey({ epic: "E", branch: "epic/E", tip, kind, record: w.sha, issue: "c1" }));
const stamp = (w) => new Date(w.clock.now()).toISOString().replace(/\.\d+Z$/, "Z");
const plan = (w, id) => JSON.parse(readFileSync(join(w.common, "roundhouse/plans", `${id}.json`), "utf8"));

// main's config, then an epic E (publication.* choices epic) over c1, whose branch feat (w.sha, one commit past main) is
// approved. issues[id]: { meta, parent, status, closed_reason }; kata lists, shows (with parent link and children) and
// takes comments. A remote origin; GitHub when github is given.
const epicWorld = ({ config = {}, epic = {}, github = null } = {}) => {
	const w = mergeWorld({ config: { check: "scripts/check", ...config } });
	w.addRemote("origin");
	const g = github ? w.github(github) : null;
	const issues = {
		E: { meta: { "publication.integration": "epic", ...epic }, parent: null, status: "open" },
		c1: { meta: { "work.branch": "feat", "work.status": "approved" }, parent: "E", status: "open" },
	};
	const row = (id) => ({ short_id: id, title: `Issue ${id}`, body: "", labels: [], status: issues[id].status, closed_reason: issues[id].closed_reason ?? null, metadata: issues[id].meta });
	w.kata = (args) => {
		if (args.join(" ") === "list --limit 0 --json") return answer(0, JSON.stringify(Object.keys(issues).map(row)));
		if (args[0] === "comment") return answer(0);
		const id = args[1];
		if (args[0] === "show" && args[2] === "--json" && issues[id]) {
			const links = issues[id].parent ? [{ type: "parent", from: { short_id: id }, to: { short_id: issues[id].parent } }] : [];
			return answer(0, JSON.stringify({ issue: row(id), links, children: Object.keys(issues).filter((k) => issues[k].parent === id).map(row) }));
		}
		return answer(2, "", `unexpected kata ${args.join(" ")}`);
	};
	// another issue under parent, its branch one commit past `from` in a worktree of its own
	w.sibling = (id, branch, from, parent = "E") => {
		w.refs.set(branch, from);
		const wt = w.worktree(join(w.root, "..", `wt-${branch}`), branch);
		const sha = w.commit(branch);
		issues[id] = { meta: { "work.branch": branch, "work.status": "approved" }, parent, status: "open" };
		return { sha, wt };
	};
	// c1 integrated and closed, E's branch checked out in its own worktree as the loop makes it, E approved on it
	w.integrated = async () => {
		const m = await w.publish(["feat", "--verified", w.sha]);
		expect(m.code).toBe(0);
		Object.assign(issues.c1, { status: "closed", closed_reason: "done" });
		w.epicWt = w.worktree(join(w.root, "..", "wt-E"), plan(w, "E").branch);
		Object.assign(issues.E.meta, { "work.branch": plan(w, "E").branch, "work.status": "approved" });
		return w.refs.get(plan(w, "E").branch);
	};
	return { w, g, issues };
};

decision("an epic's issue is checked on and integrated into the epic's branch, made at main's tip as its plan was frozen; main never moves, nothing is pushed, and the integration is recorded apart from any publication", async () => {
	const { w } = epicWorld(), main = w.refs.get("main");
	const m = await w.publish(["feat", "--verified", w.sha]);
	expect([m.code, m.stdout]).toEqual([0, `Integrated feat at ${w.sha} into epic/E, epic E's branch; main untouched at ${main.slice(0, 12)}.\n`]);
	expect([w.refs.get("main"), w.refs.get("epic/E"), w.pushes, w.checks.map((c) => c.cwd)]).toEqual([main, w.sha, [], [w.wt.path]]);
	expect(w.checks[0].argv).toEqual(["verify", "--main", "--for", "merge feat"]); // main's check, never the branch's
	expect(w.integ(w.sha)).toEqual({ sha: w.sha, branch: "feat", at: stamp(w), remote: "origin", target: "epic/E", epic: "E", issue: "c1", main, onto: main, push: "integrated" });
	expect(existsSync(join(w.common, "roundhouse/published", `${w.sha}.json`))).toBe(false);
	expect(plan(w, "E")).toMatchObject({ integration: "epic", publish: "merge", autoMerge: false, root: true, epic: "E", branch: "epic/E", epicBase: main, created: true, base: "main" });
	expect(plan(w, "c1")).toMatchObject({ integration: "epic", publish: "merge", epic: "E", base: "epic/E" });
	expect((await w.json("history")).length).toBe(0);
	// run again: the epic's branch has it, and its record stays as it was
	const again = await w.publish(["feat", "--verified", w.sha]);
	expect([again.code, again.stdout, w.checks.length, w.integ(w.sha).onto]).toEqual([0, `Already integrated: epic/E contains ${w.sha}. Nothing to check or merge.\n`, 1, main]);
	// an issue whose work the epic already has gets the record it never wrote, so the epic can still prove it once its branch is gone
	rmSync(join(w.common, "roundhouse/integrated", `${w.sha}.json`));
	expect((await w.publish(["feat", "--verified", w.sha])).code).toBe(0);
	expect(w.integ(w.sha)).toEqual({ sha: w.sha, branch: "feat", at: stamp(w), target: "epic/E", epic: "E", issue: "c1", main, push: "integrated" });
});

decision("two siblings verified on the same epic tip: the second waits, is rebased onto the tip the first left and checked there; only the epic's branch advances", async () => {
	const { w } = epicWorld(), main = w.refs.get("main");
	const two = w.sibling("c2", "feat2", main);
	w.onCheck = () => {}; // the first check runs until the test ends it
	const m1 = w.merge(["feat", "--verified", w.sha]);
	await w.until("the first check", () => w.checks.length === 1);
	const m2 = w.merge(["feat2", "--verified", two.sha]);
	await w.until("the second to wait", () => m2.stdout.includes("Waiting up to"));
	expect(existsSync(join(w.common, "roundhouse/merge-queue", `${m2.pid}.json`))).toBe(false); // no train of main's may take it
	w.onCheck = (c) => c.exit(0);
	w.checks[0].exit(0);
	await w.ended(m1);
	await w.ended(m2);
	const tip = w.refs.get("epic/E");
	expect([m1.code, m2.code, w.checks.length]).toEqual([0, 0, 2]);
	expect(m2.stdout).toContain(`Integrated feat2 at ${tip} into epic/E, epic E's branch (rebased from ${two.sha}); main untouched`);
	expect([w.carries(tip, w.sha), w.carries(tip, two.sha), w.refs.get("feat2"), w.refs.get("main"), w.pushes]).toEqual([true, true, tip, main, []]);
	expect(w.checks[1].cwd).toBe(join(w.common, `roundhouse/train-${m2.pid}`)); // checked at the rebased commit, not its own
});

decision("a branch of the epic's name roundhouse didn't make is someone else's: the plan is refused, the branch keeps its sha; publication.branch names another", async () => {
	const { w, issues } = epicWorld(), theirs = w.commit("theirs");
	w.refs.set("epic/E", theirs);
	const m = await w.publish(["feat", "--verified", w.sha]);
	expect([m.code, m.stdout]).toEqual([1, "Stopping: c1's publication plan: epic E's branch epic/E already exists and roundhouse didn't make it; it is left exactly as it is. Set E's publication.branch to a new name, or delete that branch yourself; main untouched.\n"]);
	expect([w.refs.get("epic/E"), w.checks, existsSync(join(w.common, "roundhouse/plans/E.json"))]).toEqual([theirs, [], false]);

	issues.E.meta["publication.branch"] = "feature/WEB-142-account-recovery";
	expect((await w.publish(["feat", "--verified", w.sha])).code).toBe(0);
	expect([w.refs.get("feature/WEB-142-account-recovery"), w.refs.get("epic/E")]).toEqual([w.sha, theirs]);
});

decision("no issue under an epic may bypass it: a choice of its own that differs, or an inner epic that already started its own branch, is refused before anything runs; a compatible nested epic integrates into the outermost", async () => {
	for (const [meta, why] of [
		[{ "publication.integration": "issue" }, 'c1\'s publication.integration "issue" conflicts with epic E\'s "epic": an epic\'s issues integrate into its branch and publish with it'],
		[{ "publication.publish": "merge-request" }, 'c1\'s publication.publish "merge-request" conflicts with epic E\'s "merge": an epic\'s issues integrate into its branch and publish with it'],
		[{ "publication.branch": "mine" }, "c1's publication.branch \"mine\" conflicts with epic E's branch epic/E"],
	]) {
		const { w, issues } = epicWorld(), main = w.refs.get("main");
		Object.assign(issues.c1.meta, meta);
		const m = await w.publish(["feat", "--verified", w.sha]);
		expect([m.code, m.stdout]).toEqual([1, `Stopping: c1's publication plan: ${why}; main untouched.\n`]);
		expect([w.checks, w.refs.get("main"), w.refs.has("epic/E")]).toEqual([[], main, false]);
	}
	// B (an epic itself, agreeing with E) between c1 and E: c1 integrates into the outermost, E's
	const { w, issues } = epicWorld();
	issues.B = { meta: { "publication.integration": "epic" }, parent: "E", status: "open" };
	issues.c1.parent = "B";
	expect((await w.publish(["feat", "--verified", w.sha])).code).toBe(0);
	expect([w.refs.get("epic/E"), w.refs.has("epic/B"), plan(w, "c1").epic]).toEqual([w.sha, false, "E"]);
	// B had already started as an epic of its own when E became one around it: refused, B's target stays
	const { w: n, issues: ni } = epicWorld();
	ni.E.meta = {};
	ni.B = { meta: { "publication.integration": "epic" }, parent: "E", status: "open" };
	ni.c1.parent = "B";
	expect((await n.publish(["feat", "--verified", n.sha])).code).toBe(0);
	expect(n.refs.get("epic/B")).toBe(n.sha);
	ni.E.meta = { "publication.integration": "epic" };
	const c3 = n.sibling("c3", "feat3", n.refs.get("epic/B"), "B");
	const m = await n.publish(["feat3", "--verified", c3.sha]);
	expect([m.code, m.stdout]).toEqual([1, "Stopping: c3's publication plan: B already integrates its own epic branch epic/B, so E (an epic around it) can't take it over: an epic's target is fixed once it starts; main untouched.\n"]);
	expect([n.refs.has("epic/E"), n.refs.get("epic/B")]).toEqual([false, n.sha]);
});

decision("a check that fails leaves the epic's branch where it was: nothing integrated or recorded, main untouched", async () => {
	const { w } = epicWorld(), main = w.refs.get("main");
	w.onCheck = (c) => c.exit(1);
	const m = await w.publish(["feat", "--verified", w.sha]);
	expect(m.code).toBe(1);
	expect(m.stdout).toContain("Stopping: the check failed or didn't run");
	expect([w.refs.get("epic/E"), w.refs.get("main"), existsSync(join(w.common, "roundhouse/integrated", `${w.sha}.json`))]).toEqual([main, main, false]);
});

decision("an issue moved out of its epic after its plan was frozen is never integrated: refused before the check, or after it when it leaves during the check; the epic's branch and main stay put", async () => {
	const { w, issues } = epicWorld(), main = w.refs.get("main");
	w.onCheck = (c) => c.exit(1); // a first try freezes c1's plan into E
	expect((await w.publish(["feat", "--verified", w.sha])).code).toBe(1);
	expect(plan(w, "c1")).toMatchObject({ integration: "epic", epic: "E", base: "epic/E" });
	w.onCheck = (c) => c.exit(0);
	issues.c1.parent = null;
	const m = await w.publish(["feat", "--verified", w.sha]);
	expect([m.code, w.checks.length]).toEqual([1, 1]);
	expect(m.stdout).toBe("Stopping: c1 is no longer under epic E: integrating it into epic/E would publish it outside that epic. Nothing integrated; epic/E untouched. Move it back under E, or settle its branch feat by hand.\n");
	// back under E, then moved out while its check runs: the check passes, and still nothing moves
	issues.c1.parent = "E";
	w.onCheck = (c) => { issues.c1.parent = null; c.exit(0); };
	const late = await w.publish(["feat", "--verified", w.sha]);
	expect([late.code, w.checks.length]).toEqual([1, 2]);
	expect(late.stdout).toContain("Stopping: c1 is no longer under epic E");
	expect([w.refs.get("epic/E"), w.refs.get("main"), w.pushes, existsSync(join(w.common, "roundhouse/integrated", `${w.sha}.json`))]).toEqual([main, main, [], false]);
});

decision('epic + merge: once every issue is closed and integrated, the assembled epic is checked and main fast-forwards to it once; a rerun after the remote took it but before it was recorded publishes nothing more', async () => {
	const { w } = epicWorld();
	const tip = await w.integrated();
	const before = w.refs.get("main"), m = await w.publish(["epic/E", "--verified", tip]);
	expect([m.code, m.stdout]).toEqual([0, `Updating ${before.slice(0, 7)}..${tip.slice(0, 7)}\nFast-forward\nPublished epic/E at ${tip} to main.\nPUSHED: ${tip}\n`]);
	expect([w.refs.get("main"), w.remotes.get("origin").main, w.checks.at(-1).cwd, w.checks.length]).toEqual([tip, tip, w.epicWt.path, 2]);
	expect(w.pub(tip)).toMatchObject({ sha: tip, branch: "epic/E", epic: "E", push: "pushed" });
	// the record never got written: run again, nothing is checked or pushed again
	rmSync(join(w.common, "roundhouse/published", `${tip}.json`));
	const again = await w.publish(["epic/E", "--verified", tip]);
	expect([again.code, again.stdout.split(":")[0], w.checks.length, w.pushes.length, w.pub(tip).push]).toEqual([0, "Already published", 2, 1, "already"]);
});

decision("the epic's membership and outcomes are read again as it publishes: a newly attached open issue, integrated work moved out of the epic, or integrated work closed as not delivered publishes nothing", async () => {
	for (const [change, why, kind] of [
		[(i, w) => w.sibling("c2", "feat2", w.refs.get("epic/E")), "epic E isn't finished: c2 is still open"],
		[(i) => { i.c1.parent = null; }, "epic E can't publish: c1 is no longer under E, but its work integrated into epic/E at SHA is still in epic/E: move c1 back under E, or take its commits out of epic/E; or, to publish epic/E at TIP as it is, accept it: roundhouse reply E --accept KEY", "detached"],
		[(i) => { i.c1.closed_reason = "wontfix"; }, "epic E can't publish: c1 is closed as wontfix, but its work integrated into epic/E at SHA is still in epic/E: reopen c1, or take its commits out of epic/E; or, to publish epic/E at TIP as it is, accept it: roundhouse reply E --accept KEY", "undelivered"],
		// a record whose bounds git can't check: delivered work that can't be proven in the tip holds too
		[(i, w) => writeFileSync(join(w.common, "roundhouse/integrated", `${w.sha}.json`), JSON.stringify({ ...w.integ(w.sha), onto: "e".repeat(40) })), `epic E can't publish: c1 is closed as done, but its work integrated into epic/E at SHA can't be proven to be in epic/E (git can't compare SHA with ${"e".repeat(12)}): fix the record or epic/E, or reopen c1; or, to publish epic/E at TIP as it is, accept it: roundhouse reply E --accept KEY`, "unprovable"],
	]) {
		const { w, issues } = epicWorld(), main = w.refs.get("main");
		const tip = await w.integrated();
		change(issues, w);
		const m = await w.publish(["epic/E", "--verified", tip]);
		expect([m.code, m.stdout]).toEqual([1, `Stopping: ${said(why, w, tip, kind)}; main untouched.\n`]);
		expect([w.refs.get("main"), w.refs.get("epic/E"), w.checks.length, w.pushes]).toEqual([main, tip, 1, []]);
	}
});

decision("the epic's membership and outcomes are read again after its check, just before main moves: an issue attached open, integrated work detached, or kata unreadable during the check publishes nothing and keeps the branch", async () => {
	for (const [change, why, kind] of [
		[(i, w) => w.sibling("c2", "feat2", w.refs.get("epic/E")), "epic E isn't finished: c2 is still open"],
		[(i) => { i.c1.parent = null; }, "epic E can't publish: c1 is no longer under E, but its work integrated into epic/E at SHA is still in epic/E: move c1 back under E, or take its commits out of epic/E; or, to publish epic/E at TIP as it is, accept it: roundhouse reply E --accept KEY", "detached"],
		[(i, w) => { const kata = w.kata; w.kata = (a) => (a[0] === "show" ? answer(1, "", "kata: database is locked") : kata(a)); }, "can't read epic E's issues: kata: database is locked"],
	]) {
		const { w, issues } = epicWorld(), main = w.refs.get("main");
		const tip = await w.integrated();
		w.onCheck = (c) => { change(issues, w); c.exit(0); };
		const m = await w.publish(["epic/E", "--verified", tip]);
		expect([m.code, m.stdout]).toEqual([1, `Stopping: ${said(why, w, tip, kind)}; main untouched.\n`]);
		expect([w.refs.get("main"), w.refs.get("epic/E"), w.checks.length, w.pushes, existsSync(join(w.common, "roundhouse/published", `${tip}.json`))]).toEqual([main, tip, 2, [], false]);
	}
});

decision("an epic behind an ordinary merge waits unlisted, so that merge's train can't land it past the gate; it then runs its own gate, and an issue attached while it waited holds it back", async () => {
	const { w, issues } = epicWorld(), main = w.refs.get("main");
	const tip = await w.integrated();
	const other = w.sibling("x1", "other", main, null); // no epic above it: publishes to main by itself
	w.onCheck = () => {}; // the ordinary check runs until the test ends it
	const m1 = w.merge(["other", "--verified", other.sha]);
	await w.until("the ordinary check", () => w.checks.length === 2);
	const root = w.merge(["epic/E", "--verified", tip]);
	await w.until("the epic to wait", () => root.stdout.includes("Waiting up to"));
	expect(existsSync(join(w.common, "roundhouse/merge-queue", `${root.pid}.json`))).toBe(false);
	w.sibling("c2", "feat2", tip);
	w.onCheck = (c) => c.exit(0);
	w.checks[1].exit(0);
	await w.ended(m1);
	await w.ended(root);
	expect([m1.code, w.refs.get("main"), w.checks.length]).toEqual([0, other.sha, 2]); // the epic was neither stacked nor checked
	expect([root.code, root.stdout.split("\n").at(-2)]).toEqual([1, "Stopping: epic E isn't finished: c2 is still open; main untouched."]);
	expect(w.refs.get("epic/E")).toBe(tip);
	// c2 closed without work: the epic publishes on its own, rebased onto the main the ordinary merge left
	Object.assign(issues.c2, { status: "closed", closed_reason: "done" });
	issues.c2.meta = {};
	const again = await w.publish(["epic/E", "--verified", tip]);
	expect(again.code).toBe(0);
	expect([w.carries(w.refs.get("main"), other.sha), w.carries(w.refs.get("main"), tip), w.checks.length]).toEqual([true, true, 3]);
});

decision("an ordinary merge behind an epic stays out of the epic's train: it lands after, on its own check", async () => {
	const { w } = epicWorld(), main = w.refs.get("main");
	const tip = await w.integrated();
	const other = w.sibling("x1", "other", main, null);
	w.onCheck = () => {};
	const root = w.merge(["epic/E", "--verified", tip]);
	await w.until("the epic's check", () => w.checks.length === 2);
	const m2 = w.merge(["other", "--verified", other.sha]);
	await w.until("the ordinary merge to wait", () => m2.stdout.includes("Waiting up to"));
	w.onCheck = (c) => c.exit(0);
	w.checks[1].exit(0);
	await w.ended(root);
	await w.ended(m2);
	expect([root.code, m2.code, w.checks.length, w.checks[1].argv.at(-1), w.checks[2].argv.at(-1)]).toEqual([0, 0, 3, "merge epic/E", "merge other"]);
	expect([w.carries(w.refs.get("main"), tip), w.carries(w.refs.get("main"), other.sha)]).toEqual([true, true]);
});

decision("an epic whose base main has moved past is rebased onto main, checked there, and lands; its branch follows what landed", async () => {
	const { w } = epicWorld();
	const tip = await w.integrated();
	const moved = w.commit("main");
	const m = await w.publish(["epic/E", "--verified", tip]);
	const landed = w.refs.get("main");
	expect(m.code).toBe(0);
	expect(m.stdout).toContain(`Fast-forward\nPublished epic/E at ${landed} to main (rebased from ${tip}).`);
	expect([w.carries(landed, w.sha), w.carries(landed, moved), w.refs.get("epic/E")]).toEqual([true, true, landed]);
});

decision('epic + merge-request: the issues integrate locally with no pull request; the finished epic is pushed and one request from its branch into main is opened, never merged by roundhouse; main untouched', async () => {
	const { w, g } = epicWorld({ epic: { "publication.publish": "merge-request" }, github: {} }), main = w.refs.get("main");
	const tip = await w.integrated();
	expect(g.calls).toEqual([]);
	const m = await w.publish(["epic/E", "--verified", tip]);
	expect(m.code).toBe(0);
	expect(g.calls.map((a) => a.slice(0, 2).join(" "))).toEqual(["pr list", "pr create", "pr view"]);
	expect(g.prs.map((p) => [p.head, p.base, p.auto])).toEqual([["epic/E", "main", null]]);
	expect([w.remotes.get("origin").branches.get("epic/E"), w.refs.get("main"), w.checks.length]).toEqual([tip, main, 1]);
	expect(w.pub(tip)).toMatchObject({ branch: "epic/E", epic: "E", base: "main", autoMerge: false, push: "submitted", pr: { number: 100 } });
	// submitted again (a loop that stopped before recording it): the same request
	expect((await w.publish(["epic/E", "--verified", tip])).stdout).toStartWith("Reusing pull request #100 for epic/E:");
	expect(g.prs.length).toBe(1);
});

decision("epic + merge-request: an epic's existing request someone set to auto-merge is refused before the epic's branch is pushed, and stays as it was", async () => {
	const { w, g } = epicWorld({ epic: { "publication.publish": "merge-request" }, github: {} }), main = w.refs.get("main");
	const tip = await w.integrated();
	g.prs.push({ number: 9, url: "https://github.com/o/r/pull/9", head: "epic/E", base: "main", title: "E", body: "", state: "OPEN", auto: "rebase", autoBy: "carol" });
	const m = await w.publish(["epic/E", "--verified", tip]);
	expect([m.code, m.stdout]).toEqual([1, "Stopping: pull request #9 (https://github.com/o/r/pull/9) has auto-merge on (rebase, turned on by carol): a push to it could merge without the review this publication asks for; nothing pushed, main untouched. roundhouse never turns another person's auto-merge off: turn it off on #9 (gh pr merge 9 --disable-auto) to keep it for review, or close #9 so roundhouse opens a new request, then run roundhouse merge again.\n"]);
	expect([w.remotes.get("origin").branches.has("epic/E"), g.calls.map((a) => a[1]), g.prs[0].auto, w.refs.get("main"), w.pub(tip).push]).toEqual([false, ["list"], "rebase", main, "requesting"]);
	// auto-merge turned off by its owner: the same request is reused and submitted
	g.prs[0].auto = null;
	const again = await w.publish(["epic/E", "--verified", tip]);
	expect([again.code, w.pub(tip).push, w.pub(tip).pr.number, g.prs.length]).toEqual([0, "submitted", 9, 1]);
});

decision("epic + merge-request: membership is read again after the remote preflight, just before the push: an issue attached meanwhile pushes nothing and opens no request", async () => {
	const { w, g } = epicWorld({ epic: { "publication.publish": "merge-request" }, github: {} }), main = w.refs.get("main");
	const tip = await w.integrated();
	w.remotes.get("origin").onRead = () => w.sibling("c2", "feat2", tip);
	const m = await w.publish(["epic/E", "--verified", tip]);
	expect([m.code, m.stdout]).toEqual([1, "Stopping: epic E isn't finished: c2 is still open; main untouched.\n"]);
	expect([w.remotes.get("origin").branches.has("epic/E"), w.pushes, g.calls.map((a) => a[1]), w.refs.get("main")]).toEqual([false, [], ["list"], main]);
});

decision("epic + merge-request denied, then its integrated issue moved out of the epic: the epic's request record never replaced the issue's integration, so a resubmission refuses", async () => {
	const { w, g, issues } = epicWorld({ epic: { "publication.publish": "merge-request" }, github: {} }), main = w.refs.get("main");
	const tip = await w.integrated();
	expect(tip).toBe(w.sha); // the epic's tip is the issue's own commit: both records name the same SHA
	expect((await w.publish(["epic/E", "--verified", tip])).code).toBe(0);
	// the request is closed unmerged (src/publish/pulls.js rewrites its record returned); a person detaches c1 from E
	const f = join(w.common, "roundhouse/published", `${tip}.json`);
	writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), push: "returned" }));
	issues.c1.parent = null;
	const again = await w.publish(["epic/E", "--verified", tip]);
	expect([again.code, again.stdout]).toEqual([1, `Stopping: ${said("epic E can't publish: c1 is no longer under E, but its work integrated into epic/E at TIP is still in epic/E: move c1 back under E, or take its commits out of epic/E; or, to publish epic/E at TIP as it is, accept it: roundhouse reply E --accept KEY", w, tip, "detached")}; main untouched.\n`]);
	expect([w.integ(tip).push, g.prs.length, w.refs.get("main"), w.refs.get("epic/E")]).toEqual(["integrated", 1, main, tip]);
});

decision("per-issue integration is unchanged: an issue with no epic above it publishes to main by itself", async () => {
	const { w, issues } = epicWorld();
	issues.E.meta = {};
	const m = await w.publish(["feat", "--verified", w.sha]);
	expect([m.code, w.refs.get("main"), w.refs.has("epic/E"), plan(w, "c1").integration]).toEqual([0, w.sha, false, "issue"]);
});
