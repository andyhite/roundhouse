// roundhouse answer: sends only to a session still asking that very question, then waits for omp's receipt (src/issues/answer.js).
import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../../src/issues/answer.js";

// A real git repo (its common dir holds the run records), one run with a state file and an inbox, a fake clock whose
// sleep advances it and runs `onSleep`, standing in for omp's poller.
function world(reported, { record = true } = {}) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-answer-cmd-")));
	Bun.spawnSync(["git", "init", "-q", dir]);
	const runs = join(dir, ".git/roundhouse/runs");
	mkdirSync(runs, { recursive: true });
	const stateFile = join(runs, "r1.state.json"), inboxFile = join(runs, "r1.inbox.jsonl");
	if (record) writeFileSync(join(runs, "r1.json"), JSON.stringify({ runId: "r1", id: "a1", role: "generator", state: "running", start: 1, stateFile, inboxFile }));
	if (reported) writeFileSync(stateFile, JSON.stringify(reported));
	writeFileSync(inboxFile, "");
	let t = 1_000_000;
	const out = [], err = [], w = { dir, inboxFile, out, err, slept: 0, onSleep: () => {} };
	w.run = (argv, over = {}) => main({ argv, cwd: dir, stdout: (s) => out.push(s), stderr: (s) => err.push(s), now: () => t, sleep: async (ms) => { t += ms; w.slept += ms; w.onSleep(); }, stdin: { isTTY: false, text: async () => "from stdin" }, ...over });
	w.lines = () => readFileSync(inboxFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
	w.receipt = (r) => appendFileSync(`${inboxFile}.answers`, `${JSON.stringify(r)}\n`);
	w.done = () => rmSync(dir, { recursive: true, force: true });
	return w;
}
const asking = { state: "waiting_input", ask: { id: "c1", since: "2026-01-01T00:00:00.000Z" } };

test("an answer to the open ask goes to the inbox with a 10 s deadline and reports omp's ok receipt", async () => {
	const w = world(asking);
	try {
		w.onSleep = () => w.receipt({ id: w.lines()[0].answer.id, ok: true });
		expect(await w.run(["answer", "r1", "--ask", "c1", "-m", "go ahead"])).toBe(0);
		expect(w.out).toEqual(["Answered a1's agent."]);
		const [line] = w.lines();
		expect(line.answer).toMatchObject({ ask: "c1", text: "go ahead" });
		expect(Date.parse(line.answer.until) - Date.parse(line.at)).toBe(10_000);
		expect(w.lines()).toHaveLength(1);
	} finally { w.done(); }
});

test("the text comes from stdin without -m", async () => {
	const w = world(asking);
	try {
		w.onSleep = () => w.receipt({ id: w.lines()[0].answer.id, ok: true });
		expect(await w.run(["answer", "r1", "--ask", "c1"])).toBe(0);
		expect(w.lines()[0].answer.text).toBe("from stdin");
	} finally { w.done(); }
});

test("nothing is sent, with the reason, while the agent waits for an approval, asks something else, asks nothing, or its state is unreadable", async () => {
	const cases = [
		[{ state: "waiting_approval" }, "a1's agent is waiting for an approval, not a question: answer it in its tab. Nothing was sent."],
		[{ state: "waiting_input", ask: { id: "c2" } }, "a1's agent asks something else now: read its new question first. Nothing was sent."],
		[{ state: "working" }, "a1's agent isn't asking anything now. Nothing was sent."],
		[{ state: "waiting_input" }, "a1's agent isn't asking anything now. Nothing was sent."], // an omp that reports no ask
		[null, "a1's agent isn't asking anything now. Nothing was sent."],
	];
	for (const [reported, why] of cases) {
		const w = world(reported);
		try {
			expect(await w.run(["answer", "r1", "--ask", "c1", "-m", "x"])).toBe(1);
			expect(w.err).toEqual([why]);
			expect(w.lines()).toEqual([]);
			expect(w.slept).toBe(0);
		} finally { w.done(); }
	}
});

test("an ended session (no record, or its inbox gone) is reported ended and nothing is sent", async () => {
	const gone = world(asking, { record: false });
	try {
		expect(await gone.run(["answer", "r1", "--ask", "c1", "-m", "x"])).toBe(1);
		expect(gone.err).toEqual(["That session has ended; nothing was sent."]);
	} finally { gone.done(); }
	const w = world(asking);
	try {
		rmSync(w.inboxFile);
		expect(await w.run(["answer", "r1", "--ask", "c1", "-m", "x"])).toBe(1);
		expect(w.err).toEqual(["That session has ended; nothing was sent."]);
	} finally { w.done(); }
});

test("omp's refusal is reported with its why; no receipt within the deadline and 2 s of grace is a timeout that says it won't be delivered later", async () => {
	const w = world(asking);
	try {
		w.onSleep = () => w.receipt({ id: w.lines()[0].answer.id, ok: false, why: "its question changed" });
		expect(await w.run(["answer", "r1", "--ask", "c1", "-m", "x"])).toBe(1);
		expect(w.err).toEqual(["a1's agent didn't take the answer: its question changed."]);
	} finally { w.done(); }
	const slow = world(asking);
	try {
		expect(await slow.run(["answer", "r1", "--ask", "c1", "-m", "x"])).toBe(1);
		expect(slow.err).toEqual(["a1's agent didn't take the answer within 10 s (is its omp running?). It won't get it later."]);
		expect(slow.slept).toBeGreaterThanOrEqual(12_000);
		expect(slow.slept).toBeLessThan(12_400);
	} finally { slow.done(); }
});

test("usage errors exit 2: no run id, no --ask, an empty answer", async () => {
	const w = world(asking);
	try {
		for (const argv of [["answer"], ["answer", "r1", "-m", "x"], ["answer", "--ask", "c1", "-m", "x"], ["answer", "r1", "--ask", "c1", "-m", "  "], ["answer", "r1", "--ask", "c1", "--nope"]]) expect(await w.run(argv)).toBe(2);
		expect(await w.run(["answer", "r1", "--ask", "c1"], { stdin: { isTTY: true, text: async () => "" } })).toBe(2);
		expect(w.lines()).toEqual([]);
	} finally { w.done(); }
});
