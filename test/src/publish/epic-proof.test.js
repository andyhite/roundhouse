// What epicState (src/publish/epic.js) proves about an epic's tip, on real git in a temp repo: the records' commits against
// the tip, a rebased epic by patch-equivalence, and what it can't prove (a damaged record, a done issue with no record
// and no branch) held for a person until fixed or accepted. Real git because git's ancestry and patch-ids are the point;
// kata is an in-memory tree.
import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { epicState } from "../../../src/publish/epic.js";
import { main as replyMain } from "../../../src/issues/reply.js";
import { scratchDir } from "../../support/loop-fixture.js";

const sh = (cwd, ...args) => {
	const r = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
	return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString() };
};

// main at m0; epic/E made there; c1 and c2 each integrated (a commit on epic/E, its record), closed done, their branches
// deleted, as after the loop cleaned up.
function world() {
	const root = scratchDir("roundhouse-epic-proof-"), statusDir = join(root, ".git", "roundhouse");
	const git = (...a) => { const r = sh(root, ...a); if (r.code) throw new Error(`git ${a.join(" ")}: ${r.err}`); return r.out; };
	git("init", "-q", "-b", "main");
	const commit = (file, text = file) => { writeFileSync(join(root, file), `${text}\n`); git("add", file); git("commit", "-q", "-m", file); return git("rev-parse", "HEAD"); };
	const m0 = commit("base");
	git("checkout", "-q", "-b", "epic/E");
	mkdirSync(join(statusDir, "integrated"), { recursive: true });
	const issues = { c1: { parent: "E", status: "closed", closed_reason: "done", metadata: { "work.branch": "b1" } }, c2: { parent: "E", status: "closed", closed_reason: "done", metadata: { "work.branch": "b2" } } };
	const record = (sha, issue, onto) => writeFileSync(join(statusDir, "integrated", `${sha}.json`), JSON.stringify({ sha, branch: issues[issue]?.metadata["work.branch"] ?? "x", target: "epic/E", onto, epic: "E", issue, main: m0, push: "integrated" }));
	const s1 = commit("one"); record(s1, "c1", m0);
	const s2 = commit("two"); record(s2, "c2", s1);
	git("checkout", "-q", "main");
	const plan = { integration: "epic", root: true, epic: "E", branch: "epic/E", epicBase: m0 };
	const row = (id) => ({ short_id: id, labels: [], status: issues[id].status, closed_reason: issues[id].closed_reason ?? null, metadata: issues[id].metadata });
	const show = async (ref) => ({ children: Object.keys(issues).filter((k) => issues[k].parent === ref).map(row) });
	// gitAt(args): git's answer, the real one unless a test swaps it (a failing git)
	const state = (tip = git("rev-parse", "epic/E"), gitAt = (a) => sh(root, ...a)) => epicState({ id: "E", plan, statusDir, show, git: async (a) => gitAt(a), tip });
	return { root, statusDir, git, commit, issues, record, m0, s1, s2, state };
}

test("a completed epic whose children's branches are gone publishes: every record's commit is in the tip", async () => {
	const w = world();
	expect(await w.state()).toEqual({ open: [], problems: [], members: ["c1", "c2"] });
});

test("the tip rolled back to c1's integration after both branches were deleted holds: c2 is done but its work isn't in the tip", async () => {
	const w = world();
	w.git("branch", "-f", "epic/E", w.s1);
	const st = await w.state();
	expect(st.problems).toEqual([`c2 is closed as done, but its work integrated into epic/E at ${w.s2.slice(0, 12)} isn't in epic/E any more: put it back (git merge or cherry-pick ${w.s2.slice(0, 12)} on epic/E), or reopen c2; or, to publish epic/E as it is, accept it: roundhouse reply E --accept ${w.s2}`]);
	// put back by cherry-pick (a new SHA): proven by its patch, the hold clears
	w.git("checkout", "-q", "epic/E");
	w.git("cherry-pick", w.s2);
	w.git("checkout", "-q", "main");
	expect((await w.state()).problems).toEqual([]);
});

test("an epic rebased onto a newer main proves its work by patch-equivalence; one rebased without a child's commit holds", async () => {
	const w = world();
	w.commit("later"); // main moves
	w.git("checkout", "-q", "epic/E");
	w.git("rebase", "-q", "main");
	w.git("checkout", "-q", "main");
	expect([sh(w.root, "merge-base", "--is-ancestor", w.s1, "epic/E").code, (await w.state()).problems]).toEqual([1, []]);
	// rebuilt on main without c1's commit
	w.git("checkout", "-q", "-B", "epic/E", "main");
	w.git("cherry-pick", w.s2);
	w.git("checkout", "-q", "main");
	const st = await w.state();
	expect(st.problems.length).toBe(1);
	expect(st.problems[0]).toStartWith(`c1 is closed as done, but its work integrated into epic/E at ${w.s1.slice(0, 12)} isn't in epic/E any more`);
});

test("damaged evidence fails closed: an unreadable record, a missing commit, a done issue with no record and no branch; accepting each one clears only it", async () => {
	const w = world();
	writeFileSync(join(w.statusDir, "integrated", `${"a".repeat(40)}.json`), "{ not json");
	writeFileSync(join(w.statusDir, "integrated", `${"b".repeat(40)}.json`), JSON.stringify({ epic: "other", push: "integrated" })); // another epic's: not ours to judge
	w.record("c".repeat(40), "c3");
	w.issues.c3 = { parent: "E", status: "closed", closed_reason: "done", metadata: { "work.branch": "b3" } };
	w.issues.c4 = { parent: "E", status: "closed", closed_reason: "done", metadata: { "work.branch": "b4" } };
	const keys = (st) => st.problems.map((p) => p.split("--accept ")[1]);
	const st = await w.state();
	expect(keys(st).sort()).toEqual(["a".repeat(40), "c4", "c".repeat(40)]);
	expect(st.problems.find((p) => p.includes("c4"))).toStartWith("c4 is closed as done, but nothing records its work being integrated into epic/E and its branch b4 is gone, so it can't be proven to be there");
	// a person accepts two of them; the third still holds, and nothing was deleted
	await accept(w, ["a".repeat(40), "c4"]);
	expect(keys(await w.state())).toEqual(["c".repeat(40)]);
	await accept(w, ["c".repeat(40)]);
	expect((await w.state()).problems).toEqual([]);
});

test("detached or not-delivered work holds only while it is still in the tip; rolled back, or accepted after a revert, it clears", async () => {
	const w = world();
	w.issues.c2.parent = null;
	const st = await w.state();
	expect(st.problems).toEqual([`c2 is no longer under E, but its work integrated into epic/E at ${w.s2.slice(0, 12)} is still in epic/E: move c2 back under E, or take its commits out of epic/E; or, to publish epic/E as it is, accept it: roundhouse reply E --accept ${w.s2}`]);
	// reverted: still an ancestor, so still held, until a person accepts it
	w.git("checkout", "-q", "epic/E");
	w.git("revert", "--no-edit", w.s2);
	w.git("checkout", "-q", "main");
	expect((await w.state()).problems.length).toBe(1);
	await accept(w, [w.s2]);
	expect((await w.state()).problems).toEqual([]);
	// not delivered and rolled back off the branch: consistent, nothing to hold
	const v = world();
	v.issues.c2.closed_reason = "wontfix";
	expect((await v.state()).problems.length).toBe(1);
	v.git("branch", "-f", "epic/E", v.s1);
	expect((await v.state()).problems).toEqual([]);
});

// c2's work as two commits (t1, t2; one record at t2, onto s1), so part of it can be left in a rebuilt epic.
function twoCommits() {
	const w = world();
	rmSync(join(w.statusDir, "integrated", `${w.s2}.json`));
	w.git("checkout", "-q", "-B", "epic/E", w.s1);
	const t1 = w.commit("two"), t2 = w.commit("three");
	w.record(t2, "c2", w.s1);
	w.git("checkout", "-q", "main");
	// rebuild epic/E on main from the given commits, as a person reassembling it would (new SHAs)
	const rebuild = (...shas) => { w.git("checkout", "-q", "-B", "epic/E", w.m0); for (const s of shas) w.git("cherry-pick", s); w.git("checkout", "-q", "main"); };
	return { ...w, t1, t2, rebuild };
}

test("detached or not-delivered work left partly in a rebuilt epic beside a delivered child holds; fully removed it clears; intact it holds", async () => {
	for (const outcome of ["detached", "wontfix"]) {
		const w = twoCommits(), at = `epic/E at ${w.t2.slice(0, 12)}`;
		if (outcome === "detached") w.issues.c2.parent = null;
		else w.issues.c2.closed_reason = "wontfix";
		const lead = outcome === "detached" ? "c2 is no longer under E, but" : "c2 is closed as wontfix, but";
		const fix = outcome === "detached" ? "move c2 back under E" : "reopen c2";
		// intact: all of it is still there
		expect((await w.state()).problems).toEqual([`${lead} its work integrated into ${at} is still in epic/E: ${fix}, or take its commits out of epic/E; or, to publish epic/E as it is, accept it: roundhouse reply E --accept ${w.t2}`]);
		// rebuilt with c1's commit and only the first of c2's: partial, so it holds (c1, delivered, is fine)
		w.rebuild(w.s1, w.t1);
		expect((await w.state()).problems).toEqual([`${lead} 1 of its 2 commits integrated into ${at} are still in epic/E: ${fix}, or take the rest of its commits out of epic/E; or, to publish epic/E as it is, accept it: roundhouse reply E --accept ${w.t2}`]);
		// rebuilt with c1's commit alone: c2's work is proven gone
		w.rebuild(w.s1);
		expect((await w.state()).problems).toEqual([]);
	}
});

test("delivered work left partly in the tip holds; all of it, by patch, publishes", async () => {
	const w = twoCommits();
	w.rebuild(w.s1, w.t2);
	expect((await w.state()).problems).toEqual([`c2 is closed as done, but only 1 of its 2 commits integrated into epic/E at ${w.t2.slice(0, 12)} are in epic/E: put the rest back (git cherry-pick on epic/E), or reopen c2; or, to publish epic/E as it is, accept it: roundhouse reply E --accept ${w.t2}`]);
	w.rebuild(w.s1, w.t1, w.t2);
	expect((await w.state()).problems).toEqual([]);
});

test("excluded work that can't be proven absent holds: a missing commit, bounds that don't hold, a merge in its range, a failing git", async () => {
	const held = (st) => st.problems.map((p) => p.split(", but ")[1].split(": ")[0]);
	// a detached issue's record whose commit isn't in the repo
	const w = world();
	w.record("d".repeat(40), "gone");
	expect(held(await w.state())).toEqual([`its work integrated into epic/E at ${"d".repeat(12)} can't be proven out of epic/E (commit ${"d".repeat(12)} is missing)`]);
	// not delivered, rolled back off the branch (provably absent), until its record's onto isn't an ancestor of its sha
	const v = world();
	v.issues.c2.closed_reason = "wontfix";
	v.git("branch", "-f", "epic/E", v.s1);
	expect((await v.state()).problems).toEqual([]);
	const later = v.commit("later");
	v.record(v.s2, "c2", later);
	expect(held(await v.state())).toEqual([`its work integrated into epic/E at ${v.s2.slice(0, 12)} can't be proven out of epic/E (${later.slice(0, 12)}, where it starts, isn't an ancestor of ${v.s2.slice(0, 12)})`]);
	v.record(v.s2, "c2", v.s1);
	// git failing at each step it takes: c2's work holds (c1's, delivered, can't be proven either), none passes
	for (const step of ["cat-file", "merge-base", "rev-list --parents", "rev-list --cherry-mark"]) {
		const failing = (a) => (`${a[0]} ${a[1]}`.startsWith(step) ? { code: 128, out: "", err: "fatal: bad object" } : sh(v.root, ...a));
		const st = await v.state(undefined, failing);
		expect([step, st.problems.filter((p) => p.startsWith("c2 ") && p.includes("can't be proven out of epic/E (")).length]).toEqual([step, 1]);
	}
	// a merge in its range: no patch-id proves it gone
	const m = world();
	m.issues.c2.parent = null;
	m.git("checkout", "-q", "-b", "side", m.s1);
	const side = m.commit("side");
	m.git("checkout", "-q", "epic/E");
	m.git("merge", "-q", "--no-ff", "-m", "merge side", side);
	const merged = m.git("rev-parse", "HEAD");
	m.record(merged, "c2", m.s1);
	m.git("checkout", "-q", "main");
	m.git("branch", "-f", "epic/E", m.s1);
	expect(held(await m.state())).toContainEqual(`its work integrated into epic/E at ${merged.slice(0, 12)} can't be proven out of epic/E (${m.s1.slice(0, 12)}..${merged.slice(0, 12)} holds a merge, which has no patch to match)`);
});

test("a record whose identity doesn't hold is unreadable, not proof: its name isn't its sha, its sha or onto isn't a full commit id", async () => {
	const w = world();
	w.issues.c2.parent = null;
	w.git("branch", "-f", "epic/E", w.s1); // c2's work provably gone: its own record alone would pass
	const write = (name, body) => writeFileSync(join(w.statusDir, "integrated", `${name}.json`), JSON.stringify({ branch: "x", target: "epic/E", epic: "E", issue: "c2", main: w.m0, push: "integrated", ...body }));
	write("f".repeat(40), { sha: w.s2, onto: w.s1 });
	write("1".repeat(40), { sha: "1".repeat(40), onto: "HEAD~1" });
	write("abc", { sha: "abc" });
	const keys = (await w.state()).problems.map((p) => p.split("--accept ")[1]);
	expect(keys.sort()).toEqual(["1".repeat(40), "abc", "f".repeat(40)]);
});

// roundhouse reply E --accept <key>… as a person runs it, on a fake kata where E is held for them.
async function accept(w, keys) {
	writeFileSync(join(w.statusDir, "loop.lock"), "");
	mkdirSync(join(w.statusDir, "plans"), { recursive: true });
	writeFileSync(join(w.statusDir, "plans/E.json"), JSON.stringify({ root: true, epic: "E", branch: "epic/E" }));
	const issue = { short_id: "E", status: "open", labels: [], metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" } };
	const kata = [];
	const run = async (cmd) => {
		if (cmd[0] === "git") return sh(w.root, ...cmd.slice(1));
		kata.push(cmd);
		if (cmd[1] === "whoami") return { code: 0, out: JSON.stringify({ actor: "andy" }), err: "" };
		if (cmd[1] === "show") return { code: 0, out: JSON.stringify({ issue, comments: [], links: [], children: [] }), err: "" };
		return { code: 0, out: "{}", err: "" };
	};
	const out = [];
	const code = await replyMain({ argv: ["reply", "E", ...keys.flatMap((k) => ["--accept", k])], cwd: w.root, env: { PATH: process.env.PATH }, run, stdout: (t) => out.push(t), stderr: (t) => out.push(t) });
	expect([code, out.join("\n")]).toEqual([0, expect.stringContaining("Posted your reply on E")]);
	expect(kata.find((c) => c[1] === "comment")).toEqual(["kata", "comment", "E", "-m", `Accepted as it is for publication: ${keys.join(", ")}.`]);
}

test("--accept is a person's call and only for an epic root: refused in a loop session and on any other issue, nothing posted", async () => {
	const w = world();
	const out = [];
	const managed = await replyMain({ argv: ["reply", "E", "--accept", w.s2], cwd: w.root, env: { ROUNDHOUSE_MANAGED: "1" }, run: async () => { throw new Error("nothing runs"); }, stdout: (t) => out.push(t), stderr: (t) => out.push(t) });
	const bad = await replyMain({ argv: ["reply", "E", "--accept", "../x"], cwd: w.root, env: {}, run: async () => { throw new Error("nothing runs"); }, stdout: (t) => out.push(t), stderr: (t) => out.push(t) });
	expect([managed, bad, out]).toEqual([2, 2, ["--accept is a person's call, not a loop session's: nothing posted.", '--accept takes a key a publication problem names (letters and digits), not "../x": nothing posted.']]);
});
