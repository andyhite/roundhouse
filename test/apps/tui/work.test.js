// apps/tui/work.ts and apps/tui/ops.ts's Queue, Runs and Needs you: what the Project page reads off the view (no
// terminal) and the commands its dialogs run, each carrying the token it was shown (a fake RunCommand records them).
import { describe, expect, test } from "bun:test";
import { issueOps, launchDetached } from "../../../apps/tui/ops.ts";
import { needBlocks, needLines, needNow, queueLines, runBlocks, runNow, runStarts } from "../../../apps/tui/work.ts";

const row = (issue, title, x = {}) => ({ issue, title, depth: 0, kids: 0, ...x });
const run = (x = {}) => ({ id: "R1", kind: "epic", issue: "e1", state: "running", label: "Running", revision: 3, workers: 2, busy: 1, progress: { closed: 1, total: 3 }, requests: [], note: "", stop: "Its sessions finish.", models: { generator: null, evaluator: "m-deep" }, ...x });
const issues = (x = {}) => ({
	rows: [row("e1", "Epic"), row("a1", "Child", { up: 1, path: ["e1"] }), row("b2", "Ready one"), row("c3", "Waits")],
	queue: { next: [{ at: 3, rank: 1, role: "Implement" }], flight: [], held: [{ at: 4, kind: "you", why: "Waiting on your answer under Needs you.", with: [] }] },
	runs: { owner: "171", active: [run()], history: { b2: [{ id: "R0", text: "Manual Run · stopped", reason: "", ended: null }] }, offers: { b2: { kind: "issue", open: 1, ready: 1, waiting: 0, external: [] } }, models: ["m-fast"] },
	boost: { from: 2, add: 1, to: 3, starts: [], waits: [], expect: "b2", plan: "0123456789abcdef", owner: "171" }, ...x,
});

describe("Queue and Runs", () => {
	test("the Queue lists the boost on offer, the Runs apart from the regular slots, then Up next, In flight and Held back", () => {
		const lines = queueLines(issues({ runs: { ...issues().runs, active: [run(), run({ id: "R2", kind: "issue", issue: "b2", busy: 0, progress: null, batch: true })] } }));
		expect(lines.map((l) => [l.key, l.text])).toEqual([
			[null, "Capacity boost on offer: 1 more could start now (2 → 3 slots). b reviews it."],
			[null, "Runs · 2"],
			["run:R1", "Epic · Running · 1 of 2 workers busy · 1/3 closed · outside the regular slots"],
			["run:R2", "Ready one · Running · temporary slot"],
			[null, "Up next · 1"],
			["next:b2", "1. Ready one · Implement"],
			[null, "In flight · 0"], [null, "No session of the loop is working."],
			[null, "Held back · 1"],
			["held:c3", "Waits · Needs you: Waiting on your answer under Needs you."],
		]);
		expect(lines.find((l) => l.key === "run:R1").issue).toBe("e1");
	});

	test("R finds the Run's controls under the loop's token, the Run it may start, or why not", () => {
		expect(runNow(issues(), "e1")).toEqual({ run: "R1", epic: true, revision: 3, owner: "171", paused: false, workers: 2 });
		// scheduling off: no loop runs, and a control is saved for the next loop under --owner none
		expect(runNow(issues({ runs: { ...issues().runs, owner: "none" } }), "e1")).toMatchObject({ owner: "none" });
		expect(runNow(issues({ runs: { ...issues().runs, owner: null } }), "e1")).toEqual({ why: expect.stringContaining("predates Run controls") });
		expect(runNow(issues(), "b2")).toEqual({ epic: false, open: 1, models: ["m-fast"], owner: "171" });
		// a saved tern host: a running loop takes the Run on its own host; with none running it is said before anything is sent
		expect(runNow(issues(), "b2", "tern")).toMatchObject({ owner: "171" });
		expect(runNow(issues({ runs: { ...issues().runs, owner: "none" } }), "b2", "headless")).toMatchObject({ owner: "none" });
		expect(runNow(issues({ runs: { ...issues().runs, owner: "none" } }), "b2", "tern")).toEqual({ why: expect.stringContaining("No loop runs this project and its saved host is tern") });
		expect(runNow(issues(), "a1")).toEqual({ why: "It is part of the Run of e1: R on that issue controls it." });
		expect(runNow(issues(), "c3")).toEqual({ why: expect.stringContaining("can't start a Run now") });
	});

	test("the inspector's Run section: the active Run, else the offer, and its ended Runs", () => {
		expect(runBlocks(issues(), "e1").map((b) => b.text)).toEqual(["Run", "Running · 1 of 2 workers busy · 1/3 closed · outside the regular slots", "Generator: Project routing · Evaluator: m-deep", "R: Run controls"]);
		expect(runBlocks(issues(), "b2").map((b) => b.text)).toEqual(["Run", "It can run now as a Run of its own, in none of the loop's regular slots.", "R: Start Run…", "Manual Run · stopped"]);
		expect(runBlocks(issues(), "c3")).toEqual([]);
	});
});

const needs = () => ({
	rows: [
		{ id: "ask d#q1", dir: "d", project: "p", item: { type: "question", label: "Q one", value: "3m", head: "Which API?", why: "It asks", body: "Pick **one**", issue: "q1", meta: "p · gen", context: ["Q one"] } },
		{ id: "ask d#p1", dir: "d", project: "p", item: { type: "proposal", label: "P one", value: "", head: "Review changes to 1 restricted file", why: "AGENTS.md", body: null, issue: "p1", meta: "", context: [] } },
		{ id: "unknown d", dir: "d", project: "p", disabled: "Nothing here can be answered until its next read succeeds.", item: { type: "blocked", label: "p", value: "", head: "", why: "", body: null, issue: null, meta: "", context: [] } },
	],
	targets: {
		"ask d#q1": { issue: "q1", asks: "a1", hold: "h1", ask: { decision: "Which API?", options: [{ answer: "Old", consequence: "keeps it" }, "New", { nope: 1 }], recommended: "Old" }, proposal: null, inbox: { buttons: [] } },
		"ask d#p1": { issue: "p1", asks: "a2", hold: "h2", ask: null, proposal: { files: ["AGENTS.md"], branch: "b", by: "gen", when: "1m", digest: "d".repeat(64), notice: null, parts: [{ path: "AGENTS.md", label: "modified", adds: 1, dels: 0, text: "+x", note: null }] },
			inbox: { buttons: [{ act: "reject" }, { act: "approve", off: undefined }] } },
	},
});

describe("Needs you", () => {
	test("each request's answer: its tokens, a structured question's answers, the proposal's buttons; nothing for a disabled row", () => {
		expect(needNow(needs(), "ask d#q1")).toEqual({ issue: "q1", asks: "a1", hold: "h1", digest: null, options: ["Old", "New"], buttons: [], off: null });
		expect(needNow(needs(), "ask d#p1")).toMatchObject({ digest: "d".repeat(64), buttons: ["reject", "approve"], off: null });
		expect(needNow(needs(), "unknown d")).toBe(null);
		expect(needLines(needs()).map((l) => [l.text, l.muted])).toEqual([["Question · Q one · 3m", false], ["Proposal · P one", false], ["Blocked run · p", true]]);
	});

	test("a request whole: the question as Markdown, its options with the recommended one, a proposal's patch", () => {
		const q = needBlocks(needs(), "ask d#q1");
		expect(q.find((b) => b.kind === "markdown").text).toBe("Pick **one**");
		expect(q.map((b) => b.text)).toContain("• Old (recommended): keeps it");
		expect(needBlocks(needs(), "ask d#p1").map((b) => b.text)).toEqual(expect.arrayContaining(["Proposed change · AGENTS.md", "AGENTS.md · modified · +1 −0", "+x"]));
	});
});

describe("the commands the dialogs run", () => {
	const world = (code = 0, out = "done", err = "") => {
		const calls = [], launched = [];
		const ops = issueOps({ run: async (cmd, o) => { calls.push({ cmd: cmd.slice(1), timeout: o?.timeout }); return { code, signal: null, out, err, timedOut: false }; },
			cwd: "/repo", project: "P1", env: {}, roundhouse: ["rh"], launch: async (cmd) => { launched.push(cmd.slice(1)); return { ok: true, message: "" }; } });
		return { ops, calls, launched };
	};
	test("each carries the token shown; a refusal is what the command said", async () => {
		const w = world();
		await w.ops.runControl("R1", "pause", 3, "171", 2);
		await w.ops.runControl("R1", "stop", 3, "none", 2);
		await w.ops.runControl("R1", "workers", 4, "171", 5);
		await w.ops.reply("q1", "Old", "h1");
		await w.ops.approve("p1", "d1", null);
		await w.ops.approve("p1", "d1", "too wide");
		await w.ops.runStart({ issue: "e1", epic: true, workers: 2, generator: "m-fast", evaluator: null, owner: "171" });
		await w.ops.runStart({ issue: "b2", epic: false, workers: 1, generator: null, evaluator: null, owner: null });
		expect(w.calls.map((c) => c.cmd)).toEqual([
			["--run", "R1", "--pause", "--revision", "3", "--owner", "171", "--checkout", "P1"],
			["--run", "R1", "--stop", "--confirm", "--revision", "3", "--owner", "none", "--checkout", "P1"],
			["--run", "R1", "--workers", "5", "--revision", "4", "--owner", "171", "--checkout", "P1"],
			["reply", "q1", "--hold", "h1", "--checkout", "P1", "-m", "Old"],
			["approve", "p1", "--patch", "d1", "--checkout", "P1"],
			["approve", "p1", "--reject", "-m", "too wide", "--patch", "d1", "--checkout", "P1"],
		]);
		expect(w.launched).toEqual([["run", "--epic", "e1", "--workers", "2", "--generator-model", "m-fast", "--owner", "171", "--checkout", "P1"], ["run", "--issue", "b2", "--checkout", "P1"]]);
		expect(await world(1, "", "No slots added: the plan changed.").ops.boost("batch", "b2", "p", "171", null)).toEqual({ ok: false, error: "No slots added: the plan changed." });
	});

	test("Keep slots also saves the project's count once the loop took them; a failed save is said, the slots stay", async () => {
		const w = world();
		expect(await w.ops.boost("keep", "b2,c3", "p", "171", { project: "id-1", to: 4 })).toEqual({ ok: true, message: "done" });
		expect(w.calls.map((c) => c.cmd)).toEqual([["--boost", "--keep", "--expect", "b2,c3", "--plan", "p", "--owner", "171", "--checkout", "P1"], ["projects", "set", "id-1", "--slots", "4"]]);
		let n = 0;
		const ops = issueOps({ run: async () => ({ code: n++ ? 1 : 0, signal: null, out: "Added 2.", err: n > 1 ? "no daemon" : "", timedOut: false }), cwd: "/", env: {}, roundhouse: ["rh"] });
		expect(await ops.boost("keep", "b2", "p", "171", { project: "id-1", to: 3 })).toEqual({ ok: true, message: expect.stringContaining("couldn't be changed (no daemon)") });
	});

	test("a Run start runs detached: its refusal is its output, its exit 0 what it said", async () => {
		const launch = launchDetached();
		expect(await launch(["sh", "-c", "echo 'No Run started: b2 is owned.' >&2; exit 1"], { cwd: "/", env: process.env })).toEqual({ ok: false, error: "No Run started: b2 is owned." });
		expect(await launch(["sh", "-c", "echo 'Run R3 of b2. Handed to loop 9.'"], { cwd: "/", env: process.env })).toEqual({ ok: true, message: "Run R3 of b2. Handed to loop 9." });
	});

	test("a Run start settles once: listed in the view before its process exits, the exit adds nothing; a second start of the issue settles on its own", () => {
		const s = runStarts(), got = [], listed = new Set();
		const a = s.add(1, "P", "b2", (r) => got.push(["a", r]));
		const b = s.add(2, "P", "b2", (r) => got.push(["b", r]));
		const c = s.add(3, "P", "c3", (r) => got.push(["c", r]));
		b({ ok: false, error: "No Run started: b2 is owned." }); // the start sent again after Esc is refused first
		s.listed((p, i) => listed.has(`${p}/${i}`)); // nothing listed yet: nothing settles
		listed.add("P/b2");
		s.listed((p, i) => listed.has(`${p}/${i}`));
		s.listed((p, i) => listed.has(`${p}/${i}`)); // listed again on the next update
		a({ ok: true, message: "Run R3 of b2. Handed to loop 9." }); // its process exits later
		c({ ok: false, error: "kata: offline" });
		expect(got).toEqual([
			["b", { ok: false, error: "No Run started: b2 is owned." }],
			["a", { ok: true, message: "The Run of b2 started, in none of the regular slots." }],
			["c", { ok: false, error: "kata: offline" }],
		]);
	});
});
