// apps/tui/ops.ts and apps/tui/inspector.ts: the CLI the inspector runs (argv, cwd, narrowing, refusals) and what it shows
// (blocks per tab, criteria findings, publication editor), against shapes `roundhouse issue --json` / `findings --json` print.
import { describe, expect, test } from "bun:test";
import { items, blocks, pubChanges, pubEditor } from "../../../apps/tui/inspector.ts";
import { checkoutFor, detailOf, findingsOf, issueOps } from "../../../apps/tui/ops.ts";

const P = "11111111-1111-4111-8111-111111111111";
const attempt = (o) => ({ run: "r1", role: "generator", label: "Implementation", cause: null, start: "2026-12-01T10:00:00.000Z", end: "2026-12-01T10:30:00.000Z", ran: 1800000, running: false,
	outcome: "Closed", cost: 0.4, model: "gpt:high", message: "Done.", blocker: null, commit: "abc", evidence: [], criteria: [], worktree: null, notes: [], ...o });
const editor = (o = {}) => ({ id: "p1", title: "Parent", parent: true, rev: "rev1", own: { integration: null, publish: null, autoMerge: null, branch: null }, inherit: { integration: "issue", publish: "merge", autoMerge: false, branch: null }, unfinished: null, ...o });
const pub = (e) => ({ rev: "r", integration: "issue", publish: "merge", autoMerge: false, role: "issue", branch: null, frozen: null, source: "Project defaults", path: null, line: "Merges to main.", problem: null, editor: e, locked: null });
const detail = (o = {}) => ({
	id: "p1", title: "Parent", status: "todo", attention: null, owner: "andy", priority: "p1", labels: ["ui", "api"], created: null, updated: null, closed: null, branch: null, parent: null,
	children: [{ id: "c1", title: "Child", closed: true, note: "Done" }, { id: "c2", title: "Open child", ticket: "todo" }],
	criteria: [{ id: "k1", title: "Shows rows", state: "needs-work", label: "Needs work" }, { id: "k2", title: "Keeps order", state: "passed", label: "Passed" }],
	checklists: { counts: {}, sections: [] }, blockedBy: [{ id: "b1", title: "Blocker", open: true }], blocks: [], attachments: [],
	body: "# Plan\n\nline one\nline two", bodyMd: [],
	comments: [
		{ id: "u1", ref: "c:aa", author: "andy", at: "2026-12-01T09:00:00Z", body: "First\nsecond line", reply: null },
		{ id: "u2", ref: "c:bb", author: "bot", at: "2026-12-01T10:00:00Z", body: "Answer", reply: { id: "u1", ref: "c:aa", kind: "reply", author: "andy", body: "First" } }],
	history: { attempts: [attempt({}), attempt({ run: "r2", label: "Review", outcome: "Changes requested", cost: null, model: null, message: null, ran: null })], ran: 1800000, cost: 0.4, unknownCost: 1 },
	publication: pub(editor()), ...o });
const round = (n, o) => ({ op: `o${n}`, round: n, attempt: `eval-${n}`, commit: "0123456789abcdef", result: "failed", reason: `reason ${n}`, subject: {}, evidence: [{ kind: "command", command: "bun test", exit: 1 }], at: "2026-12-02T11:30:00Z", stale: false, ...o });
const findings = () => ({ issue: "p1", ledger: null, owners: [{ id: "p1", uid: "u", kind: "issue", state: "open", digest: "d", rounds: [] },
	{ id: "k1", uid: "uk1", kind: "criterion", state: "active", digest: "d", rounds: [round(1, { stale: true, reason: "old" }), round(2, { reason: "newer", evidence: [{ kind: "attachment", name: "shot.png" }] })] }] });
const view = (o = {}) => ({ row: null, detail: detailOf(detail()), detailError: null, findings: findingsOf(findings()), findingsError: null, expanded: [], ...o });
const texts = (bs) => bs.map((b) => b.text).join("\n");

describe("issue ops", () => {
	const fake = (r) => { const calls = []; return { calls, ops: issueOps({ run: async (cmd, o) => { calls.push([cmd, o.cwd]); return { code: 0, signal: null, out: "", err: "", timedOut: false, ...r(cmd) }; }, cwd: "/p", project: P, env: {}, roundhouse: ["rh"] }) }; };

	test("runs the CLI in the checkout, bound to the project's id, and narrows the detail and findings", async () => {
		const { calls, ops } = fake((c) => ({ out: JSON.stringify(c.includes("findings") ? findings() : detail()) }));
		const d = await ops.detail("p1"), f = await ops.findings("p1");
		expect(calls).toEqual([[["rh", "issue", "--project", P, "p1", "--json"], "/p"], [["rh", "issue", "--project", P, "p1", "findings", "--json"], "/p"]]);
		expect(d.ok && d.detail.comments[1].reply).toEqual({ ref: "c:aa", kind: "reply", author: "andy", body: "First" });
		expect(f.ok && f.findings.owners[1].rounds[1].evidence).toEqual(["shot.png"]);
	});

	test("malformed answers are errors, never casts", async () => {
		expect(await fake(() => ({ out: "not json" })).ops.detail("p1")).toMatchObject({ ok: false });
		expect(await fake(() => ({ out: JSON.stringify({ ...detail(), comments: [{ body: 3 }] }) })).ops.detail("p1")).toMatchObject({ ok: false });
		expect(await fake(() => ({ out: JSON.stringify({ issue: "p1", owners: [{ id: "k", kind: "criterion", state: "x", rounds: [{ round: 1 }] }] }) })).ops.findings("p1")).toMatchObject({ ok: false });
		expect(await fake(() => ({ out: "[1]" })).ops.labels()).toMatchObject({ ok: false });
	});

	test("a refusal's stderr is the error; no stderr says the exit code", async () => {
		const stale = "p1's publication changed since it was shown: nothing changed. Look at it again and save once more.";
		expect(await fake(() => ({ code: 1, err: `${stale}\n` })).ops.publication("p1", "rev1", { publish: "merge-request" })).toEqual({ ok: false, error: stale });
		const cycle = "b would depend on itself through a cycle. Nothing changed.";
		expect(await fake(() => ({ code: 1, err: cycle })).ops.link("add", "a", "b")).toEqual({ ok: false, error: cycle });
		expect(await fake(() => ({ code: 3 })).ops.label("p1", "add", "x")).toEqual({ ok: false, error: "exit 3" });
	});

	test("edits send the argv the CLI takes", async () => {
		const { calls, ops } = fake(() => ({ out: "Posted.\n" }));
		expect(await ops.comment("p1", "hi", "c:aa")).toEqual({ ok: true, message: "Posted." });
		await ops.comment("p1", "hi", null);
		await ops.label("p1", "rm", "ui");
		await ops.link("add", "blocker", "dep");
		await ops.publication("p1", "rev1", { autoMerge: "true", branch: "inherit", integration: "epic" });
		expect(calls.map((c) => c[0].slice(2))).toEqual([["--project", P, "p1", "comment", "-m", "hi", "--reply", "c:aa"], ["--project", P, "p1", "comment", "-m", "hi"], ["--project", P, "p1", "label", "rm", "ui"],
			["--project", P, "dep", "blocked-by", "add", "blocker"], ["--project", P, "p1", "publication", "--rev", "rev1", "--integration", "epic", "--auto-merge", "true", "--branch", "inherit"]]);
	});
});

describe("where the inspector may read and edit", () => {
	const feed = (o = {}) => ({ state: { projects: [] }, down: null, ended: null, ...o });
	const pview = (o = {}, settings = {}) => ({ id: P, state: "fresh", problem: null, settings: { name: "ballast", path: "/p", ...settings }, ...o });

	test("a fresh view of a followed project names its checkout and id", () => {
		expect(checkoutFor(feed(), pview())).toEqual({ path: "/p", project: P });
	});

	test("disconnected, ended, unregistered, missing, stale or unread: refused with the next step, never the cached path", () => {
		const why = (f, v) => { const r = checkoutFor(f, v); expect(r).not.toHaveProperty("path"); return r.why; };
		expect(why(feed({ down: "no answer" }), pview())).toMatch(/daemon isn't answering.*nothing was read or changed.*once it reconnects/);
		expect(why(feed({ ended: "the daemon was replaced" }), pview())).toMatch(/isn't being followed \(the daemon was replaced\).*Open it again/);
		expect(why(undefined, pview())).toMatch(/isn't being followed/);
		expect(why(feed({ state: null }), pview())).toMatch(/isn't being followed/);
		expect(why(feed(), null)).toBe("This project is no longer registered: nothing was read or changed.");
		expect(why(feed(), pview({ state: "missing", problem: "/p holds another project" }))).toBe(`Its checkout is missing (/p holds another project): nothing was read or changed. Point it at where its checkout is now (roundhouse projects set ${P} --path <dir>), then try again.`);
		expect(why(feed(), pview({ state: "stale", problem: "can't read ballast" }))).toMatch(/view is stale \(can't read ballast\).*read afresh/);
		expect(why(feed(), pview({ state: "reading" }))).toMatch(/not read yet/);
		expect(why(feed(), pview({}, { path: null }))).toMatch(/checkout isn't known/);
	});
});

describe("inspector blocks", () => {
	test("issue tab: head, facts, publication, Markdown description whole, criteria, children, links", () => {
		const bs = blocks("issue", view());
		expect(bs[0]).toEqual({ kind: "text", text: "p1 · High", style: "muted" });
		expect(texts(bs)).toContain("Labels: [ui] [api]");
		expect(texts(bs)).toContain("Publication · Project defaults");
		expect(bs.find((b) => b.kind === "markdown").text).toBe("# Plan\n\nline one\nline two");
		expect(texts(bs)).toContain("Children 1/2");
		expect(texts(bs)).toContain("Open child · To do");
		expect(texts(bs)).toContain("Blocker · Open");
	});

	test("criteria open in place to findings by round: current vs stale, earlier rounds after", () => {
		const closed = blocks("issue", view());
		expect(items(closed)).toEqual(["criterion:k1", "criterion:k2"]);
		expect(texts(closed)).not.toContain("Round 2");
		const open = blocks("issue", view({ expanded: ["criterion:k1"] }));
		const t = texts(open);
		expect(t).toContain("Round 2 · Failed · current");
		expect(t).toContain("Evidence: shot.png");
		expect(t).toContain("Commit 0123456789ab · Evaluator eval-2");
		expect(t.indexOf("Round 2")).toBeLessThan(t.indexOf("Earlier rounds"));
		expect(t.indexOf("Earlier rounds")).toBeLessThan(t.indexOf("Round 1 · Failed · stale"));
		expect(t).toContain("Evidence: bun test (exit 1)");
	});

	test("findings still loading or failed say so inside an open criterion", () => {
		expect(texts(blocks("issue", view({ expanded: ["criterion:k1"], findings: null })))).toContain("Reading findings…");
		expect(texts(blocks("issue", view({ expanded: ["criterion:k1"], findings: null, findingsError: "kata is down" })))).toContain("kata is down");
	});

	test("comments: oldest first, each selectable by its ref, a reply quotes its target, newlines kept", () => {
		const bs = blocks("comments", view());
		expect(items(bs)).toEqual(["c:aa", "c:bb"]);
		expect(bs[0].text).toBe("andy · 2026-12-01 09:00\nFirst\nsecond line");
		expect(bs[1].text).toBe("bot · 2026-12-01 10:00\n  Replying to andy: First second line\nAnswer");
	});

	test("history: attempts newest first as items; unknown cost, time and model are not drawn as zero", () => {
		const bs = blocks("history", view());
		expect(bs[0].text).toBe("2 finished sessions · 30 min · $0.40 + 1 unknown");
		expect(items(bs)).toEqual(["attempt:r1", "attempt:r2"]);
		expect(bs[1].text).toBe("Implementation · Closed · 30 min · $0.40 · gpt:high\nDone.");
		expect(bs[2].text).toBe("Review · Changes requested · time unknown · cost unknown · model not recorded");
		expect(texts(bs)).not.toContain("$0.00");
		expect(blocks("history", view({ detail: detailOf(detail({ history: null })) }))[0].text).toContain("unknown");
	});

	test("before the detail arrives: the read's error, else reading", () => {
		const row = { issue: "p1", title: "Parent" };
		expect(blocks("issue", view({ detail: null, row, detailError: "boom" }))).toEqual([{ kind: "text", text: "p1", style: "muted" }, { kind: "text", text: "Parent", style: "title" }, { kind: "text", text: "boom", style: "warn" }]);
		expect(blocks("comments", view({ detail: null }))).toEqual([{ kind: "text", text: "Reading…", style: "muted" }]);
	});
});

describe("publication editor", () => {
	const model = (e, draft) => pubEditor(detailOf(detail({ publication: pub(e) })), draft);
	const keys = (m) => m.fields.map((f) => f.key);

	test("Integration only for a parent, Auto-merge for a merge request, the branch for an epic", () => {
		expect(keys(model(editor()))).toEqual(["integration", "publish"]);
		expect(keys(model(editor({ parent: false })))).toEqual(["publish"]);
		expect(keys(model(editor({ parent: false, own: { integration: "issue", publish: null, autoMerge: null, branch: null } })))).toEqual(["integration", "publish"]);
		expect(keys(model(editor(), { publish: "merge-request" }))).toEqual(["integration", "publish", "autoMerge"]);
		expect(keys(model(editor(), { integration: "epic" }))).toEqual(["integration", "publish", "branch"]);
		expect(keys(model(editor({ parent: false }), { integration: "epic" }))).toEqual(["publish"]);
	});

	test("fields carry the own choice or inherit, with the inherited value in its label", () => {
		const m = model(editor({ own: { integration: "epic", publish: null, autoMerge: null, branch: "epic/x" } }));
		expect(m.fields[0]).toMatchObject({ key: "integration", value: "epic" });
		expect(m.fields[1]).toMatchObject({ key: "publish", value: "inherit", choices: [{ id: "inherit", label: "Inherit (merge)" }, { id: "merge", label: "merge" }, { id: "merge-request", label: "merge-request" }] });
		expect(m.fields[2]).toMatchObject({ key: "branch", value: "epic/x", choices: [] });
	});

	test("no editor says why", () => {
		expect(pubEditor(detailOf(detail({ publication: { ...pub(null), locked: "Its plan is already fixed." } })))).toEqual({ why: "Its plan is already fixed." });
		expect(pubEditor(detailOf(detail({ publication: { error: "bad config" } })))).toEqual({ why: "Can't read the publication: bad config" });
		expect(pubEditor(detailOf(detail({ publication: null })))).toHaveProperty("why");
	});

	test("changes are only differences, as the CLI flags take them", () => {
		const m = model(editor({ own: { integration: "epic", publish: "merge-request", autoMerge: false, branch: "epic/x" } }));
		expect(pubChanges(m, {})).toEqual({});
		expect(pubChanges(m, { integration: "epic", branch: " epic/x " })).toEqual({});
		expect(pubChanges(m, { autoMerge: "on", branch: "" })).toEqual({ autoMerge: "true", branch: "inherit" });
		expect(pubChanges(m, { publish: "inherit" })).toEqual({ publish: "inherit" }); // inherited publish is merge: autoMerge hides
		expect(pubChanges(m, { integration: "issue", autoMerge: "on" })).toEqual({ integration: "issue", autoMerge: "true" });
	});

	test("an unfinished save sends every shown field again", () => {
		const m = model(editor({ unfinished: "A save stopped" }));
		expect(pubChanges(m, {})).toEqual({ integration: "inherit", publish: "inherit" });
	});
});
