// The Criterion contract (src/issues/criteria.ts) and its CLI read, `roundhouse issue <id> criteria --json`, on a fake kata.
import { expect, test } from "bun:test";
import { bodyChecklist, criteriaView, criterionDigest, requirementsDigest } from "../../../src/issues/criteria.ts";
import { normalizeShow } from "../../../src/issues/status.ts";
import { main } from "../../../src/issues/issue.ts";

const PROJECT = "01PROJECT";
const crit = (uid, title, extra = {}) => ({ uid, short_id: uid.slice(-4).toLowerCase(), project_uid: PROJECT, title, body: "", status: "open", revision: 3, content_revision: 2, labels: ["acceptance"], ...extra });
const show = (children, issue = {}) => normalizeShow({ issue: { uid: "01ISSUE", short_id: "iss1", project_uid: PROJECT, title: "Login", body: "Do it.", revision: 7, content_revision: 4, ...issue }, children });

test("digests change on a meaningful edit to title, body, whitespace or code, never on line endings or checkmarks", () => {
	const d = criterionDigest("Valid link signs in", "- [ ] case a\n```\n- [x] literal\n```\n");
	expect(d).toMatch(/^sha256:[0-9a-f]{64}$/);
	expect(criterionDigest("Valid link signs in", "- [X] case a\r\n```\r\n- [x] literal\r\n```\r\n")).toBe(d);
	for (const [t, b] of [["Valid link signs in.", "- [ ] case a\n```\n- [x] literal\n```\n"], ["Valid link signs in", "- [ ] case b\n```\n- [x] literal\n```\n"],
		["Valid link signs in", "- [ ]  case a\n```\n- [x] literal\n```\n"], ["Valid link signs in", "- [ ] case a\n```\n- [ ] literal\n```\n"]]) expect(criterionDigest(t, b)).not.toBe(d);
	// separate fields: moving text between title and body is a change, and the parent's digest is its own domain
	expect(criterionDigest("ab", "c")).not.toBe(criterionDigest("a", "bc"));
	expect(requirementsDigest("Valid link signs in", "")).not.toBe(criterionDigest("Valid link signs in", ""));
});

test("the view is the same whatever kata's order, comments or attachments; membership is the sorted active set", () => {
	const a = crit("01A", "Signs in"), b = crit("01B", "No reuse", { body: "Two sessions." });
	const one = criteriaView(show([b, a])), two = criteriaView({ ...show([a, b]), comments: [{ body: "looks fine" }] });
	expect(two).toEqual(one);
	expect(one.active).toEqual([{ uid: "01A", digest: criterionDigest("Signs in", "") }, { uid: "01B", digest: criterionDigest("No reuse", "Two sessions.") }]);
	expect([one.source, one.issue, one.requirementsDigest]).toEqual(["criteria", { id: "iss1", uid: "01ISSUE", project: PROJECT, revision: 7, contentRevision: 4, title: "Login" }, requirementsDigest("Login", "Do it.")]);
	expect(one.criteria.map((c) => [c.uid, c.project, c.revision, c.contentRevision, c.state])).toEqual([["01A", PROJECT, 3, 2, "active"], ["01B", PROJECT, 3, 2, "active"]]);
});

test("body-only, mixed, passed, retired, malformed and Task children each read explicitly", () => {
	// no Criterion: the body is the contract, an empty list that was read
	const bodyOnly = criteriaView(show([], { body: "## Acceptance\n\n- [ ] works\n" }));
	expect([bodyOnly.source, bodyOnly.criteria, bodyOnly.active, bodyOnly.mixed, bodyOnly.bodyChecklist]).toEqual(["body", [], [], false, 1]);
	// Criteria beside a body checklist: mixed, the records stay the contract
	const mixed = criteriaView(show([crit("01A", "Signs in")], { body: "## Acceptance\n\n- [x] Signs in\n- [ ] extra\n" }));
	expect([mixed.source, mixed.mixed, mixed.bodyChecklist, mixed.active.length]).toEqual(["criteria", true, 2, 1]);
	const kids = [
		crit("01A", "Passed", { status: "closed", closed_reason: "done" }),
		crit("01B", "Dropped", { status: "closed", closed_reason: "wontfix" }),
		crit("01C", "Conflicting", { labels: ["acceptance", "source"] }),
		{ uid: "01D", short_id: "tsk1", title: "A step", status: "open", labels: ["task"], metadata: { "roundhouse.kind": "task", "roundhouse.role": "generator", "roundhouse.version": "1" } },
		{ uid: "01E", short_id: "sub1", title: "A deliverable", status: "open" },
	];
	const v = criteriaView(show(kids));
	expect(v.criteria.map((c) => [c.uid, c.state, c.closed])).toEqual([["01A", "active", { reason: "done" }], ["01B", "retired", { reason: "wontfix" }], ["01C", "malformed", null]]);
	expect(v.criteria[2].problem).toContain("acceptance and source");
	expect(v.active.map((a) => a.uid)).toEqual(["01A"]);
	// every Criterion retired: no active requirement record, so the body is the contract again; the retired one keeps its history
	const retired = criteriaView(show([kids[1]]));
	expect([retired.source, retired.criteria.length]).toEqual(["body", 1]);
});

test("bodyChecklist reads only a top-level ## Acceptance checklist, not fenced examples or other sections", () => {
	expect(bodyChecklist("## Acceptance\n- [ ] a\n- [x] b\n  - [ ] nested\n## Notes\n- [ ] not one\n")).toBe(2);
	expect(bodyChecklist("```md\n## Acceptance\n- [ ] example\n```\n")).toBe(0);
	expect(bodyChecklist("## Acceptance\n\nProse only.\n")).toBe(0);
});

// the CLI: kata show answers from SHOWN; a missing id answers kata's not-found (exit 4)
const notFound = { code: 4, out: "", err: JSON.stringify({ error: { kind: "not_found", message: "not found" } }) };
const cli = async (argv, shown) => {
	const out = [], err = [];
	const run = async (cmd) => {
		if (cmd[0] !== "kata" || cmd[1] !== "show") return { code: 1, out: "", err: "no git here" };
		const s = shown[cmd[2]];
		return typeof s === "function" ? s() : s ? { code: 0, out: JSON.stringify(s), err: "" } : notFound;
	};
	const code = await main({ argv: ["issue", ...argv], env: {}, run, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
	return { code, out, err };
};

test("issue criteria --json prints source, revisions and digests, and the departed records a handoff once named", async () => {
	const handoff = { commit: "a".repeat(40), acceptance: ["0001", "gone", "flky", "0002"], evidence: [], blocker: null };
	const shown = {
		iss1: { issue: { uid: "01ISSUE", short_id: "iss1", project_uid: PROJECT, title: "Login", body: "Do it.", revision: 9, metadata: { "work.handoff": handoff } }, children: [crit("010001", "Signs in")] },
		// kata show's real shape: the parent beside the issue, not on it
		"0002": { issue: { uid: "010002", short_id: "0002", project_uid: "01OTHER", title: "No reuse" }, parent: { short_id: "else", qualified_id: "other#else" } },
		flky: () => ({ code: 1, out: "", err: "kata: daemon timed out\n" }),
	};
	const r = await cli(["iss1", "criteria", "--json"], shown);
	expect([r.code, r.err]).toEqual([0, []]);
	const v = JSON.parse(r.out[0]);
	expect([v.version, v.source, v.issue.revision, v.criteria[0].revision, v.active]).toEqual([1, "criteria", 9, 3, [{ uid: "010001", digest: criterionDigest("Signs in", "") }]]);
	expect(v.departed).toEqual([
		{ id: "0002", state: "moved", parent: "other#else", project: "01OTHER", detail: null },
		{ id: "flky", state: "unreadable", parent: null, project: null, detail: "kata show flky: kata: daemon timed out" },
		{ id: "gone", state: "missing", parent: null, project: null, detail: null },
	]);
});

test("issue criteria --json on a failed or unreadable read exits 1 with nothing on stdout, never an empty list", async () => {
	const unknown = await cli(["zz9", "criteria", "--json"], {});
	expect([unknown.code, unknown.out]).toEqual([1, []]);
	expect(unknown.err[0]).toContain("zz9");
	const down = await cli(["iss1", "criteria", "--json"], { iss1: () => ({ code: 7, out: "", err: "kata: daemon unavailable\n" }) });
	expect([down.code, down.out, down.err]).toEqual([1, [], ["roundhouse issue: kata show iss1: kata: daemon unavailable"]]);
	const torn = await cli(["iss1", "criteria", "--json"], { iss1: { issue: { short_id: "iss1", title: "Login" }, children: { error: "partial" } } });
	expect([torn.code, torn.out]).toEqual([1, []]);
	expect((await cli(["iss1", "criteria"], {})).code).toBe(2);
});
