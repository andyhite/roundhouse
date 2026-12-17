// An issue's publication as the inspector shows it, and an edit's checks (src/publish/publication.ts), on kata list's
// shape: the same plan the loop makes (resolvePlan), worded, with where it comes from and what Edit may change.
import { expect, test } from "bun:test";
import { publicationEdit, publicationOf } from "../../../src/publish/publication.ts";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freezePlan, issueChain, resolvePlan } from "../../../src/publish/plan.ts";

const DEFAULTS = { integration: "issue", publish: "merge", autoMerge: false, push: true };
// kata list --status all --json's issues: short_id, title, status, labels, parent, metadata
const issue = (id, title, parent = null, metadata = {}, extra = {}) => ({ short_id: id, title, status: "open", labels: [], parent: parent ? { short_id: parent } : null, metadata, ...extra });
const EPIC = { "publication.integration": "epic", "publication.publish": "merge-request", "publication.autoMerge": "false", "publication.branch": "feature/WEB-142-account-recovery" };
const world = (rootMeta = EPIC, kids = {}) => [
	issue("r142", "WEB-142 · Account recovery", null, rootMeta),
	issue("q82m", "Build the recovery form", "r142", kids.q82m ?? {}),
	issue("t1", "Create single-use recovery tokens", "r142", kids.t1 ?? {}),
	issue("acc", "The form submits", "q82m", {}, { labels: ["acceptance"] }),
	issue("solo", "Fix the sidebar"),
];
const none = () => null;

test("default: an issue no one chose for lands by itself on the project's defaults", () => {
	const p = publicationOf(DEFAULTS, world({}), none, "solo");
	expect(p).toMatchObject({ integration: "issue", publish: "merge", autoMerge: false, role: "issue", branch: null, path: null,
		source: "Project defaults", line: "Merge this issue into main", frozen: null, problem: null });
	expect(p.editor).toMatchObject({ id: "solo", parent: false, own: { integration: null, publish: null, autoMerge: null, branch: null },
		inherit: { integration: "issue", publish: "merge", autoMerge: false } });
	expect(publicationOf(DEFAULTS, world({}), none, "nope")).toBeNull();
});

test("the four integration/publish combinations, and team review versus auto-merge", () => {
	const of = (meta, id = "r142") => publicationOf(DEFAULTS, world(meta), none, id);
	expect(of({})).toMatchObject({ role: "issue", line: "Merge each issue into main", path: null });
	expect(of({ "publication.publish": "merge-request" })).toMatchObject({ role: "issue", line: "A merge request per issue · Team review", source: null });
	expect(of({ "publication.publish": "merge-request", "publication.autoMerge": "true" })).toMatchObject({ line: "A merge request per issue · Auto-merge" });
	expect(of({ "publication.integration": "epic" })).toMatchObject({ role: "epic", branch: "epic/r142", path: "epic/r142 → main", line: "Merge the finished epic into main" });
	expect(of(EPIC)).toMatchObject({ role: "epic", integration: "epic", publish: "merge-request", autoMerge: false, branch: "feature/WEB-142-account-recovery",
		path: "feature/WEB-142-account-recovery → main", line: "One merge request for the epic · Team review", source: null });
	expect(of({ ...EPIC, "publication.autoMerge": "true" }).line).toBe("One merge request for the epic · Auto-merge");
	// the project's defaults choose epic integration: the parent is an epic by them
	expect(publicationOf({ ...DEFAULTS, integration: "epic" }, world({}), none, "r142")).toMatchObject({ role: "epic", source: "Project defaults" });
});

test("an inherited child integrates on its epic's branch, and its Edit changes the epic's choices", () => {
	const p = publicationOf(DEFAULTS, world(), none, "q82m");
	expect(p).toMatchObject({ role: "child", integration: "epic", branch: "feature/WEB-142-account-recovery", path: "feature/WEB-142-account-recovery",
		source: "Inherited from WEB-142 · Account recovery", line: "Integrate on the epic branch. This issue won't publish the epic." });
	expect(p.editor).toMatchObject({ id: "r142", title: "WEB-142 · Account recovery", parent: true, own: { integration: "epic", publish: "merge-request", autoMerge: false, branch: "feature/WEB-142-account-recovery" } });
	expect(p.editor.rev).toBe(publicationOf(DEFAULTS, world(), none, "r142").editor.rev);
	// a project-level publish reaches the child through the epic, not by itself
	expect(publicationOf({ ...DEFAULTS, integration: "epic" }, world({}), none, "t1")).toMatchObject({ role: "child", source: "Inherited from WEB-142 · Account recovery", path: "epic/r142" });
});

test("a conflicting nested choice can't be planned: the summary says why and Edit opens the issue's own choices", () => {
	const p = publicationOf(DEFAULTS, world(EPIC, { q82m: { "publication.publish": "merge" } }), none, "q82m");
	expect(p.problem).toContain("conflicts with epic r142");
	expect([p.role, p.line, p.editor.id, p.editor.own.publish]).toEqual(["issue", null, "q82m", "merge"]);
});

test("a plan the loop kept is fixed: shown as it was kept, with no Edit, whatever the choices say now", () => {
	const kept = { r142: { integration: "epic", publish: "merge", autoMerge: false, base: "main", epic: "r142", root: true, branch: "epic/old", at: "2026-12-01T00:00:00Z", created: true, from: {} } };
	const p = publicationOf(DEFAULTS, world(), (id) => kept[id] ?? null, "r142");
	expect(p).toMatchObject({ role: "epic", publish: "merge", path: "epic/old → main", frozen: { at: "2026-12-01T00:00:00Z" }, source: "Fixed at start", editor: null });
	expect(p.locked).toContain("stays as it is");
	// a child not yet planned: its epic's plan is fixed, so its Edit (the epic's) is locked too
	const c = publicationOf(DEFAULTS, world(), (id) => kept[id] ?? null, "q82m");
	expect([c.path, c.editor, c.locked]).toEqual(["epic/old", null, "WEB-142 · Account recovery's plan is fixed: its work started on it"]);
	expect(publicationEdit(DEFAULTS, world(), (id) => kept[id] ?? null, "r142", { publish: "merge" }).problem).toContain("stays as it is");
});

test("an edit writes only what changed: set for a value, unset for inherit", () => {
	expect(publicationEdit(DEFAULTS, world(), none, "r142", { publish: "merge", autoMerge: null }).writes).toEqual(
		[["set", "publication.publish", "merge"], ["unset", "publication.autoMerge"]]);
	expect(publicationEdit(DEFAULTS, world({}), none, "solo", { publish: "merge-request", autoMerge: true })).toEqual({
		writes: [["set", "publication.publish", "merge-request"], ["set", "publication.autoMerge", "true"]],
		save: JSON.stringify({ integration: null, publish: "merge-request", autoMerge: true, branch: null }) });
	expect(publicationEdit(DEFAULTS, world(), none, "r142", { publish: "merge-request" })).toEqual({ problem: "Nothing changed" });
});

test("an edit refuses values, targets and plans the engine can't take, before any write", () => {
	const refuse = (changes, id = "r142", w = world(), taken = () => false) => publicationEdit(DEFAULTS, w, none, id, changes, taken).problem;
	expect(refuse({ publish: "pr" })).toContain('"pr" isn\'t a value of publish');
	expect(refuse({ autoMerge: "yes" })).toContain("isn't a value of autoMerge");
	expect(refuse({ branch: "main" })).toContain("never main");
	expect(refuse({ branch: "../x" })).toContain("usable branch name");
	expect(refuse({ branch: "taken" }, "r142", world(), (b) => b === "taken")).toContain("already exists");
	expect(refuse({ integration: "epic" }, "solo")).toContain("no issues under it");
	expect(refuse({ branch: "feature/x" }, "solo")).toContain("no issues under it");
	expect(refuse({ owner: "x" })).toContain("isn't a publication choice");
	expect(refuse({ publish: "merge" }, "zz")).toContain("isn't one of this project's issues");
	expect(refuse({ publish: "merge" }, "solo", world().map((i) => (i.short_id === "solo" ? { ...i, status: "closed" } : i)))).toContain("closed");
	// merge-request pushes: a project that doesn't push can't take it
	expect(publicationEdit({ ...DEFAULTS, push: false }, world({}), none, "solo", { publish: "merge-request" }).problem).toContain("needs push true");
});

test("an edit that would leave an issue under it unplannable is refused naming it; closed and already planned ones don't count", () => {
	const w = world({}, { t1: { "publication.publish": "merge" } });
	expect(publicationEdit(DEFAULTS, w, none, "r142", { integration: "epic", publish: "merge-request" }).problem).toMatch(/^t1 \(Create single-use recovery tokens\) couldn't be planned then: .*conflicts with epic r142/);
	const closed = w.map((i) => (i.short_id === "t1" ? { ...i, status: "closed" } : i));
	expect(publicationEdit(DEFAULTS, closed, none, "r142", { integration: "epic", publish: "merge-request" }).writes).toHaveLength(2);
	const planned = (id) => (id === "t1" ? { integration: "issue", publish: "merge", autoMerge: false, base: "main", from: {} } : null);
	expect(publicationEdit(DEFAULTS, w, planned, "r142", { integration: "epic", publish: "merge-request" }).writes).toHaveLength(2);
	// the child itself can take back its own conflicting choice
	expect(publicationEdit(DEFAULTS, world(EPIC, { q82m: { "publication.publish": "merge" } }), none, "q82m", { publish: null }).writes).toEqual([["unset", "publication.publish"]]);
});

// r142 was the default issue/merge; a save made it an epic with one merge request and its own branch, and stopped after
// its decision and its first per-key write (integration), before publish and branch were written.
const SAVED = { integration: "epic", publish: "merge-request", autoMerge: null, branch: "feature/recovery" };
const torn = () => world({ "publication.integration": "epic", "publication.save": JSON.stringify(SAVED) });

test("a save stopped between its writes plans as its whole decision, for the issue and an inherited child, never the half written", () => {
	const p = publicationOf(DEFAULTS, torn(), none, "r142");
	expect(p).toMatchObject({ role: "epic", publish: "merge-request", branch: "feature/recovery", problem: null });
	expect(p.editor).toMatchObject({ own: SAVED, unfinished: expect.stringContaining("Save again to finish it") });
	expect(publicationOf(DEFAULTS, torn(), none, "q82m")).toMatchObject({ role: "child", publish: "merge-request", branch: "feature/recovery", editor: { id: "r142" } });
	expect(publicationOf(DEFAULTS, world(), none, "r142").editor.unfinished).toBeNull();
});

test("the loop's own read (issueChain, resolvePlan) admits the child on the whole decision; an unreadable save is refused", async () => {
	const show = (w) => async (ref) => {
		const i = w.find((x) => x.short_id === ref);
		return { issue: i, children: w.filter((x) => x.parent?.short_id === ref), links: i.parent ? [{ type: "parent", from: { short_id: ref }, to: i.parent }] : [] };
	};
	expect(resolvePlan(DEFAULTS, await issueChain(show(torn()), "q82m"), none).plan).toMatchObject({ integration: "epic", publish: "merge-request", base: "feature/recovery", epic: "r142" });
	const bad = world({ "publication.integration": "epic", "publication.save": "{half" });
	expect(resolvePlan(DEFAULTS, await issueChain(show(bad), "q82m"), none).problem).toContain("save its publication again");
});

// Parseable but not a whole decision: each must stop planning, never fall back to defaults or the per-key choices.
const CORRUPT = {
	empty: {}, onlyIntegration: { integration: "epic" }, missingBranch: { integration: "epic", publish: "merge-request", autoMerge: null },
	extraKey: { ...SAVED, push: false }, autoMergeString: { ...SAVED, autoMerge: "true" }, badPublish: { ...SAVED, publish: "squash" },
	numberIntegration: { ...SAVED, integration: 1 }, branchMain: { ...SAVED, branch: "main" }, branchSpaced: { ...SAVED, branch: "my branch" },
	branchNumber: { ...SAVED, branch: 7 }, array: [SAVED], scalar: "merge", nul: null,
};
const show = (w) => async (ref) => {
	const i = w.find((x) => x.short_id === ref);
	return { issue: i, children: w.filter((x) => x.parent?.short_id === ref), links: i.parent ? [{ type: "parent", from: { short_id: ref }, to: i.parent }] : [] };
};

test("a parseable save that isn't a whole decision refuses planning for the issue and its children, in the loop and the inspector", async () => {
	// the reported case: a merge-request ticket with a save of {} must not plan as a direct merge
	const ticket = [issue("tk", "Ticket", null, { "publication.publish": "merge-request", "publication.save": "{}" })];
	expect(resolvePlan(DEFAULTS, await issueChain(show(ticket), "tk"), none)).toEqual({ problem: expect.stringContaining("isn't a whole publication save") });
	for (const [name, d] of Object.entries(CORRUPT)) {
		const w = world({ ...EPIC, "publication.save": JSON.stringify(d) });
		for (const id of ["r142", "q82m"]) {
			expect([name, id, resolvePlan(DEFAULTS, await issueChain(show(w), id), none).problem]).toEqual([name, id, expect.stringContaining("save its publication again")]);
			const p = publicationOf(DEFAULTS, w, none, id);
			expect([name, id, p.problem, p.role, p.branch]).toEqual([name, id, expect.stringContaining("isn't a whole publication save"), "issue", null]);
		}
		// the editor offers the repair: the per-key choices kata holds, and a save that replaces the bad one with nothing changed
		expect(publicationOf(DEFAULTS, w, none, "r142").editor).toMatchObject({ id: "r142", own: { integration: "epic", publish: "merge-request", autoMerge: false, branch: "feature/WEB-142-account-recovery" }, unfinished: expect.stringContaining("can't be read") });
		expect(publicationEdit(DEFAULTS, w, none, "r142", { publish: "merge-request" })).toEqual({ writes: [], save: JSON.stringify({ integration: "epic", publish: "merge-request", autoMerge: false, branch: "feature/WEB-142-account-recovery" }) });
	}
});

test("a refused save keeps no plan and touches no ref", async () => {
	const dir = mkdtempSync(join(tmpdir(), "rh-plan-"));
	try {
		const w = world({ "publication.save": JSON.stringify({ integration: "epic" }) });
		const calls = [];
		const git = async (args) => (calls.push(args), { code: 0, out: "", err: "" });
		for (const id of ["r142", "q82m"]) expect((await freezePlan(dir, id, DEFAULTS, show(w), 0, git)).problem).toContain("isn't a whole publication save");
		expect(calls).toEqual([]);
		expect(() => readdirSync(join(dir, "plans"))).toThrow();
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a whole decision still plans: all-null inherits over stale per-key choices, old per-key settings plan alone", async () => {
	const inherit = world({ ...EPIC, "publication.save": JSON.stringify({ integration: null, publish: null, autoMerge: null, branch: null }) });
	expect(resolvePlan(DEFAULTS, await issueChain(show(inherit), "r142"), none).plan).toMatchObject({ integration: "issue", publish: "merge", autoMerge: false, from: { integration: "project", publish: "project", autoMerge: "project" } });
	expect(publicationOf(DEFAULTS, inherit, none, "q82m")).toMatchObject({ role: "issue", source: "Project defaults", problem: null });
	expect(publicationOf(DEFAULTS, inherit, none, "r142").editor).toMatchObject({ own: { integration: null, publish: null, autoMerge: null, branch: null }, unfinished: expect.stringContaining("Save again to finish it") });
	// no save at all: the per-key keys are the choices, as before saves existed
	expect(resolvePlan(DEFAULTS, await issueChain(show(world()), "q82m"), none).plan).toMatchObject({ integration: "epic", publish: "merge-request", base: "feature/WEB-142-account-recovery", epic: "r142" });
	expect(publicationOf(DEFAULTS, world(), none, "r142").editor.unfinished).toBeNull();
});

test("an edit never writes a save no reader could plan from", () => {
	// a per-key branch kata holds that the engine can't use: planning alone doesn't see it before the epic branch is made
	expect(publicationEdit(DEFAULTS, world({ ...EPIC, "publication.branch": "main" }), none, "r142", { publish: "merge" }).problem).toContain("aren't all values the engine takes");
});

test("saving again finishes a stopped save: it writes what the per-key choices still lack, even with nothing changed", () => {
	expect(publicationEdit(DEFAULTS, torn(), none, "r142", { publish: "merge-request" })).toEqual({
		writes: [["set", "publication.publish", "merge-request"], ["set", "publication.branch", "feature/recovery"]], save: JSON.stringify(SAVED) });
	// every per-key write landed, only the clear didn't: the save is still finished
	const landed = world({ "publication.integration": "epic", "publication.publish": "merge-request", "publication.branch": "feature/recovery", "publication.save": JSON.stringify(SAVED) });
	expect(publicationEdit(DEFAULTS, landed, none, "r142", { publish: "merge-request" })).toEqual({ writes: [], save: JSON.stringify(SAVED) });
	// an unreadable save is replaced by the new decision
	const bad = world({ "publication.save": "{half" });
	expect(publicationEdit(DEFAULTS, bad, none, "r142", { publish: "merge" })).toEqual({ writes: [["set", "publication.publish", "merge"]], save: JSON.stringify({ integration: null, publish: "merge", autoMerge: null, branch: null }) });
});
