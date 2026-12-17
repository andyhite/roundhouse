// The loop's epic publisher (src/loop/epics.js), in-process: makeEpics on a fake kata (issues with live parent links and
// closure reasons), a fake git (commits and branches) and a fake roundhouse merge, over a real status folder holding the
// kept plans and integration records. No process starts and no real time passes.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeEpics } from "../../../src/loop/epics.js";
import { scratchDir } from "../../support/loop-fixture.js";

const ok = (out = "") => ({ code: 0, out, err: "", signal: null, timedOut: false });
const no = (code = 1, err = "") => ({ code, out: "", err, signal: null, timedOut: false });
const M0 = "a".repeat(40), S1 = "b".repeat(40); // main's commit m0 and c1's integrated commit s1: full ids, as records hold them

// E, an epic root (its plan kept, its branch epic/E made at m0) over c1, integrated at s1 and closed done. merge(branch,
// tip, env): what roundhouse merge does (default: main fast-forwards to tip).
function world() {
	const statusDir = join(scratchDir("roundhouse-epics-"), "roundhouse");
	mkdirSync(join(statusDir, "plans"), { recursive: true });
	mkdirSync(join(statusDir, "integrated"), { recursive: true });
	const plan = { integration: "epic", publish: "merge", autoMerge: false, base: "main", epic: "E", root: true, branch: "epic/E", epicBase: M0, created: true, from: {}, at: "2026-01-01T00:00:00.000Z" };
	writeFileSync(join(statusDir, "plans/E.json"), JSON.stringify(plan));
	writeFileSync(join(statusDir, `integrated/${S1}.json`), JSON.stringify({ sha: S1, branch: "feat", target: "epic/E", epic: "E", issue: "c1", main: M0, push: "integrated" }));
	const w = {
		statusDir, plan, parents: new Map([[M0, null], [S1, M0]]), refs: new Map([["main", M0], ["epic/E", S1], ["feat", S1]]),
		issues: { E: { parent: null, status: "open", metadata: { "intake.done": "done", "work.status": "ready" } }, c1: { parent: "E", status: "closed", closed_reason: "done", metadata: { "work.branch": "feat" } } },
		merges: [], writes: [], escalated: [], feed: [], followed: 0, landed: [], trees: [], submitted: null, held: () => new Set(),
	};
	w.merge = (branch, tip) => { w.refs.set("main", tip); return ok(`Published ${branch} at ${tip} to main.\nPUSHED: ${tip}`); };
	const isAncestor = (a, b) => { for (let c = b; c; c = w.parents.get(c)) if (c === a) return true; return false; };
	const git = (a) => {
		if (a[0] === "rev-parse") { const r = w.refs.get(a.at(-1).replace("refs/heads/", "")); return r ? ok(r) : no(1); }
		if (a[0] === "merge-base") { const x = w.refs.get(a[2].replace("refs/heads/", "")) ?? a[2], y = w.refs.get(a[3].replace("refs/heads/", "")) ?? a[3]; return isAncestor(x, y) ? ok() : no(1); }
		if (a[0] === "cat-file") return w.parents.has(a.at(-1).replace(/\^\{commit\}$/, "")) ? ok() : no(1);
		if (a[0] === "worktree" || a[0] === "branch") { w.writes.push(["git", ...a]); return ok(); }
		throw new Error(`no fake git for ${a.join(" ")}`);
	};
	const row = (id) => ({ short_id: id, title: id, labels: [], owner: null, status: w.issues[id].status, closed_reason: w.issues[id].closed_reason ?? null, metadata: w.issues[id].metadata });
	const showIssue = async (id) => ({ issue: row(id), links: [], children: Object.keys(w.issues).filter((k) => w.issues[k].parent === id).map(row) });
	const run = async (cmd, opts = {}) => {
		if (cmd[0] === "git") return git(cmd.slice(1));
		if (cmd[2] === "merge") { w.merges.push({ args: cmd.slice(3), env: opts.env, cwd: opts.cwd }); return w.merge(cmd[3], cmd[5], opts.env); }
		throw new Error(`no fake command ${cmd.join(" ")}`);
	};
	const kataDo = async (args) => {
		w.writes.push(["kata", ...args]);
		if (args[0] === "meta" && args[1] === "set") w.issues[args[2]].metadata[args[3]] = args.slice(4).filter((x) => x !== "--")[0];
		if (args[0] === "close") w.issues[args[1]].status = "closed";
	};
	const id = (s) => s;
	w.epics = makeEpics({
		statusDir, root: "/repo", wtDir: "/repo/.worktrees", tool: "/tool", env: { HOME: "/h", ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: "x" },
		run, must: async (cmd) => { const r = await run(cmd); if (r.code) throw new Error(r.err || `exit ${r.code}`); return r.out; }, kataDo, showIssue,
		escalate: async (i, message, opts = {}) => { w.escalated.push([i, message, opts.cause ?? null]); w.issues[i].metadata = { ...w.issues[i].metadata, "work.status": "blocked", "work.attention": "needs-human" }; },
		makeTree: async (wt, branch) => { w.trees.push([wt, branch]); }, submittedHead: async () => w.submitted, followPulls: () => { w.followed++; },
		landings: { add: (i, sha) => { w.landed.push([i, sha]); return false; } }, checkLandings: () => {},
		say: (t) => w.feed.push(t), clock: () => "00:00", green: id, yellow: id, red: id, bold: id, dim: id, draining: () => false, gone: () => false, held: () => w.held(),
	});
	// one round, with the publication it starts carried to its end
	w.round = async () => { await w.epics.checkEpics(); for (let i = 0; i < 50 && w.epics.publishing(); i++) await new Promise((r) => setImmediate(r)); };
	return w;
}

test("an epic waits while any issue under it is open, an issue attached since it started included, and says so once", async () => {
	const w = world();
	w.issues.c2 = { parent: "c1", status: "open", metadata: {} }; // attached under a closed issue, after the epic started
	await w.round();
	await w.round();
	expect([w.merges, w.escalated, w.feed.filter((l) => l.includes("epic waits for c2"))]).toEqual([[], [], ["00:00  ⏸ E  epic waits for c2"]]);
});

test("once every issue is closed and integrated it is published once: approved, branch recorded, merge run as the loop (not a session) on the branch's head, then closed with what main has", async () => {
	const w = world();
	await w.round();
	expect(w.merges).toEqual([{ args: ["epic/E", "--verified", S1], cwd: "/repo", env: { HOME: "/h" } }]);
	expect(w.trees).toEqual([["/repo/.worktrees/E", "epic/E"]]);
	expect(w.issues.E).toMatchObject({ status: "closed", metadata: { "work.branch": "epic/E", "work.status": "approved" } });
	const closes = w.writes.filter((x) => x[1] === "close");
	expect(closes).toEqual([["kata", "close", "E", "--done", "--commit", S1, "-m", `roundhouse: epic E is published: epic/E at ${S1} is on main (${S1.slice(0, 12)}). Each of its issues was verified as it integrated, and the assembled epic passed the check before main took it.`]]);
	expect(w.landed).toEqual([["E", S1]]);
	await w.round(); // closed: nothing more
	expect([w.merges.length, w.writes.filter((x) => x[1] === "close").length]).toEqual([1, 1]);
});

test("integrated work detached from the epic, or closed as not delivered, holds the epic for you and publishes nothing", async () => {
	for (const change of [(w) => { w.issues.c1.parent = null; }, (w) => { w.issues.c1.closed_reason = "superseded"; }]) {
		const w = world();
		change(w);
		await w.round();
		expect(w.merges).toEqual([]);
		expect(w.escalated.length).toBe(1);
		expect(w.escalated[0][1]).toStartWith("roundhouse: epic E can't publish epic/E: c1");
		expect(w.escalated[0][2]).toBe("publication"); // what reply --accept requires of the hold
		expect(w.issues.E.status).toBe("open");
		await w.round(); // held: nothing more until you reply
		expect(w.escalated.length).toBe(1);
	}
});

test("a merge that fails holds the epic with its output; a submitted request is left to followPulls; neither closes it", async () => {
	const w = world();
	w.merge = () => ({ code: 1, out: "Stopping: the check failed", err: "", signal: null, timedOut: false });
	await w.round();
	expect([w.escalated.length, w.issues.E.status, w.refs.get("main")]).toEqual([1, "open", M0]);
	expect([w.escalated[0][1], w.escalated[0][2]]).toEqual([expect.stringContaining("Stopping: the check failed"), null]); // not a publication hold: nothing to accept

	const s = world();
	s.merge = (branch, tip) => ok(`Opened pull request #100 for ${branch}: u\nSUBMITTED: ${tip} as pull request #100 (u), auto-merge off; main is untouched until it merges.`);
	await s.round();
	expect([s.issues.E.status, s.issues.E.metadata["work.status"], s.followed, s.refs.get("main")]).toEqual(["open", "approved", 1, M0]);
	s.submitted = { sha: S1 }; // followPulls follows it from here: an approval or a wait runs no merge again
	await s.round();
	expect(s.merges.length).toBe(1);
});

test("a loop that stopped after main took the epic but before closing it runs merge again (already published) and closes it once", async () => {
	const w = world();
	w.refs.set("main", S1);
	w.issues.E.metadata["work.status"] = "approved";
	w.merge = (branch, tip) => ok(`Already published: main (${S1}) contains ${tip}. Nothing to check or merge.`);
	await w.round();
	expect([w.merges.length, w.writes.filter((x) => x[1] === "close").length, w.escalated]).toEqual([1, 1, []]);
});

test("a root a paused or stopping Run holds starts no publication, one held while its round reads it neither; resumed it publishes exactly once, and overlapping rounds never publish it twice", async () => {
	const w = world();
	w.held = () => new Set(["E"]);
	await w.round();
	await w.round();
	expect([w.merges, w.writes, w.escalated]).toEqual([[], [], []]);

	let reads = 0; // paused after the round's first look: its last look, just before publishing, sees it
	w.held = () => (reads++ ? new Set(["E"]) : new Set());
	await w.round();
	expect([reads, w.merges, w.writes]).toEqual([2, [], []]);

	w.held = () => new Set(); // resumed: two rounds at once, as a tick can start one while the last still runs
	await Promise.all([w.epics.checkEpics(), w.epics.checkEpics()]);
	for (let i = 0; i < 50 && w.epics.publishing(); i++) await new Promise((r) => setImmediate(r));
	await w.round();
	expect([w.merges.length, w.writes.filter((x) => x[1] === "close").length, w.issues.E.status]).toEqual([1, 1, "closed"]);
	expect(w.epics.busy("E")).toBe(false);
});
