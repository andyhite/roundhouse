// What epicState (src/publish/epic.js) proves about an epic's tip, on real git in a temp repo: the records' commits against
// the tip, a rebased epic by patch-equivalence, and what it can't prove (a damaged record, a done issue with no record
// and no branch) held for a person until fixed or accepted. Real git because git's ancestry and patch-ids are the point;
// kata is an in-memory tree.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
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
	const state = (tip = git("rev-parse", "epic/E")) => epicState({ id: "E", plan, statusDir, show, git: async (a) => sh(root, ...a), tip });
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
	expect(st.problems).toEqual([`c2's work was integrated into epic/E at ${w.s2.slice(0, 12)}, but c2 is no longer under E and that work is still in epic/E: move c2 back under E, or take its commits out of epic/E; or, to publish epic/E as it is, accept it: roundhouse reply E --accept ${w.s2}`]);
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
