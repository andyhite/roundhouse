// The Markdown acceptance import (src/issues/criteria-import.ts): parseAcceptance on its own, and importCriteria on the loop
// fixture's fake kata (kataCall, in-process, state in a temp folder), with a crash or a lost acknowledgment after every
// write and with edits made between its reads.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { creationKey, importCriteria, parseAcceptance } from "../../../src/issues/criteria-import.ts";
import { CHECKLIST_KEY, checklistDigest } from "../../../src/issues/criteria.ts";
import { main as issueMain } from "../../../src/issues/issue.ts";
import { normalizeShow } from "../../../src/issues/status.ts";
import { kataCall } from "../../support/fake-loop-kata.js";

test("a flat checklist imports, ticked or not, and only its heading and list leave the description", () => {
	const body = "Intro.\n\n## Acceptance\n\n- [ ] A valid link signs the user in.\n- [x] A link cannot be reused.\n- [X]   Spaced  title  \n\n## Notes\n\n- [ ] not a requirement\n";
	const p = parseAcceptance(body);
	expect(p.state).toBe("import");
	expect(p.items.map((i) => [i.title, i.checked])).toEqual([["A valid link signs the user in.", false], ["A link cannot be reused.", true], ["Spaced  title", true]]);
	expect(p.stripped).toBe("Intro.\n\n## Notes\n\n- [ ] not a requirement\n");
	// at the end: the blank lines before it go too; alone: nothing is left
	expect(parseAcceptance("Intro.\n\n## Acceptance\n- [ ] a\n").stripped).toBe("Intro.\n");
	expect(parseAcceptance("## Acceptance\n- [ ] a").stripped).toBe("");
	// a level-one heading ends it as a level-two does; a closing #'s heading still names it
	expect(parseAcceptance("## Acceptance ##\n- [ ] a\n# Next\ntext").stripped).toBe("# Next\ntext");
});

test("CRLF and lone CR line endings are kept byte for byte around the removed section", () => {
	const p = parseAcceptance("Intro.\r\n\r\n## Acceptance\r\n- [ ] a\r\n- [ ] b\r\n\r\n## Notes\r\nkeep  me\r\n");
	expect(p.items.map((i) => i.title)).toEqual(["a", "b"]);
	expect(p.stripped).toBe("Intro.\r\n\r\n## Notes\r\nkeep  me\r\n");
	expect(parseAcceptance("x\r## Acceptance\r- [ ] a\r## N\ry").stripped).toBe("x\r## N\ry");
});

test("fenced examples, quotes, nested headings and prose-only sections are not imports", () => {
	for (const body of [
		"```md\n## Acceptance\n- [ ] example\n```\n",
		"~~~~\n```\n## Acceptance\n- [ ] still code\n~~~~\n",
		"> ## Acceptance\n> - [ ] quoted\n",
		"- item\n  ## Acceptance\n  - [ ] nested\n",
		"## Acceptance\n\nThe evaluator checks the login page by hand.\n",
		"## Acceptance\n\n",
		"### Acceptance\n- [ ] a level-three heading\n",
		"## Acceptance criteria\n- [ ] another name\n",
		"No section.\n- [ ] a checklist elsewhere\n",
	]) expect(parseAcceptance(body)).toEqual({ state: "none" });
	// a checklist outside the section and a fenced example elsewhere don't disturb a real one
	const p = parseAcceptance("```md\n## Acceptance\n- [ ] example\n```\n\n## Acceptance\n- [ ] real\n");
	expect(p.state).toBe("import");
	expect(p.stripped).toBe("```md\n## Acceptance\n- [ ] example\n```\n");
});

test("anything but blank lines and one-line items in the section, a second section, or an empty or repeated title is ambiguous", () => {
	const cases = [
		["## Acceptance\n- [ ] a\n  - [ ] nested\n", "a nested or continued item"],
		["## Acceptance\n- [ ] a\n  continued text\n", "a nested or continued item"],
		["## Acceptance\n- [ ] a\nSome prose.\n", "prose mixed with the checklist"],
		["## Acceptance\nSome prose.\n- [ ] a\n", "prose mixed with the checklist"],
		["## Acceptance\n- [ ] a\n* [ ] b\n", "a list item that isn't a one-line `- [ ]` checkbox"],
		["## Acceptance\n- [ ] a\n- plain item\n", "a list item that isn't a one-line `- [ ]` checkbox"],
		["## Acceptance\n- [ ] a\n1. numbered\n", "a list item that isn't a one-line `- [ ]` checkbox"],
		["## Acceptance\n- [ ] a\n```\ncode\n```\n", "code in the section"],
		["## Acceptance\n- [ ] a\n### Detail\n", "a subheading in the section"],
		["## Acceptance\n- [ ] a\n- [ ]   \n", "an item with no title"],
	];
	for (const [body, what] of cases) expect(parseAcceptance(body)).toEqual({ state: "ambiguous", reason: `its ## Acceptance section holds ${what}` });
	expect(parseAcceptance("## Acceptance\n- [ ] a\n\n## Acceptance\n- [ ] b\n")).toEqual({ state: "ambiguous", reason: "the description has 2 top-level ## Acceptance sections" });
	expect(parseAcceptance("## Acceptance\n- [ ] Signs  in\n- [x] signs in\n")).toEqual({ state: "ambiguous", reason: "\"signs in\" is listed more than once" });
});

// ── importCriteria on the fake kata ─────────────────────────────────────────────────────────────
const PROJECT = "01PROJECT", ISSUE = "01ISSUE";
let dirs = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
const BODY = "Do the login.\r\n\r\n## Acceptance\r\n\r\n- [ ] A valid link signs the user in.\r\n- [x] A link cannot be reused.\r\n\r\n## Notes\r\n\r\n```md\r\n## Acceptance\r\n- [ ] example\r\n```\r\n";
const STRIPPED = "Do the login.\r\n\r\n## Notes\r\n\r\n```md\r\n## Acceptance\r\n- [ ] example\r\n```\r\n";

function world(body = BODY, children = []) {
	const dir = mkdtempSync(join(tmpdir(), "rh-import-"));
	dirs.push(dir);
	const issue = { short_id: "p1", uid: ISSUE, project_uid: PROJECT, title: "Passwordless login", body, status: "open", labels: [], metadata: {}, revision: 3, content_revision: 1, created_at: "2026-01-01T00:00:00Z" };
	const issues = { p1: issue };
	for (const c of children) issues[c.short_id] = { status: "open", body: "", metadata: {}, parent: "p1", created_at: "2026-01-02T00:00:00Z", ...c, labels: c.labels ?? ["acceptance"] };
	writeFileSync(join(dir, "kata.json"), JSON.stringify({ issues }));
	writeFileSync(join(dir, "kata.log"), "");
	const env = { FAKE_DIR: dir, KATA_AUTHOR: "roundhouse" };
	const call = async (argv) => { const r = await kataCall(argv, env); if (r.code) throw Object.assign(new Error(r.err), { status: r.code }); return r.out; };
	const state = () => JSON.parse(readFileSync(join(dir, "kata.json"), "utf8")).issues;
	const edit = (fn) => { const s = JSON.parse(readFileSync(join(dir, "kata.json"), "utf8")); fn(s.issues); writeFileSync(join(dir, "kata.json"), JSON.stringify(s)); };
	const writes = () => readFileSync(join(dir, "kata.log"), "utf8").split("\n").filter((l) => /^(create|edit) /.test(l));
	return { dir, call, state, edit, writes, show: async (id) => normalizeShow(JSON.parse(await call(["show", id, "--json"]))), write: (args) => call(args) };
}
const kids = (w) => Object.values(w.state()).filter((i) => i.parent === "p1");
const titles = (w) => kids(w).map((c) => c.title).sort();

test("both creation paths: a detailed child is reused untouched, the rest are created as open criteria in one create each", async () => {
	const detailed = { short_id: "d1", title: "a valid link signs the user in.", body: "Cases: expired, wrong user.", labels: ["acceptance"] };
	const other = { short_id: "d2", title: "Works offline", labels: ["acceptance"] }; // a direct criterion the list doesn't name stays
	const w = world(BODY, [detailed, other]);
	const r = await importCriteria("p1", w);
	expect(r).toEqual({ state: "imported", created: ["s4"], reused: ["d1"] });
	const s = w.state();
	expect(s.p1.body).toBe(STRIPPED);
	expect(s.d1).toMatchObject({ title: "a valid link signs the user in.", body: "Cases: expired, wrong user." });
	expect(s.d2.title).toBe("Works offline");
	// the prechecked item is an open criterion: a ticked box proves nothing
	expect(s.s4).toMatchObject({ title: "A link cannot be reused.", parent: "p1", labels: ["acceptance"], status: "open", idempotency: creationKey(PROJECT, ISSUE, "a link cannot be reused."), metadata: { "roundhouse.import": creationKey(PROJECT, ISSUE, "a link cannot be reused.") } });
	expect(w.writes()).toEqual([expect.stringMatching(/^create --parent p1 --label acceptance --meta roundhouse\.import=roundhouse-criterion-[0-9a-f]{40} --idempotency-key roundhouse-criterion-[0-9a-f]{40} --force-new --json -- A link cannot be reused\.$/), expect.stringMatching(/^edit p1 --body=/)]);
	// done: a second run finds nothing to import and writes nothing
	expect(await importCriteria("p1", w)).toEqual({ state: "none" });
	expect(w.writes()).toHaveLength(2);
});

test("keys depend on project, issue and normalized title, never on line or check state", () => {
	expect(creationKey(PROJECT, ISSUE, "a")).toBe(creationKey(PROJECT, ISSUE, "a"));
	expect(new Set([creationKey(PROJECT, ISSUE, "a"), creationKey("01OTHER", ISSUE, "a"), creationKey(PROJECT, "01OTHER", "a"), creationKey(PROJECT, ISSUE, "b")]).size).toBe(4);
});

test("a crash or lost acknowledgment after any write finishes on the next run with the exact body and no duplicate", async () => {
	const total = 3; // two creates and the body edit
	for (let n = 1; n <= total; n++) {
		for (const landed of [true, false]) {
			const w = world();
			let count = 0;
			const flaky = { show: w.show, write: async (args) => { count++; if (count === n) { if (landed) await w.write(args); throw new Error(`cut off after write ${n}`); } return w.write(args); } };
			await expect(importCriteria("p1", flaky)).rejects.toThrow(`cut off after write ${n}`);
			const r = await importCriteria("p1", w);
			expect(r.state).toBe(landed && n === total ? "none" : "imported");
			expect(w.state().p1.body).toBe(STRIPPED);
			expect(titles(w)).toEqual(["A link cannot be reused.", "A valid link signs the user in."]);
			expect(kids(w).every((c) => c.labels.join() === "acceptance" && c.status === "open")).toBe(true);
		}
	}
});

test("a create replayed with its key returns the record it made, and a key reused with other fields holds", async () => {
	const w = world();
	const r = await importCriteria("p1", { show: w.show, write: async (args) => { const out = await w.write(args); return args[0] === "create" ? w.write(args) : out; } }); // every create sent twice
	expect(r.state).toBe("imported");
	expect(titles(w)).toEqual(["A link cannot be reused.", "A valid link signs the user in."]);
	// kata's idempotency_mismatch (exit 5): an earlier import of this item was edited or moved
	const v = world();
	const held = await importCriteria("p1", { show: v.show, write: async (args) => { if (args[0] === "create") throw Object.assign(new Error("kata create: idempotency_mismatch: 01OLD"), { status: 5 }); return v.write(args); } });
	expect(held).toMatchObject({ state: "held", reason: expect.stringContaining("kata refused to create \"A valid link signs the user in.\"") });
	expect(v.state().p1.body).toBe(BODY);
});

test("repeated, retired, malformed and dropped matches hold with the description intact and nothing created", async () => {
	const cases = [
		[[{ short_id: "d1", title: "A link cannot be reused." }, { short_id: "d2", title: "a link  cannot be reused." }], "\"A link cannot be reused.\" matches 2 acceptance children (d1, d2)"],
		[[{ short_id: "d1", title: "A link cannot be reused.", status: "closed", closed_reason: "wontfix" }], "\"A link cannot be reused.\" matches d1, retired (wontfix)"],
		[[{ short_id: "d1", title: "A link cannot be reused.", labels: ["acceptance", "source"] }], "\"A link cannot be reused.\" matches d1, a malformed record (labelled both acceptance and source)"],
		[[{ short_id: "d1", title: "Old wording", metadata: { "roundhouse.import": "roundhouse-criterion-x" } }], "d1 (\"Old wording\") was imported from an earlier version of this checklist, which no longer lists it"],
	];
	for (const [children, reason] of cases) {
		const w = world(BODY, children);
		const r = await importCriteria("p1", w);
		expect(r).toMatchObject({ state: "held", reason: `acceptance checklist not imported: ${reason}`, note: expect.stringContaining("roundhouse reply p1") });
		expect(w.state().p1.body).toBe(BODY);
		expect(w.writes()).toEqual([]);
	}
	// an ambiguous list holds the same way, and an Issue child or a task of the same title is no match
	const a = world("## Acceptance\n- [ ] a\n  - [ ] nested\n");
	expect(await importCriteria("p1", a)).toMatchObject({ state: "held", reason: "acceptance checklist not imported: its ## Acceptance section holds a nested or continued item" });
	const b = world(BODY, [{ short_id: "i1", title: "A link cannot be reused.", labels: [] }]);
	expect((await importCriteria("p1", b)).state).toBe("imported");
	expect(kids(b).filter((c) => c.title === "A link cannot be reused.").map((c) => c.labels)).toEqual([[], ["acceptance"]]);
});

test("an edit between the reads is imported as it now reads; one that drops a created item holds", async () => {
	// a third item added after the first read: the next round imports it too, and strips the new text
	const w = world();
	let shows = 0;
	const r = await importCriteria("p1", { write: w.write, show: async (id) => { if (++shows === 2) w.edit((s) => { s.p1.body = s.p1.body.replace("- [x] A link", "- [ ] Third item.\r\n- [x] A link"); }); return w.show(id); } });
	expect(r.state).toBe("imported");
	expect(titles(w)).toEqual(["A link cannot be reused.", "A valid link signs the user in.", "Third item."]);
	expect(w.state().p1.body).toBe(STRIPPED);
	// an item reworded after its criterion was created: a possible rewrite, held for a decision
	const v = world();
	shows = 0;
	const h = await importCriteria("p1", { write: v.write, show: async (id) => { if (++shows === 2) v.edit((s) => { s.p1.body = s.p1.body.replace("cannot be reused", "can never be reused"); }); return v.show(id); } });
	expect(h).toMatchObject({ state: "held", reason: expect.stringContaining("(\"A link cannot be reused.\") was imported from an earlier version") });
	expect(v.state().p1.body).toContain("can never be reused");
	expect(titles(v)).toEqual(["A link cannot be reused.", "A valid link signs the user in."]);
});

test("an edit racing the body write is held with the description it replaced", async () => {
	const w = world();
	const r = await importCriteria("p1", { show: w.show, write: async (args) => { const out = await w.write(args); if (args[0] === "edit") await w.write(["edit", "p1", "--body=Someone else's text"]); return out; } });
	expect(r).toMatchObject({ state: "held", reason: "acceptance checklist not imported: the description was edited while roundhouse removed the imported section" });
	expect(r.note).toContain(`\`\`\`\`markdown\n${BODY}\n\`\`\`\``);
	expect(titles(w)).toEqual(["A link cannot be reused.", "A valid link signs the user in."]);
});

test("a failed read is never an empty list: the import throws and writes nothing", async () => {
	const w = world();
	await expect(importCriteria("p1", { write: w.write, show: async () => { throw new Error("kata show: daemon down"); } })).rejects.toThrow("daemon down");
	expect(w.writes()).toEqual([]);
	const v = world();
	v.edit((s) => { delete s.p1.uid; });
	await expect(importCriteria("p1", v)).rejects.toThrow("kata gave p1 no uid");
	expect(v.writes()).toEqual([]);
});

// ── roundhouse issue <id> criteria convert: the explicit, previewable conversion of an older Issue ────────────────────
const convert = async (w, argv, env = {}) => {
	const out = [], err = [];
	const run = async (cmd, opts) => (cmd[0] === "kata" ? kataCall(cmd.slice(1), { ...opts?.env, FAKE_DIR: w.dir }) : { code: 1, out: "", err: "no git here" });
	const code = await issueMain({ argv: ["issue", "p1", "criteria", "convert", ...argv], env, run, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
	return { code, out: out.map((o) => JSON.parse(o)), err };
};
const LEGACY = { "intake.done": "done", [CHECKLIST_KEY]: checklistDigest(BODY), "work.handoff": { commit: "a".repeat(40), acceptance: ["d1"], evidence: ["ran it"], blocker: null } };

test("convert previews without writing; --apply imports through intake's own path, keeps child ids, bodies and handoffs, and records the baseline", async () => {
	const w = world(BODY, [{ short_id: "d1", title: "A valid link signs the user in.", body: "Cases: expired, wrong user." }]);
	w.edit((s) => { s.p1.metadata = { ...LEGACY }; });
	const before = w.state();
	const preview = await convert(w, []);
	expect([preview.code, preview.err]).toEqual([0, []]);
	expect(preview.out[0]).toEqual({ id: "p1", state: "ready", create: ["A link cannot be reused."], reuse: ["d1"], body: STRIPPED });
	expect([w.writes(), w.state()]).toEqual([[], before]); // read-only: nothing at all changed
	const applied = await convert(w, ["--apply"]);
	expect([applied.code, applied.out[0].converted, applied.out[0].reused]).toEqual([0, true, ["d1"]]);
	const s = w.state();
	expect(s.p1.body).toBe(STRIPPED);
	expect(s.d1.body).toBe("Cases: expired, wrong user.");
	expect(s.p1.metadata["work.handoff"]).toEqual(LEGACY["work.handoff"]);
	expect(s.p1.metadata[CHECKLIST_KEY]).toBe("none");
	expect(kids(w).map((c) => [c.short_id === "d1", c.title]).sort()).toEqual([[false, "A link cannot be reused."], [true, "A valid link signs the user in."]]);
	// done: nothing more to convert, and a second --apply writes nothing
	const n = w.writes().length;
	expect((await convert(w, [])).out[0]).toMatchObject({ state: "none", create: [], reuse: [] });
	expect((await convert(w, ["--apply"])).out[0]).toMatchObject({ state: "none", converted: false });
	expect(w.writes()).toHaveLength(n);
});

test("convert --apply is refused in a loop's session, on a claimed issue and on a held import; a body-only issue stays as it is", async () => {
	const w = world(BODY);
	const managed = await convert(w, ["--apply"], { ROUNDHOUSE_MANAGED: "1" });
	expect([managed.code, managed.out]).toEqual([1, []]);
	expect(managed.err[0]).toContain("never a loop session's");
	w.edit((s) => { s.p1.owner = "generator"; });
	const owned = await convert(w, ["--apply"]);
	expect([owned.code, owned.err[0]]).toEqual([1, expect.stringContaining("claimed by generator")]);
	expect((await convert(w, [])).out[0].state).toBe("ready"); // a preview is still fine
	w.edit((s) => { delete s.p1.owner; s.p1.body = "## Acceptance\n- [ ] Signs in\n  - [ ] nested\n"; });
	const ambiguous = await convert(w, ["--apply"]);
	expect([ambiguous.code, ambiguous.err[0]]).toEqual([1, expect.stringContaining("nested or continued item")]);
	w.edit((s) => { s.p1.body = "Just prose: its own text is the contract."; });
	expect((await convert(w, ["--apply"])).out[0]).toMatchObject({ state: "none", converted: false });
	expect([w.writes(), w.state().p1.body, w.state().p1.metadata]).toEqual([[], "Just prose: its own text is the contract.", {}]);
});
