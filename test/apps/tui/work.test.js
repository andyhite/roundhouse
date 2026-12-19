// apps/tui/work.ts and apps/tui/ops.ts's Queue, Runs and Needs you: what the Project page reads off the view (no
// terminal) and the commands its dialogs run, each carrying the token it was shown (a fake RunCommand records them).
import { describe, expect, test } from "bun:test";
import { handOver, issueOps, launchDetached } from "../../../apps/tui/ops.ts";
import { guideNow, liveNow, needBlocks, needLines, needNow, queueLines, runBlocks, runNow, runStarts } from "../../../apps/tui/work.ts";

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
		{ id: "ask d#t1", dir: "d", project: "p", item: { type: "question", label: "T one", value: "", head: "Plan WEB-9", why: "", body: null, issue: "t1", meta: "", context: [] } },
		{ id: "unknown d", dir: "d", project: "p", disabled: "Nothing here can be answered until its next read succeeds.", item: { type: "blocked", label: "p", value: "", head: "", why: "", body: null, issue: null, meta: "", context: [] } },
	],
	targets: {
		"ask d#q1": { issue: "q1", asks: "a1", hold: "h1", ask: { decision: "Which API?", options: [{ answer: "Old", consequence: "keeps it" }, "New", { nope: 1 }], recommended: "Old" }, proposal: null, plan: null, unblock: 2, inbox: { buttons: [] } },
		"ask d#p1": { issue: "p1", asks: "a2", hold: "h2", ask: null, plan: null, unblock: null, proposal: { files: ["AGENTS.md"], branch: "b", by: "gen", when: "1m", digest: "d".repeat(64), notice: null, parts: [{ path: "AGENTS.md", label: "modified", adds: 1, dels: 0, text: "+x", note: null }] },
			inbox: { buttons: [{ act: "reject" }, { act: "approve", off: undefined }] } },
		"ask d#t1": { issue: "t1", asks: "a3", hold: "h3", ask: null, proposal: null, plan: "WEB-9", unblock: null, inbox: { buttons: [{ act: "send" }] } },
	},
});

describe("Needs you", () => {
	test("each request's answer: its tokens, a structured question's answers, the proposal's buttons; nothing for a disabled row", () => {
		expect(needNow(needs(), "ask d#q1")).toEqual({ issue: "q1", asks: "a1", hold: "h1", digest: null, options: ["Old", "New"], buttons: [], off: null });
		expect(needNow(needs(), "ask d#p1")).toMatchObject({ digest: "d".repeat(64), buttons: ["reject", "approve"], off: null });
		expect(needNow(needs(), "unknown d")).toBe(null);
		expect(needLines(needs()).map((l) => [l.text, l.muted])).toEqual([["Question · Q one · 3m", false], ["Proposal · P one", false], ["Question · T one", false], ["Blocked run · p", true]]);
	});

	test("a request whole: the question as Markdown, its options with the recommended one, a proposal's patch", () => {
		const q = needBlocks(needs(), "ask d#q1");
		expect(q.find((b) => b.kind === "markdown").text).toBe("Pick **one**");
		expect(q.map((b) => b.text)).toContain("• Old (recommended): keeps it");
		expect(needBlocks(needs(), "ask d#p1").map((b) => b.text)).toEqual(expect.arrayContaining(["Proposed change · AGENTS.md", "AGENTS.md · modified · +1 −0", "+x"]));
	});

	// r5's agent asks ask-1 of its omp run g1
	const asking = [{ run: "r5", ask: "ask-1", generation: "g1", issue: "w2", title: "Link the article", role: "generator", since: new Date(Date.now() - 120_000).toISOString() }];
	test("a live agent question is a row of its own, answered against its ask and omp run; a reply's row never is one", () => {
		expect(needLines(needs(), asking).at(-1)).toEqual({ key: "live r5", text: "Agent question · Link the article · generator", muted: false });
		expect(liveNow(asking, "live r5")).toEqual({ run: "r5", ask: "ask-1", generation: "g1", issue: "w2" });
		expect([liveNow(asking, "ask d#q1"), liveNow(asking, "live r6"), liveNow(undefined, "live r5")]).toEqual([null, null, null]);
		expect(needBlocks(needs(), "live r5", asking).map((b) => b.text)).toEqual(expect.arrayContaining(["Agent question · w2 · generator · asked 2m ago", "Reading its question…"]));
	});

	test("a live question's own words and choices, read for the ask shown; why not, and where to read it, when they can't be shown", () => {
		const seen = [];
		const shown = needBlocks(needs(), "live r5", asking, Date.now(), (a) => { seen.push(a.ask); return { lines: [{ text: "Pick one", head: true }, { text: "○ Single-use tokens (preselected)", head: false }] }; });
		expect(seen).toEqual(["ask-1"]);
		expect(shown.slice(2, 5)).toEqual([{ kind: "text", text: "Question", style: "head" }, { kind: "text", text: "Pick one", style: "head" }, { kind: "text", text: "○ Single-use tokens (preselected)" }]);
		const why = needBlocks(needs(), "live r5", asking, Date.now(), () => ({ lines: null, why: "its ask is in a form roundhouse can't read" }));
		expect(why.map((b) => b.text)).toEqual(expect.arrayContaining(["Its question can't be shown here: its ask is in a form roundhouse can't read", "Its transcript has it: roundhouse agent transcript r5"]));
	});

	test("the guided commands a row offers: Unblock with agent on a question a reply answers, Plan with agent on a mirror, Walk me through all from any row", () => {
		expect(guideNow(needs(), "ask d#q1")).toEqual({ issue: "q1", unblock: true, plan: false, all: 2 });
		expect(guideNow(needs(), "ask d#p1")).toEqual({ issue: "p1", unblock: false, plan: false, all: 2 });
		expect(guideNow(needs(), "ask d#t1")).toEqual({ issue: "t1", unblock: false, plan: true, all: 2 });
		expect(guideNow(needs(), "live r5")).toEqual({ issue: null, unblock: false, plan: false, all: 2 });
		expect(guideNow(null, "ask d#q1")).toBe(null);
		expect(needBlocks(needs(), "ask d#q1").map((b) => b.text)).toContain("u unblocks it with an agent, in this terminal · U walks you through all 2");
		expect(needBlocks(needs(), "ask d#t1").map((b) => b.text)).toContain("P plans it with an agent, in this terminal");
	});
});

describe("the commands the dialogs run", () => {
	const world = (code = 0, out = "done", err = "") => {
		const calls = [], launched = [];
		const ops = issueOps({ run: async (cmd, o) => { calls.push({ cmd: cmd.slice(1), timeout: o?.timeout }); return { code, signal: null, out, err, timedOut: false }; },
			cwd: "/repo", project: "P1", env: {}, roundhouse: ["rh"], launch: (cmd) => { launched.push(cmd.slice(1)); return { done: Promise.resolve({ ok: true, message: "" }), said: () => "" }; } });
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
		await w.ops.answer("r5", "ask-1", "g1", "Use tokens");
		await w.ops.answer("r6", "ask-2", null, "Yes");
		w.ops.runStart({ issue: "e1", epic: true, workers: 2, generator: "m-fast", evaluator: null, owner: "171" });
		w.ops.runStart({ issue: "b2", epic: false, workers: 1, generator: null, evaluator: null, owner: null });
		expect(w.calls.map((c) => c.cmd)).toEqual([
			["--run", "R1", "--pause", "--revision", "3", "--owner", "171", "--checkout", "P1"],
			["--run", "R1", "--stop", "--confirm", "--revision", "3", "--owner", "none", "--checkout", "P1"],
			["--run", "R1", "--workers", "5", "--revision", "4", "--owner", "171", "--checkout", "P1"],
			["reply", "q1", "--hold", "h1", "--checkout", "P1", "-m", "Old"],
			["approve", "p1", "--patch", "d1", "--checkout", "P1"],
			["approve", "p1", "--reject", "-m", "too wide", "--patch", "d1", "--checkout", "P1"],
			["answer", "r5", "--ask", "ask-1", "--generation", "g1", "--checkout", "P1", "-m", "Use tokens"],
			["answer", "r6", "--ask", "ask-2", "--checkout", "P1", "-m", "Yes"],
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

	test("Unblock and Plan with agent run on this terminal, bound to the project's checkout; the exit, the signal, or why it couldn't start", async () => {
		const handed = [];
		const ops = issueOps({ run: async () => { throw new Error("not a captured command"); }, cwd: "/repo", project: "P1", env: { K: "v" }, roundhouse: ["rh"],
			hand: async (cmd, o) => { handed.push({ cmd, ...o }); return { code: 0, signal: null }; } });
		await ops.guided("unblock", "q1");
		await ops.guided("unblock", null);
		await ops.guided("plan", "t1");
		expect(handed).toEqual([{ cmd: ["rh", "unblock", "q1", "--checkout", "P1"], cwd: "/repo", env: { K: "v" } },
			{ cmd: ["rh", "unblock", "--all", "--checkout", "P1"], cwd: "/repo", env: { K: "v" } }, { cmd: ["rh", "plan", "t1", "--checkout", "P1"], cwd: "/repo", env: { K: "v" } }]);
		expect(await handOver(["sh", "-c", "exit 3"], { cwd: "/", env: process.env })).toEqual({ code: 3, signal: null });
		expect(await handOver(["sh", "-c", "kill -INT $$"], { cwd: "/", env: process.env })).toEqual({ code: null, signal: "SIGINT" });
		await expect(handOver(["sh", "-c", "exit 0"], { cwd: "/nowhere/at/all", env: process.env })).rejects.toThrow();
	});

	test("a Run start runs detached: its refusal is its output, its exit 0 what it said", async () => {
		const launch = launchDetached();
		expect(await launch(["sh", "-c", "echo 'No Run started: b2 is owned.' >&2; exit 1"], { cwd: "/", env: process.env }).done).toEqual({ ok: false, error: "No Run started: b2 is owned." });
		expect(await launch(["sh", "-c", "echo 'Run R3 of b2. Handed to loop 9.'"], { cwd: "/", env: process.env }).done).toEqual({ ok: true, message: "Run R3 of b2. Handed to loop 9." });
	});

	test("a start that became the loop is read while it runs: said() is its output so far, empty once it exited", async () => {
		const l = launchDetached()(["sh", "-c", "echo 'Run R4 of b2: generator on x. This process is the repo’s loop now'; sleep 0.3"], { cwd: "/", env: process.env });
		while (!l.said().includes("Run R4 of b2")) await Bun.sleep(10);
		expect((await l.done).ok).toBe(true);
		expect(l.said()).toBe("");
	});

	// A start as launchDetached gives it: its exit and its output, both moved by the case.
	const start = () => {
		const { promise, resolve } = Promise.withResolvers();
		const s = { out: "", done: promise, said: () => s.out, exit: async (r) => { resolve(r); await promise; } };
		return s;
	};
	const receipt = (id, issue, more = "") => `Run ${id} of ${issue}${more}. This process is the repo's loop now, its scheduling off: it runs in none of its slots.`;
	const OK = (message) => ({ ok: true, message });
	const NO = (error) => ({ ok: false, error });

	test("two starts of one epic at once, different workers: each settles once, on its own receipt or refusal, never on the other's Run", async () => {
		const s = runStarts(), got = [], one = start(), four = start();
		s.add(1, one, (r) => got.push(["1 worker", r]));
		s.add(2, four, (r) => got.push(["4 workers", r]));
		one.out = `${receipt("R5", "the issues under e1 (1 worker)")}\n`; // the first became the loop: the view now lists R5 of e1
		s.checked();
		s.checked(); // the next view update: nothing again
		expect(got).toEqual([["1 worker", OK(receipt("R5", "the issues under e1 (1 worker)"))]]);
		await four.exit(NO("No Run started: e1 overlaps other Runs, so none of its issues was taken: a1 (R5)."));
		await one.exit(NO("exit 1")); // the loop's later exit adds nothing
		s.checked();
		expect(got.map(([k, r]) => [k, r.ok])).toEqual([["1 worker", true], ["4 workers", false]]);
	});

	test("another client's Run of the issue, or a private one being started, settles nothing: the start waits for its own process", async () => {
		const s = runStarts(), got = [], mine = start();
		s.add(1, mine, (r) => got.push(r));
		mine.out = "roundhouse: probing models…\n"; // the view lists another client's Run of b2 meanwhile: no receipt here
		s.checked();
		expect(got).toEqual([]);
		await mine.exit(NO("No Run started: b2 is in Run R7."));
		expect(got).toEqual([NO("No Run started: b2 is in Run R7.")]);
	});

	test("the feed before the child's exit settles on the receipt; after it, the exit already did; each once", async () => {
		const s = runStarts(), got = [], before = start(), after = start();
		s.add(1, before, (r) => got.push(["before", r]));
		s.add(2, after, (r) => got.push(["after", r]));
		before.out = receipt("R8", "b2");
		s.checked();
		await before.exit(OK(receipt("R8", "b2")));
		await after.exit(OK("Run R9 of c3: generator on m-fast, …. Handed to loop 9: it runs in none of its slots."));
		after.out = ""; // launchDetached's said() once it ended
		s.checked();
		expect(got).toEqual([["before", OK(receipt("R8", "b2"))], ["after", OK("Run R9 of c3: generator on m-fast, …. Handed to loop 9: it runs in none of its slots.")]]);
	});

	test("each refusal settles its start as refused, even with a Run of the issue in the view while it ran", async () => {
		const refusals = [
			"/repo is project 9f0e, not P1: its checkout moved or was replaced. Nothing was started or changed. Point P1 at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again.", // wrong --checkout
			"No Run started: the repo's loop changed since (you saw loop run 171; loop run 172 runs now): read it again.", // --owner: decided under another loop
			"No Run started: the repo's loop changed while the Run was being started (loop 171 then, no loop now): start it again.", // the loop exited mid-start
			"No Run started: the repo's loop changed while the Run was being started (loop 171 then, loop 200 now): start it again.", // replaced mid-start
			"No Run started: loop 171 is draining. Start the Run once it has exited.", // vd9p: withdrawn after its private Run was saved
		];
		const s = runStarts(), got = [];
		for (const [i, why] of refusals.entries()) {
			const p = start();
			s.add(i, p, (r) => got.push(r));
			s.checked(); // the private Run (starting) the feed may show: no receipt, nothing settles
			await p.exit(NO(why));
		}
		s.checked();
		expect(got).toEqual(refusals.map(NO));
	});
});
