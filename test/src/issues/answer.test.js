// roundhouse answer: sends only to a session still asking that very question, then waits for omp's receipt (src/issues/answer.ts).
import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../../src/issues/answer.ts";
import { runCommand } from "../../../src/runtime/command.ts";
import { identify } from "../../support/identity.js";

// The run records live in the project's state dir; `run` answers the git calls answer makes (rev-parse --git-common-dir,
// the tracked-identity check) for the fixture's .git, so these decision tests start no git: one test below keeps the real lookup.
// One run with a state file and an inbox, a fake clock whose sleep advances it and runs `onSleep`, standing in for omp's poller.
function world(reported, { record = true } = {}) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-answer-cmd-"))), env = { HOME: dir, XDG_STATE_HOME: join(dir, "xdg") };
	const runs = join(identify(dir, env), "runs");
	mkdirSync(runs, { recursive: true });
	const stateFile = join(runs, "r1.state.json"), inboxFile = join(runs, "r1.inbox.jsonl");
	if (record) writeFileSync(join(runs, "r1.json"), JSON.stringify({ runId: "r1", id: "a1", role: "generator", state: "running", start: 1, stateFile, inboxFile }));
	if (reported) writeFileSync(stateFile, JSON.stringify(reported));
	writeFileSync(inboxFile, "");
	let t = 1_000_000;
	const out = [], err = [], w = { dir, inboxFile, out, err, slept: 0, onSleep: () => {} };
	const run = async (cmd, { cwd }) => {
		if (cmd[1] === "ls-files") return { code: 0, out: "", err: "" };
		expect({ cmd, cwd }).toEqual({ cmd: ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd: dir });
		return { code: 0, out: join(dir, ".git"), err: "" };
	};
	w.run = (argv, over = {}) => main({ argv, cwd: dir, env, run, stdout: (s) => out.push(s), stderr: (s) => err.push(s), now: () => t, sleep: async (ms) => { t += ms; w.slept += ms; w.onSleep(); }, stdin: { isTTY: false, text: async () => "from stdin" }, ...over });
	// The exit code with what was printed, so a wrong code shows the reason answer gave.
	w.result = async (argv, over) => ({ code: await w.run(argv, over), out, err });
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
		expect(await w.result(["answer", "r1", "--ask", "c1", "-m", "go ahead"])).toEqual({ code: 0, out: ["Answered a1's agent."], err: [] });
		const [line] = w.lines();
		expect(line.answer).toMatchObject({ ask: "c1", text: "go ahead" });
		expect(Date.parse(line.answer.until) - Date.parse(line.at)).toBe(10_000);
		expect(w.lines()).toHaveLength(1);
	} finally { w.done(); }
});

test("the answer is bound to the generation the state file names; --generation refuses a relaunched omp, sending nothing", async () => {
	const w = world({ ...asking, generation: "g2" });
	try {
		expect(await w.result(["answer", "r1", "--ask", "c1", "--generation", "g1", "-m", "go"])).toEqual({ code: 1, out: [], err: ["a1's omp was relaunched (generation g2 now, not g1): read its question again. Nothing was sent."] });
		expect(w.lines()).toEqual([]);
		w.onSleep = () => w.receipt({ id: w.lines()[0].answer.id, ok: true });
		expect((await w.result(["answer", "r1", "--ask", "c1", "--generation", "g2", "-m", "go"])).code).toBe(0);
		expect(w.lines()[0].answer).toMatchObject({ ask: "c1", text: "go", generation: "g2" });
	} finally { w.done(); }
});

test("the text comes from stdin without -m", async () => {
	const w = world(asking);
	try {
		w.onSleep = () => w.receipt({ id: w.lines()[0].answer.id, ok: true });
		expect(await w.result(["answer", "r1", "--ask", "c1"])).toEqual({ code: 0, out: ["Answered a1's agent."], err: [] });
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
			expect(await w.result(["answer", "r1", "--ask", "c1", "-m", "x"])).toEqual({ code: 1, out: [], err: [why] });
			expect(w.lines()).toEqual([]);
			expect(w.slept).toBe(0);
		} finally { w.done(); }
	}
});

test("an ended session (no record, or its inbox gone) is reported ended and nothing is sent", async () => {
	const gone = world(asking, { record: false });
	try {
		expect(await gone.result(["answer", "r1", "--ask", "c1", "-m", "x"])).toEqual({ code: 1, out: [], err: ["That session has ended; nothing was sent."] });
	} finally { gone.done(); }
	const w = world(asking);
	try {
		rmSync(w.inboxFile);
		expect(await w.result(["answer", "r1", "--ask", "c1", "-m", "x"])).toEqual({ code: 1, out: [], err: ["That session has ended; nothing was sent."] });
	} finally { w.done(); }
});

test("omp's refusal is reported with its why; no receipt within the deadline and 2 s of grace is a timeout that says it won't be delivered later", async () => {
	const w = world(asking);
	try {
		w.onSleep = () => w.receipt({ id: w.lines()[0].answer.id, ok: false, why: "its question changed" });
		expect(await w.result(["answer", "r1", "--ask", "c1", "-m", "x"])).toEqual({ code: 1, out: [], err: ["a1's agent didn't take the answer: its question changed."] });
	} finally { w.done(); }
	const slow = world(asking);
	try {
		expect(await slow.result(["answer", "r1", "--ask", "c1", "-m", "x"])).toEqual({ code: 1, out: [], err: ["a1's agent sent no receipt within 10 s (is its omp running?): whether it got the answer is unknown. It won't get it later."] });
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

test("--checkout refuses a checkout that holds another project now, before anything is read or sent; its own project's answer goes", async () => {
	const w = world(asking);
	try {
		const own = JSON.parse(readFileSync(join(w.dir, ".roundhouse/state.json"), "utf8")).id, other = "33333333-3333-4333-8333-333333333333";
		const refused = await w.result(["answer", "r1", "--ask", "c1", "--checkout", other, "-m", "go ahead"]);
		expect([refused.code, refused.err.at(-1)]).toEqual([1, expect.stringMatching(new RegExp(` is project ${own} now, not ${other}: .* Nothing was sent\\.$`))]);
		expect(w.lines()).toEqual([]);
		expect(await w.run(["answer", "r1", "--ask", "c1", "--checkout", "not-a-uuid", "-m", "go ahead"])).toBe(2);
		w.onSleep = () => w.receipt({ id: w.lines()[0].answer.id, ok: true });
		expect(await w.run(["answer", "r1", "--ask", "c1", "--checkout", own, "-m", "go ahead"])).toBe(0);
		expect(w.lines()).toHaveLength(1);
	} finally { w.done(); }
});

// The real lookup: answer finds the run records through git's common dir, from a subdirectory of a real repo. GIT_* from
// whatever runs the tests (a hook, a check under merge) is dropped so git looks at this repo, and init's failure is shown.
test("a run from inside a real git repo finds its run records through git's common dir", async () => {
	const w = world(asking);
	try {
		const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), HOME: w.dir, XDG_STATE_HOME: join(w.dir, "xdg") };
		const init = Bun.spawnSync(["git", "init", "-q", w.dir], { env });
		expect({ code: init.exitCode, err: init.stderr.toString() }).toEqual({ code: 0, err: "" });
		const sub = join(w.dir, "src");
		mkdirSync(sub);
		w.onSleep = () => w.receipt({ id: w.lines()[0].answer.id, ok: true });
		expect(await w.result(["answer", "r1", "--ask", "c1", "-m", "go ahead"], { cwd: sub, env, run: runCommand })).toEqual({ code: 0, out: ["Answered a1's agent."], err: [] });
		expect(w.lines()).toHaveLength(1);
	} finally { w.done(); }
});
