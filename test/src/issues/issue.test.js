// roundhouse issue <id> --json (src/issues/issue.ts), in-process on a fake kata: what the block's issue sheet and the Project
// block's inspector read, and the comment and reply they post.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attemptsOf, criteriaOf, main } from "../../../src/issues/issue.ts";
import { identify } from "../../support/identity.js";
import { choicesOf, issueChain, resolvePlan } from "../../../src/publish/plan.ts";

const ref = (id, status = "open") => ({ short_id: id, status });
// kata show --json as kata 0.24 gives it: the issue, its children, its links (blocks: from blocks to) and comments
const SHOWN = {
	kid: {
		issue: { short_id: "kid", title: "Split the lexer", status: "open", owner: "generator", priority: 1, body: "Do it.\n\n```sh\nrm -rf /\n```", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
			metadata: { "work.status": "building", "work.attention": "needs-human", "work.attention_msg": "which lexer?" }, parent: ref("par") },
		labels: [{ label: "enhancement" }],
		children: [{ short_id: "c1", title: "Tokens", status: "open", metadata: { "work.status": "ready" } }, { short_id: "c2", title: "Spans", status: "closed", metadata: { "work.status": "approved" } }],
		links: [{ type: "blocks", from: ref("blk"), to: ref("kid") }, { type: "blocks", from: ref("kid"), to: ref("later") }],
		// kata's order isn't relied on: oldest first after sorting
		comments: [{ uid: "U3", handle: "c:aaa3", author: "evaluator", created_at: "2026-01-01T03:00:00Z", body: "third", reply_to_uid: "U1", reply_kind: "reply", reply: { uid: "U1", handle: "c:aaa1", kind: "reply", author: "generator", body: "first" } },
			{ uid: "U1", handle: "c:aaa1", author: "generator", created_at: "2026-01-01T01:00:00Z", body: "first" }, { uid: "U2", handle: "c:aaa2", author: "human", created_at: "2026-01-01T02:00:00Z", body: "second" }],
	},
	par: { issue: { short_id: "par", title: "Rework the parser", status: "open" } },
	blk: { issue: { short_id: "blk", title: "Fix the grammar", status: "open" } },
	later: { issue: { short_id: "later", title: "Ship it", status: "open" } },
};
// kata docbank attachments ls --json: an object keyed by attachment id (kid has two files, in kata's order, one with no media type)
const FILES = { kid: { "01B": { name: "shot.png", media_type: "image/png", size: 2048 }, "01A": { name: "notes", size: 12 } } };
const kata = (cmd) => {
	if (cmd[1] === "docbank") return { code: 0, out: JSON.stringify({ attachments: FILES[cmd[4]] ?? {} }), err: "" };
	const shown = cmd[1] === "show" ? SHOWN[cmd[2]] : null;
	return shown ? { code: 0, out: JSON.stringify(shown), err: "" } : { code: 4, out: "", err: JSON.stringify({ error: { kind: "not_found", message: `issue ${cmd[2]} not found` } }) };
};
const issue = async (argv, run = kata, env = {}) => {
	const out = [], err = [];
	const code = await main({ argv: ["issue", ...argv], env, run: async (cmd, opts) => run(cmd, opts), stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
	return { code, out, err };
};

test("issue --json prints the issue with its parent, children, blockers and comments oldest first", async () => {
	const r = await issue(["kid", "--json"]);
	expect([r.code, r.err]).toEqual([0, []]);
	expect(JSON.parse(r.out.join(""))).toEqual({
		id: "kid", title: "Split the lexer", status: "building", attention: { state: "needs-human", message: "which lexer?" }, owner: "generator", priority: 1, labels: ["enhancement"],
		created: "2026-01-01T00:00:00Z", updated: "2026-01-02T00:00:00Z", closed: null, branch: null,
		parent: { id: "par", title: "Rework the parser" },
		children: [{ id: "c1", title: "Tokens", ticket: "todo" }, { id: "c2", title: "Spans", closed: true, note: "Closed" }],
		criteria: [], checklists: { counts: { criteria: { total: 0, passed: 0, failed: 0, open: 0 } }, sections: [] },
		blockedBy: [{ id: "blk", title: "Fix the grammar", open: true }], blocks: [{ id: "later", title: "Ship it", open: true }],
		attachments: [{ id: "01B", name: "shot.png", size: 2048 }, { id: "01A", name: "notes", size: 12 }],
		body: "Do it.\n\n```sh\nrm -rf /\n```",
		bodyMd: [{ t: "div", a: { class: "rhq-text rhq-md-p", text: "Do it." }, k: [] }, { t: "pre", a: { class: "rhq-md-code", tabindex: "0", "aria-label": "sh code", "data-lang": "sh", text: "rm -rf /" }, k: [] }],
		comments: [{ id: "U1", ref: "c:aaa1", author: "generator", at: "2026-01-01T01:00:00Z", body: "first", reply: null },
			{ id: "U2", ref: "c:aaa2", author: "human", at: "2026-01-01T02:00:00Z", body: "second", reply: null },
			{ id: "U3", ref: "c:aaa3", author: "evaluator", at: "2026-01-01T03:00:00Z", body: "third", reply: { id: "U1", ref: "c:aaa1", kind: "reply", author: "generator", body: "first" } }],
		// no git here: the loop's records can't be read, which is unknown, not an empty history; nor can the publication
		history: null, publication: null,
	});
});

// The children as the Issues list reads them (its status rules), kata's alone: a revision, a failed check, a blocked
// dependency, a question, publishing no session holds, and closed ones by each reason, none of them claimed shipped but done.
test("issue --json gives each child the fields the Issues list draws its status from", async () => {
	const kid = (id, metadata, extra = {}) => ({ short_id: id, title: id, status: "open", metadata, ...extra });
	const shut = (id, closed_reason) => ({ short_id: id, title: id, status: "closed", closed_reason, metadata: { "work.status": "approved" } });
	const shown = { issue: { short_id: "ep", title: "Epic", status: "open" }, labels: [], links: [], comments: [], children: [
		kid("rev", { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "review" }, { owner: "generator" }),
		kid("fail", { "work.status": "rejected", "work.status_reason": "verification" }),
		kid("dep", { "work.status": "ready" }, { blocked_by: [ref("x"), ref("y", "closed")] }),
		kid("ask", { "work.status": "blocked", "work.status_before": "ready", "work.status_reason": "question", "work.attention": "needs-human" }),
		kid("pub", { "work.status": "approved" }),
		shut("ok", "done"), shut("no", "wontfix"), shut("dup", "duplicate"), shut("old", null),
	] };
	const r = await issue(["ep", "--json"], (cmd) => (cmd[1] === "show" && cmd[2] === "ep" ? { code: 0, out: JSON.stringify(shown), err: "" } : kata(cmd)));
	expect(JSON.parse(r.out.join("")).children).toEqual([
		{ id: "rev", title: "rev", ticket: "in-progress", activity: { key: "revising", label: "Revising", waiting: false } },
		{ id: "fail", title: "fail", ticket: "in-progress", activity: { key: "awaiting-fix", label: "Awaiting fix", waiting: true } },
		{ id: "dep", title: "dep", ticket: "blocked", blockers: 1 },
		{ id: "ask", title: "ask", ticket: "blocked", attention: "needs-human", hold: "question" },
		{ id: "pub", title: "pub", ticket: "in-progress", activity: { key: "unknown", label: "Unknown", waiting: true } },
		{ id: "ok", title: "ok", closed: true, note: "Done" }, { id: "no", title: "no", closed: true, note: "Won't fix" },
		{ id: "dup", title: "dup", closed: true, note: "Duplicate" }, { id: "old", title: "old", closed: true, note: "Closed" },
	]);
});

test("issue --json gives no attachments, and no error, where kata has no Docbank; any other failure of the list fails the read", async () => {
	const run = (code) => (cmd) => (cmd[1] === "docbank"
		? { code: 1, out: JSON.stringify({ error: { kind: "validation", code, message: "x" } }), err: "" } : kata(cmd));
	const none = await issue(["kid", "--json"], run("docbank_not_configured"));
	expect([none.code, none.err, JSON.parse(none.out.join("")).attachments]).toEqual([0, [], []]);
	const down = await issue(["kid", "--json"], run("docbank_unreachable"));
	expect([down.code, down.out, down.err.length]).toEqual([1, [], 1]);
});

test("issue on an unknown id, or a failed kata, exits 1 with one line on stderr and nothing on stdout", async () => {
	const unknown = await issue(["zz9", "--json"]);
	expect([unknown.code, unknown.out, unknown.err.length, unknown.err[0].includes("\n")]).toEqual([1, [], 1, false]);
	expect(unknown.err[0]).toContain("zz9");
	const down = await issue(["kid", "--json"], () => ({ code: 1, out: "", err: "kata: can't reach the kata daemon\nretry later\n" }));
	expect([down.code, down.out, down.err]).toEqual([1, [], ["roundhouse issue: kata show kid: kata: can't reach the kata daemon"]]);
});

// What the sheet's comment field and label chips run: kata as you, never a loop role's author.
test("issue comment posts the text with kata comment as you, whatever KATA_AUTHOR and KATA_TEAMMATE say", async () => {
	const runs = [];
	const run = (cmd, opts) => { runs.push({ cmd, env: opts.env }); return { code: 0, out: "", err: "" }; };
	const r = await issue(["kid", "comment", "-m", "Looks good\n\n"], run, { PATH: "/bin", KATA_AUTHOR: "generator", KATA_TEAMMATE: "gen-1" });
	expect([r.code, r.err, r.out]).toEqual([0, [], ["Posted your comment on kid."]]);
	expect(runs).toEqual([{ cmd: ["kata", "comment", "kid", "-m", "Looks good"], env: { PATH: "/bin" } }]);
	const down = await issue(["kid", "comment", "-m", "hi"], () => ({ code: 1, out: "", err: "kata: can't reach the kata daemon\n" }));
	expect([down.code, down.out, down.err]).toEqual([1, [], ["roundhouse issue: kata comment kid: kata: can't reach the kata daemon"]]);
	const empty = await issue(["kid", "comment", "-m", "  \n"], () => { throw new Error("ran"); });
	expect([empty.code, empty.out, empty.err]).toEqual([2, [], ["Empty comment: nothing posted."]]);
});

// A reply answers one comment of the issue through kata's own threading; a target the issue no longer has posts nothing.
test("issue comment --reply posts a threaded reply only to a comment the issue still has, and never touches the issue's status", async () => {
	const runs = [];
	const run = (cmd) => { runs.push(cmd); return cmd[1] === "show" ? kata(cmd) : { code: 0, out: "", err: "" }; };
	const ok = await issue(["kid", "comment", "-m", "Agreed", "--reply", "c:aaa2"], run);
	expect([ok.code, ok.err, ok.out]).toEqual([0, [], ["Posted your reply on kid."]]);
	expect(runs.filter((c) => c[1] !== "show")).toEqual([["kata", "comment", "kid", "--reply", "c:aaa2", "-m", "Agreed"]]);
	runs.length = 0;
	const gone = await issue(["kid", "comment", "-m", "Agreed", "--reply", "c:zzz9"], run);
	expect([gone.code, gone.out, gone.err]).toEqual([1, [], ["That comment is no longer on kid: nothing posted."]]);
	expect(runs.filter((c) => c[1] !== "show")).toEqual([]);
	const bad = await issue(["kid", "comment", "-m", "x", "--reply", "--json"], () => { throw new Error("ran"); });
	expect(bad.code).toBe(2);
	// nothing but kata comment, in any form: no meta write, no unassign, so no hold is released
	expect(runs.every((c) => c[1] === "show" || c[1] === "comment")).toBe(true);
});

test("criteria: passed when closed as done, closed by another reason, needs work after a review, else not yet reviewed", () => {
	const c = (id, extra = {}) => ({ short_id: id, title: id, status: "open", created_at: "2026-01-01T00:00:00Z", labels: [{ label: "acceptance" }], ...extra });
	const children = [c("a1", { status: "closed", closed_reason: "done" }), c("a2", { status: "closed", closed_reason: "wontfix" }), c("a3"),
		c("a4", { created_at: "2026-01-03T00:00:00Z" }), { short_id: "w1", status: "open", labels: [] }];
	const review = { role: "evaluator", start: "2026-01-02T00:00:00Z", end: "2026-01-02T01:00:00Z" };
	expect(criteriaOf(children, [])).toEqual([
		{ id: "a1", title: "a1", state: "passed", label: "Passed" }, { id: "a2", title: "a2", state: "closed", label: "Won't fix" },
		{ id: "a3", title: "a3", state: "not-reviewed", label: "Not yet reviewed" }, { id: "a4", title: "a4", state: "not-reviewed", label: "Not yet reviewed" }]);
	// a3 existed when the review ran: needs work; a4 came after it: not yet reviewed; a reopened one needs work whenever
	const after = criteriaOf(children, [review, { role: "generator", handoff: { acceptance: { changed: [{ id: "a4", from: "closed", to: "open" }] } } }]);
	expect(after.map((x) => x.state)).toEqual(["passed", "closed", "needs-work", "needs-work"]);
});

test("history: attempts newest first with outcome, duration, cost (unknown apart from zero), model and handoff; a running one last-known", () => {
	const h = (extra) => ({ runId: "r", id: "kid", exit: 0, status: "open", ...extra });
	const logged = [
		h({ runId: "r1", role: "generator", start: "2026-01-01T00:00:00Z", end: "2026-01-01T00:12:00Z", work: "review", model: "anthropic/opus:high", modelRole: null, omp: { cost: 2.14 },
			wt: "/r/.worktrees/kid", handoff: { message: "Built it", commit: "c0", reported: { commit: "a".repeat(40), acceptance: ["a1"], evidence: [".evidence/kid/x.png"], blocker: null }, acceptance: { changed: [{ id: "a1", from: "open", to: "closed" }] } } }),
		h({ runId: "r2", role: "evaluator", start: "2026-01-01T01:00:00Z", end: "2026-01-01T01:03:00Z", work: "rejected", omp: { cost: 0 },
			handoff: { message: "The second window still opens", acceptance: { changed: [{ id: "a1", from: "closed", to: "open" }] } } }),
		h({ runId: "r3", role: "generator", cause: "review", start: "2026-01-01T02:00:00Z", end: "2026-01-01T02:09:00Z", work: "review" }),
	];
	const running = [{ runId: "r4", id: "kid", role: "evaluator", state: "running", start: Date.parse("2026-01-01T03:00:00Z"), wt: "/r/.worktrees/kid" }];
	const out = attemptsOf(logged, running);
	expect(out.attempts.map((a) => [a.run, a.label, a.outcome, a.ran, a.cost, a.running])).toEqual([
		["r4", "Review", "Running", null, null, true],
		["r3", "Revision", "Sent for review", 9 * 60_000, null, false],
		["r2", "Review", "Changes requested", 3 * 60_000, 0, false],
		["r1", "Implementation", "Sent for review", 12 * 60_000, 2.14, false],
	]);
	const first = out.attempts[3];
	expect([first.model, first.message, first.commit, first.evidence, first.criteria, first.worktree]).toEqual(["opus:high", "Built it", "a".repeat(40), [".evidence/kid/x.png"], [{ id: "a1", result: "passed" }], "/r/.worktrees/kid"]);
	expect([out.attempts[1].cause, out.attempts[2].criteria]).toEqual(["review", [{ id: "a1", result: "failed" }]]);
	// the $0 review counts as known; the revision and the running one don't
	expect([out.ran, out.cost, out.unknownCost]).toEqual([24 * 60_000, 2.14, 2]);
	expect(attemptsOf([], [])).toEqual({ attempts: [], ran: 0, cost: null, unknownCost: 0 });
});

test("issue --json reads its attempts from the loop's log and run records under the git common dir", async () => {
	const common = mkdtempSync(join(tmpdir(), "rh-issue-")), env = { HOME: common, XDG_STATE_HOME: join(common, "xdg") };
	mkdirSync(join(common, ".git"));
	const dir = identify(common, env);
	mkdirSync(join(dir, "runs"), { recursive: true });
	writeFileSync(join(dir, "log.jsonl"), [JSON.stringify({ runId: "r1", id: "kid", role: "generator", start: "2026-01-01T00:00:00Z", end: "2026-01-01T00:05:00Z", exit: 0, work: "review" }),
		JSON.stringify({ runId: "o1", id: "other", role: "generator", note: "kid" }), "{torn \"kid\""].join("\n"));
	writeFileSync(join(dir, "runs", "r2.json"), JSON.stringify({ runId: "r2", id: "kid", role: "evaluator", state: "running", start: Date.parse("2026-01-01T01:00:00Z") }));
	const run = (cmd) => (cmd[0] === "git" ? { code: 0, out: cmd[1] === "ls-files" ? "" : `${join(common, ".git")}\n`, err: "" } : kata(cmd));
	const r = await issue(["kid", "--json"], run, env);
	const { history } = JSON.parse(r.out.join(""));
	expect(history.attempts.map((a) => a.run)).toEqual(["r2", "r1"]);
	expect([history.ran, history.cost, history.unknownCost]).toEqual([5 * 60_000, null, 2]);
});

test("issue --project runs only in a checkout holding that project: a swapped path with the same short id is refused before kata runs, a moved one is read", async () => {
	const home = mkdtempSync(join(tmpdir(), "rh-issue-proj-")), env = { HOME: home, XDG_STATE_HOME: join(home, "xdg") };
	const A = "aaaaaaaa-0000-4000-8000-00000000000a", B = "bbbbbbbb-0000-4000-8000-00000000000b";
	const a = join(home, "a"), b = join(home, "b"), bare = join(home, "bare");
	for (const d of [a, b, bare]) mkdirSync(join(d, ".git"), { recursive: true });
	identify(a, env, A);
	identify(b, env, B); // b took the path a project could have been shown at: both know an issue "kid"
	const katas = [];
	const at = async (cwd, argv) => {
		const out = [], err = [];
		const code = await main({ argv: ["issue", ...argv], cwd, env, stdout: (s) => out.push(s), stderr: (s) => err.push(s),
			run: async (cmd, o) => (cmd[0] === "git" ? { code: 0, out: cmd[1] === "ls-files" ? "" : `${join(o.cwd, ".git")}\n`, err: "" } : (katas.push(cmd), kata(cmd))) });
		return { code, out, err };
	};
	const swapped = `${realpathSync(b)} is project ${B} now, not ${A}: its checkout moved or was replaced. Point ${A} at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again. Nothing was read or changed.`;
	expect(await at(b, ["--project", A, "kid", "comment", "-m", "for A"])).toEqual({ code: 1, out: [], err: [swapped] });
	expect(await at(b, ["--project", A, "kid", "--json"])).toEqual({ code: 1, out: [], err: [swapped] });
	expect(await at(b, ["--project", A, "kid", "findings", "--json"])).toMatchObject({ code: 1, out: [] });
	expect(await at(bare, ["--project", A, "--labels"])).toMatchObject({ code: 1, out: [], err: [expect.stringMatching(/can't be confirmed as project .*has no roundhouse identity.*Nothing was read or changed\.$/)] });
	expect(katas).toEqual([]);
	expect(await at(b, ["--project", "not-a-uuid", "kid", "--json"])).toMatchObject({ code: 2, out: [] });
	// a's checkout moved: the same identity at its new path is that project, so the read goes ahead
	const moved = join(home, "a-moved");
	renameSync(a, moved);
	const r = await at(moved, ["--project", A, "kid", "--json"]);
	expect(r.code).toBe(0);
	expect(JSON.parse(r.out.join("")).id).toBe("kid");
	// a comment whose text reads --project is still text
	await at(moved, ["kid", "comment", "-m", "--project"]);
	expect(katas.at(-1)).toEqual(["kata", "comment", "kid", "-m", "--project"]);
});

test("issue label adds and removes a label, refuses acceptance and source with nothing run, and --labels lists the project's", async () => {
	const runs = [];
	const run = (cmd) => { runs.push(cmd); return { code: 0, out: JSON.stringify({ labels: [{ label: "bug", count: 3 }, { label: "enhancement", count: 1 }] }), err: "" }; };
	expect((await issue(["kid", "label", "add", " bug "], run)).out).toEqual(["Added label bug to kid."]);
	expect((await issue(["kid", "label", "rm", "bug"], run)).out).toEqual(["Removed label bug from kid."]);
	expect(runs).toEqual([["kata", "label", "add", "kid", "bug"], ["kata", "label", "rm", "kid", "bug"]]);
	for (const locked of ["acceptance", "source"]) {
		for (const verb of ["add", "rm"]) {
			const r = await issue(["kid", "label", verb, locked], () => { throw new Error("ran"); });
			expect([r.code, r.out, r.err[0].startsWith(locked)]).toEqual([2, [], true]);
		}
	}
	const labels = await issue(["--labels"], run);
	expect([labels.code, JSON.parse(labels.out[0])]).toEqual([0, ["bug", "enhancement"]]);
	expect((await issue(["kid", "label", "toggle", "bug"], run)).code).toBe(2);
});

// kata list --status all as the link check reads it: epic over a and b, c and d unparented, d closed, b after a, c after b
// (so c after a, transitively) and x after another project's open issue
const LISTED = [
	{ short_id: "epic", status: "open" },
	{ short_id: "a", status: "open", parent: ref("epic") },
	{ short_id: "b", status: "open", parent: ref("epic"), blocked_by: [ref("a")] },
	{ short_id: "c", status: "open", blocked_by: [ref("b")] },
	{ short_id: "d", status: "closed" },
	{ short_id: "x", status: "open", blocked_by: [{ short_id: "d12", project: "docs", qualified_id: "docs#d12", status: "open" }] },
];
const linking = () => {
	const runs = [];
	return { runs, run: (cmd) => { runs.push(cmd); return cmd[1] === "list" ? { code: 0, out: JSON.stringify({ issues: LISTED }), err: "" } : { code: 0, out: "", err: "" }; } };
};

test("issue blocked-by adds or removes exactly the one kata link, after kata's own read of the project", async () => {
	const { runs, run } = linking();
	expect(await issue(["c", "blocked-by", "add", "epic"], run)).toEqual({ code: 0, out: ["epic now blocks c."], err: [] });
	expect(await issue(["b", "blocked-by", "rm", "a"], run)).toEqual({ code: 0, out: ["a no longer blocks b."], err: [] });
	// another project's blocker, removed as kata lists it
	expect((await issue(["x", "blocked-by", "rm", "docs#d12"], run)).code).toBe(0);
	const list = ["kata", "list", "--status", "all", "--limit", "0", "--json"];
	expect(runs).toEqual([list, ["kata", "edit", "c", "--blocked-by", "epic"], list, ["kata", "edit", "b", "--remove-blocked-by", "a"],
		list, ["kata", "edit", "x", "--remove-blocked-by", "docs#d12"]]);
});

test("issue blocked-by refuses self, containment, a closed end, a duplicate, a cycle and a stale pair, with no edit run", async () => {
	const cases = [
		[["a", "add", "a"], "An issue can't block itself."],
		[["a", "add", "epic"], "A parent and its own child can't be linked"],
		[["epic", "add", "b"], "A parent and its own child can't be linked"],
		[["c", "add", "d"], "d is closed"],
		[["d", "add", "c"], "d is closed"],
		[["b", "add", "a"], "a already blocks b."],
		[["a", "add", "c"], "That would make a cycle: a already comes before c."],
		[["c", "rm", "a"], "a no longer blocks c."],
		[["nope", "add", "a"], "nope isn't an issue of this project."],
		[["a", "add", "nope"], "nope isn't an issue of this project."],
	];
	for (const [[dependent, op, blocker], why] of cases) {
		const { runs, run } = linking();
		const r = await issue([dependent, "blocked-by", op, blocker], run);
		expect([dependent, blocker, r.code, r.out, r.err[0].startsWith(why), r.err[0].endsWith("Nothing changed.")]).toEqual([dependent, blocker, 1, [], true, true]);
		expect(runs.map((c) => c[1])).toEqual(["list"]);
	}
	// usage: a bad op, a qualified blocker to add, a missing argument: nothing read or run
	for (const argv of [["a", "blocked-by", "toggle", "b"], ["a", "blocked-by", "add", "docs#d12"], ["a", "blocked-by", "add"], ["a#b", "blocked-by", "add", "c"]]) {
		const r = await issue(argv, () => { throw new Error("ran"); });
		expect(r.code).toBe(2);
	}
	// a failed edit fails the command
	const failed = await issue(["c", "blocked-by", "add", "epic"], (cmd) => (cmd[1] === "edit" ? { code: 1, out: "", err: "edit refused" } : linking().run(cmd)));
	expect([failed.code, failed.err[0]]).toEqual([1, "roundhouse issue: kata edit c: edit refused"]);
});

test("issue blocked-by tells a local issue from another project's with the same short id, on kata's real shape", async () => {
	const at = (project, id) => ({ short_id: id, project, qualified_id: `${project}#${id}`, status: "open" });
	// local a123 and b123; b123 is blocked only by other#a123; c1 has both a123s; x1 -> x2 -> other#x1 (never back to local x1)
	const listed = [
		{ ...at("local", "a123") },
		{ ...at("local", "b123"), blocked_by: [at("other", "a123")] },
		{ ...at("local", "c1"), blocked_by: [at("local", "a123"), at("other", "a123")] },
		{ ...at("local", "x1") },
		{ ...at("local", "x2"), blocked_by: [at("other", "x1")] },
	];
	const linkingReal = () => {
		const runs = [];
		return { runs, run: (cmd) => { runs.push(cmd); return cmd[1] === "list" ? { code: 0, out: JSON.stringify({ issues: listed }), err: "" } : { code: 0, out: "", err: "" }; } };
	};
	const list = ["kata", "list", "--status", "all", "--limit", "0", "--json"];
	const ok = [
		[["b123", "add", "a123"], "a123 now blocks b123.", ["kata", "edit", "b123", "--blocked-by", "a123"]], // not a duplicate
		[["a123", "add", "b123"], "b123 now blocks a123.", ["kata", "edit", "a123", "--blocked-by", "b123"]], // not a cycle
		[["x1", "add", "x2"], "x2 now blocks x1.", ["kata", "edit", "x1", "--blocked-by", "x2"]], // other#x1 isn't local x1
		[["b123", "rm", "other#a123"], "other#a123 no longer blocks b123.", ["kata", "edit", "b123", "--remove-blocked-by", "other#a123"]],
		[["c1", "rm", "a123"], "a123 no longer blocks c1.", ["kata", "edit", "c1", "--remove-blocked-by", "a123"]],
		[["c1", "rm", "other#a123"], "other#a123 no longer blocks c1.", ["kata", "edit", "c1", "--remove-blocked-by", "other#a123"]],
	];
	for (const [[dependent, op, blocker], out, edit] of ok) {
		const { runs, run } = linkingReal();
		expect(await issue([dependent, "blocked-by", op, blocker], run)).toEqual({ code: 0, out: [out], err: [] });
		expect(runs).toEqual([list, edit]);
	}
	const refused = [
		[["b123", "rm", "a123"], "a123 no longer blocks b123."], // stale: only other#a123 blocks it
		[["a123", "rm", "other#a123"], "other#a123 no longer blocks a123."],
		[["c1", "add", "a123"], "a123 already blocks c1."],
	];
	for (const [[dependent, op, blocker], why] of refused) {
		const { runs, run } = linkingReal();
		const r = await issue([dependent, "blocked-by", op, blocker], run);
		expect([r.code, r.out, r.err]).toEqual([1, [], [`${why} Nothing changed.`]]);
		expect(runs).toEqual([list]);
	}
	// a true cycle through local issues is still refused
	const cyc = [...listed, { ...at("local", "y1"), blocked_by: [at("local", "b123")] }];
	const r = await issue(["b123", "blocked-by", "add", "y1"], (cmd) => ({ code: 0, out: JSON.stringify({ issues: cyc }), err: "" }));
	expect([r.code, r.err[0]]).toEqual([1, "That would make a cycle: b123 already comes before y1. Nothing changed."]);
});

// The Publication editor's read and write: main's config, kata's list and the plans the loop kept, in a temp checkout. kata
// keeps the issues' metadata and revision as kata does: a meta set or unset moves the revision, and its --if-match refuses
// another (exit 6). hook(cmd, issues) runs before each meta write: what returns { code, err } answers it instead.
const publishing = (plans = {}, hook = () => null) => {
	const root = mkdtempSync(join(tmpdir(), "rh-pub-"));
	mkdirSync(join(root, ".git"));
	mkdirSync(join(root, ".roundhouse"));
	writeFileSync(join(root, ".roundhouse/config.json"), JSON.stringify({ check: "true", publish: "merge-request" }));
	const env = { HOME: root, XDG_STATE_HOME: join(root, "xdg") };
	const state = identify(root, env);
	mkdirSync(join(state, "plans"), { recursive: true });
	for (const [id, p] of Object.entries(plans)) writeFileSync(join(state, "plans", `${id}.json`), JSON.stringify(p));
	const issues = [
		{ short_id: "ep1", title: "Account recovery", status: "open", labels: [], parent: null, metadata: { "publication.integration": "epic" }, revision: 7 },
		{ short_id: "kid", title: "Split the lexer", status: "open", labels: [], parent: { short_id: "ep1" }, metadata: {}, revision: 3 },
	];
	const runs = [];
	const run = (cmd) => {
		runs.push(cmd);
		if (cmd[0] === "git" && cmd.includes("--git-common-dir")) return { code: 0, out: `${join(root, ".git")}\n`, err: "" };
		if (cmd[0] === "git" && cmd[1] === "ls-files") return { code: 0, out: "", err: "" };
		if (cmd[0] === "git" && cmd[1] === "rev-parse") return { code: cmd.at(-1) === "refs/heads/taken" ? 0 : 1, out: "", err: "" };
		if (cmd[0] === "git") return { code: 1, out: "", err: "no worktrees here" };
		if (cmd[1] === "list") return { code: 0, out: JSON.stringify({ issues }), err: "" };
		if (cmd[1] === "meta") return metaWrite(issues, cmd, hook);
		return kata(cmd);
	};
	return { root, runs, run, issues, env };
};
function metaWrite(issues, cmd, hook) {
	const forced = hook(cmd, issues);
	if (forced) return { out: "", ...forced };
	const i = issues.find((x) => x.short_id === cmd[3]), m = cmd.indexOf("--if-match");
	if (m > 0 && cmd[m + 1] !== String(i.revision)) return { code: 6, out: "", err: `{"error":{"code":"revision_conflict","message":"revision_conflict: revision conflict: issue revision is ${i.revision}","exit_code":6}}` };
	i.metadata = { ...i.metadata };
	if (cmd[2] === "set") i.metadata[cmd[4]] = cmd[5];
	else delete i.metadata[cmd[4]];
	i.revision++;
	return { code: 0, out: JSON.stringify({ issue: i, changed: true }), err: "" };
}
// Another writer's guarded write, as kata would apply it.
const other = (issues, id, key, value) => metaWrite(issues, ["kata", "meta", "set", id, key, value], () => null);
const pubOf = async (fx, id) => JSON.parse((await issue([id, "--json"], fx.run, fx.env)).out.join("")).publication;
const metaOf = (fx) => fx.runs.filter((c) => c[1] === "meta").map((c) => c.slice(2, c.indexOf("--if-match")));

test("issue --json carries the publication as the loop would plan it, and a kept plan as fixed", async () => {
	const fx = publishing();
	const p = JSON.parse((await issue(["kid", "--json"], fx.run, fx.env)).out.join("")).publication;
	expect(p).toMatchObject({ role: "child", path: "epic/ep1", source: "Inherited from Account recovery", editor: { id: "ep1", parent: true } });
	const kept = publishing({ kid: { integration: "issue", publish: "merge", autoMerge: false, base: "main", at: "2026-12-01T00:00:00Z", from: {} } });
	expect(JSON.parse((await issue(["kid", "--json"], kept.run, kept.env)).out.join("")).publication).toMatchObject({ source: "Fixed at start", line: "Merge this issue into main", editor: null });
	// a config that can't be read is said, not an empty publication
	writeFileSync(join(fx.root, ".roundhouse/config.json"), JSON.stringify({ check: "true", publish: "pr" }));
	expect(JSON.parse((await issue(["kid", "--json"], fx.run, fx.env)).out.join("")).publication.error).toContain('publish "pr" is no longer a value');
});

test("issue publication writes the changed choices as you, only on the editor's own issue and current digest", async () => {
	const fx = publishing();
	const rev = JSON.parse((await issue(["kid", "--json"], fx.run, fx.env)).out.join("")).publication.editor.rev;
	fx.runs.length = 0;
	const ok = await issue(["ep1", "publication", "--rev", rev, "--branch", "feature/WEB-142", "--auto-merge", "false"], fx.run, { ...fx.env, KATA_AUTHOR: "generator" });
	expect([ok.code, ok.out, ok.err]).toEqual([0, ["Saved ep1's publication."], []]);
	const saved = JSON.stringify({ integration: "epic", publish: null, autoMerge: false, branch: "feature/WEB-142" });
	expect(fx.runs.filter((c) => c[1] === "meta")).toEqual([["kata", "meta", "set", "ep1", "publication.save", saved, "--if-match", "7", "--json"],
		["kata", "meta", "set", "ep1", "publication.autoMerge", "false", "--if-match", "8", "--json"], ["kata", "meta", "set", "ep1", "publication.branch", "feature/WEB-142", "--if-match", "9", "--json"],
		["kata", "meta", "unset", "ep1", "publication.save", "--if-match", "10", "--json"]]);
	expect(fx.issues[0].metadata).toEqual({ "publication.integration": "epic", "publication.autoMerge": "false", "publication.branch": "feature/WEB-142" });
	// stale: a digest from before a change, or an issue that isn't the editor's own (a child inheriting its epic's)
	for (const [id, r] of [["ep1", "0000000000000000"], ["kid", (await pubOf(fx, "kid")).editor.rev]]) {
		fx.runs.length = 0;
		const stale = await issue([id, "publication", "--rev", r, "--publish", "merge"], fx.run, fx.env);
		expect([stale.code, stale.err[0]]).toEqual([1, `${id}'s publication changed since it was shown: nothing changed. Look at it again and save once more.`]);
		expect(fx.runs.filter((c) => c[1] === "meta")).toEqual([]);
	}
	// a branch someone else has, refused before any write; a usage error runs nothing
	fx.runs.length = 0;
	const taken = await issue(["ep1", "publication", "--rev", (await pubOf(fx, "kid")).editor.rev, "--branch", "taken"], fx.run, fx.env);
	expect([taken.code, taken.err[0]]).toEqual([1, "a branch named taken already exists: roundhouse won't take over a branch it didn't make. Choose another name: nothing changed."]);
	expect(fx.runs.filter((c) => c[1] === "meta")).toEqual([]);
	for (const argv of [["ep1", "publication", "--publish", "merge"], ["ep1", "publication", "--rev", rev], ["ep1", "publication", "--rev", rev, "--colour", "red"]]) expect((await issue(argv, () => { throw new Error("ran"); })).code).toBe(2);
	expect(readFileSync(join(fx.root, ".roundhouse/config.json"), "utf8")).toBe(JSON.stringify({ check: "true", publish: "merge-request" })); // never the config
});

// ep1 is an epic on the project's defaults (merge-request); the save makes it merge directly on its own branch.
const DIRECT = ["--publish", "merge", "--branch", "feature/direct"];

test("issue publication stopped between its writes: every reader plans the whole decision, and saving again finishes it", async () => {
	const DEFAULTS = { integration: "issue", publish: "merge-request", autoMerge: false, push: true };
	const plans = [];
	const fx = publishing({}, (cmd, issues) => {
		// the loop's admission between writes: the inherited child's plan from the issues as they stand now
		const [ep1, kid] = issues;
		const { plan } = resolvePlan(DEFAULTS, [{ id: "kid", metadata: choicesOf(kid.metadata), parent: false }, { id: "ep1", metadata: choicesOf(ep1.metadata), parent: true }]);
		plans.push(`${plan.publish} on ${plan.base}`);
		return cmd[4] === "publication.branch" && !fx.retry ? { code: 1, err: "kata: can't reach the kata daemon" } : null;
	});
	const rev = (await pubOf(fx, "kid")).editor.rev;
	expect(await pubOf(fx, "kid")).toMatchObject({ publish: "merge-request", path: "epic/ep1" });
	const r = await issue(["ep1", "publication", "--rev", rev, ...DIRECT], fx.run, fx.env);
	expect([r.code, r.err]).toEqual([1, ["roundhouse issue: kata meta set: kata: can't reach the kata daemon: the save stopped before it finished. ep1's publication stands whole as its newest save decided: look at it again and save once more to finish it."]]);
	// before the decision, then before publish and before the branch (which failed): the old plan or the whole new one
	expect(plans).toEqual(["merge-request on epic/ep1", "merge on feature/direct", "merge on feature/direct"]);
	expect(fx.issues[0].metadata).toMatchObject({ "publication.publish": "merge" }); // half the per-key writes
	expect(fx.issues[0].metadata["publication.branch"]).toBeUndefined();
	// the child, as the inspector and as the loop read it: the whole decision, never merge on epic/ep1
	expect(await pubOf(fx, "kid")).toMatchObject({ publish: "merge", path: "feature/direct", editor: { id: "ep1", unfinished: expect.stringContaining("Save again") } });
	const show = async (ref) => { const i = fx.issues.find((x) => x.short_id === ref); return { issue: i, children: fx.issues.filter((x) => x.parent?.short_id === ref), links: i.parent ? [{ type: "parent", from: { short_id: ref }, to: i.parent }] : [] }; };
	expect(resolvePlan(DEFAULTS, await issueChain(show, "kid")).plan).toMatchObject({ publish: "merge", base: "feature/direct" });
	// a complete retry, as the editor sends it: every shown choice, against the digest shown now
	fx.retry = true;
	fx.runs.length = 0;
	const again = await issue(["ep1", "publication", "--rev", (await pubOf(fx, "kid")).editor.rev, "--integration", "epic", ...DIRECT], fx.run, fx.env);
	expect([again.code, again.err]).toEqual([0, []]);
	expect(metaOf(fx)).toEqual([["set", "ep1", "publication.save", JSON.stringify({ integration: "epic", publish: "merge", autoMerge: null, branch: "feature/direct" })],
		["set", "ep1", "publication.branch", "feature/direct"], ["unset", "ep1", "publication.save"]]);
	expect(fx.issues[0].metadata).toEqual({ "publication.integration": "epic", "publication.publish": "merge", "publication.branch": "feature/direct" });
	expect((await pubOf(fx, "kid")).editor.unfinished).toBeNull();
});

test("issue publication: a competing save on the same digest never overwrites the newer decision", async () => {
	// two editors opened on one digest; the first saves, the second's then is stale and writes nothing
	const fx = publishing();
	const rev = (await pubOf(fx, "kid")).editor.rev;
	expect((await issue(["ep1", "publication", "--rev", rev, ...DIRECT], fx.run, fx.env)).code).toBe(0);
	fx.runs.length = 0;
	const late = await issue(["ep1", "publication", "--rev", rev, "--auto-merge", "true"], fx.run, fx.env);
	expect([late.code, late.err[0], metaOf(fx)]).toEqual([1, "ep1's publication changed since it was shown: nothing changed. Look at it again and save once more.", []]);
	// interleaved: the other save's decision lands after this one read the issue but before its first write
	const race = publishing({}, (cmd, issues) => (cmd[4] === "publication.save" && cmd[2] === "set" && !race.done ? (race.done = true, other(issues, "ep1", "publication.save", JSON.stringify({ integration: "epic", publish: "merge", autoMerge: null, branch: null })), null) : null));
	const racing = await issue(["ep1", "publication", "--rev", (await pubOf(race, "kid")).editor.rev, "--auto-merge", "true"], race.run, race.env);
	expect([racing.code, racing.err[0]]).toEqual([1, "ep1's publication changed since it was shown: nothing changed. Look at it again and save once more."]);
	expect(JSON.parse(race.issues[0].metadata["publication.save"])).toMatchObject({ publish: "merge" }); // the other decision stands
	// a newer save taking over mid-write stops the older one at its next write: the newer decision stands whole
	const mid = publishing({}, (cmd, issues) => (cmd[4] === "publication.publish" && !mid.done ? (mid.done = true, other(issues, "ep1", "publication.save", JSON.stringify({ integration: "epic", publish: "merge-request", autoMerge: true, branch: null })), null) : null));
	const stopped = await issue(["ep1", "publication", "--rev", (await pubOf(mid, "kid")).editor.rev, ...DIRECT], mid.run, mid.env);
	expect([stopped.code, stopped.err[0]]).toEqual([1, "ep1 changed while it was saved: the save stopped before it finished. ep1's publication stands whole as its newest save decided: look at it again and save once more to finish it."]);
	expect(mid.issues[0].metadata["publication.publish"]).toBeUndefined();
	expect(await pubOf(mid, "kid")).toMatchObject({ publish: "merge-request", path: "epic/ep1" });
});
