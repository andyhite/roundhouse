// roundhouse agent (src/integrations/agent-command.ts): live sessions from the CLI. Each action goes only through its own
// channel, and each refusal sends nothing anywhere: no inbox line, no owner frame, no tern focus.
import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { main } from "../../../src/integrations/agent-command.ts";
import { identify } from "../../support/identity.js";
import { ternHostWorld } from "../../support/tern-host-world.js";

const OPTIONS = ["Approve", "Approve bash for this session", "Deny"];
const attempt = (host, instance, launchToken) => ({ host, instance, harness: "omp", launchToken, release: { version: null, hash: "h" } });

// One project with two running sessions: r1 in a Tern tab (pane 12, the loop's session in window "2"), r2 headless.
// tern: what each tern call answers (by its subcommand); owner: the headless owner's pending approvals and what a send
// answers. The clock moves only in sleep, which runs onSleep (omp's poll, a reconnect, …).
function world() {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-agent-"))), sessions = join(dir, "sessions");
	const env = { HOME: dir, XDG_STATE_HOME: join(dir, "xdg"), PI_CODING_AGENT_SESSION_DIR: sessions };
	const state = identify(dir, env), runs = join(state, "runs");
	mkdirSync(runs, { recursive: true });
	mkdirSync(sessions, { recursive: true });
	const rec = (runId, id, over) => {
		const r = { runId, id, title: `${id} title`, role: "generator", state: "running", start: 1, tab: null, stateFile: join(runs, `${runId}.state.json`), inboxFile: join(runs, `${runId}.inbox.jsonl`), ompFile: join(runs, `${runId}.omp.json`), ompSession: `s-${runId}`, ...over };
		writeFileSync(join(runs, `${runId}.json`), JSON.stringify(r));
		writeFileSync(r.inboxFile, "");
		return r;
	};
	const r1 = rec("r1", "a1", { tab: "12", attempt: attempt("tern", "loop (window 2)", "tok-1") });
	const r2 = rec("r2", "a2", { tab: "tok-2", attempt: attempt("headless", "local", "tok-2") });
	mkdirSync(join(state, "workers", "tok-2"), { recursive: true });
	writeFileSync(join(state, "workers", "tok-2", "owner.json"), JSON.stringify({ attempt: "tok-2", owner: { pid: 1, start: "x" }, socket: join(dir, "owner.sock"), launches: [], status: "running", outcome: null, cleanup: null }));
	let t = 1_000_000;
	const out = [], err = [], calls = [], sent = [];
	const w = { dir, state, runs, sessions, r1, r2, out, err, calls, sent, msgs: [], onSleep: () => {}, onStatus: () => {}, pending: [], sendAnswer: { ok: true }, env, rec };
	w.tern = { inspect: { code: 0, out: JSON.stringify({ sessions: [{ name: "loop", tabs: [{ blocks: [{ id: 12, cwd: dir, args: ["env", "ROUNDHOUSE_LAUNCH=tok-1", "omp"] }] }] }], detached: [] }), err: "" }, focus: { code: 0, out: "", err: "" } };
	const run = async (cmd) => {
		if (cmd[0] === "tern") { calls.push(cmd); return { signal: null, timedOut: false, ...w.tern[cmd[1]] }; }
		if (cmd[1] === "ls-files") return { code: 0, out: "", err: "" };
		return { code: 0, out: join(dir, ".git"), err: "" };
	};
	w.exec = run;
	const request = async (socket, att, msg) => {
		expect({ socket, att }).toEqual({ socket: join(dir, "owner.sock"), att: "tok-2" });
		if (msg.op === "status") { await w.onStatus(); return { reply: true, op: "status", ok: true, launch: 0, pendingUi: w.pending }; }
		sent.push(msg.frame); w.msgs.push(msg);
		return { reply: true, op: "send", ...w.sendAnswer };
	};
	w.report = (r, o) => writeFileSync(r.stateFile, JSON.stringify(o));
	w.run = (argv, over = {}) => main({ argv: ["agent", ...argv], cwd: dir, env, run, request, stdout: (s) => out.push(s), stderr: (s) => err.push(s), now: () => t, sleep: async (ms) => { t += ms; await w.onSleep(); }, stdin: { isTTY: false, text: async () => "from stdin" }, ...over });
	w.result = async (argv, over) => { out.length = 0; err.length = 0; const code = await w.run(argv, over); return { code, out: [...out], err: [...err] }; };
	w.lines = (r) => readFileSync(r.inboxFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
	w.receipt = (r, o) => appendFileSync(`${r.inboxFile}.answers`, `${JSON.stringify(o)}\n`);
	w.done = () => rmSync(dir, { recursive: true, force: true });
	return w;
}
const asking = { state: "waiting_input", ask: { id: "c1", since: "2026-01-01T00:00:00.000Z" }, generation: "g1" };
const approving = { state: "waiting_approval", generation: "g1" };
const working = { state: "working", generation: "g1" };

test("list names each running session and what it waits on; show gives each action's command or why not, by host", async () => {
	const w = world();
	try {
		w.report(w.r1, asking);
		w.report(w.r2, approving);
		w.pending = [["p1", { approval: true, method: "select", title: "Allow tool: bash", options: OPTIONS }], ["q1", { approval: false, method: "form" }]];
		expect((await w.result(["list", "--waiting"])).out).toEqual(["r1  a1  generator  tern  waiting_input  asks c1", "r2  a2  generator  headless  waiting_approval  permission pending"]);
		const tern = JSON.parse((await w.result(["show", "r1", "--json"])).out[0]);
		expect(tern).toMatchObject({ attempt: "r1", host: "tern", generation: "g1", question: "c1", permission: false });
		expect(tern.actions).toEqual({
			transcript: { why: "it has no transcript yet" },
			steer: { why: "it is asking a question: answer it, a message isn't an answer" },
			answer: { command: "roundhouse answer r1 --ask c1 --generation g1 -m <text>" },
			permission: { why: "its tool approvals are decided in its Tern tab (roundhouse agent open)", unsupported: true },
			reveal: { command: "roundhouse agent open r1" },
		});
		const headless = JSON.parse((await w.result(["show", "r2", "--json"])).out[0]);
		expect(headless.requests).toEqual([{ id: "p1", title: "Allow tool: bash", options: OPTIONS }]); // the form is a question, not an approval
		expect(headless.actions.permission).toEqual({ command: "roundhouse agent permission r2 --request p1 --generation g1 --allow-once|--allow-session|--deny" });
		expect(headless.actions.steer).toEqual({ why: "a permission is pending: decide it first" });
		expect(headless.actions.reveal).toEqual({ why: "a headless session has no native view: read its transcript", unsupported: true });
		w.report(w.r2, working);
		expect((await w.result(["list", "--waiting"])).out).toEqual(["r1  a1  generator  tern  waiting_input  asks c1"]);
	} finally { w.done(); }
});

test("a steer goes to the inbox bound to the generation it was checked against, and reports omp's receipt", async () => {
	const w = world();
	try {
		w.report(w.r1, working);
		w.onSleep = () => w.receipt(w.r1, { id: w.lines(w.r1)[0].steer.id, ok: true });
		expect(await w.result(["steer", "r1", "-m", "run the tests first"])).toEqual({ code: 0, out: ["Sent to a1's agent."], err: [] });
		expect(w.lines(w.r1)[0].steer).toMatchObject({ text: "run the tests first", generation: "g1" });
		// omp refused it (a relaunch read it): the why, exit 1
		w.onSleep = () => w.receipt(w.r1, { id: w.lines(w.r1)[1].steer.id, ok: false, why: "it was for an earlier run of the session's omp" });
		expect(await w.result(["steer", "r1"])).toEqual({ code: 1, out: [], err: ["a1's agent didn't take the message: it was for an earlier run of the session's omp."] });
		expect(w.lines(w.r1)[1].steer.text).toBe("from stdin");
		// no receipt in 10 s: queued, never reported as delivered
		w.onSleep = () => {};
		const queued = await w.result(["steer", "r1", "-m", "later"]);
		expect(queued.code).toBe(0);
		expect(queued.out[0]).toStartWith("Queued for a1's agent: no receipt within 10 s.");
	} finally { w.done(); }
});

test("a steer is refused, nothing sent, while a question or permission is open, before any state, for another generation or an ended session", async () => {
	const w = world();
	try {
		const refused = async (argv, why) => { expect(await w.result(argv)).toEqual({ code: 1, out: [], err: [why] }); };
		await refused(["steer", "r1", "-m", "x"], "a1's agent hasn't reported its state yet, so whether it waits on a question or a permission is unknown. Nothing was sent.");
		w.report(w.r1, asking);
		await refused(["steer", "r1", "-m", "x"], "a1's agent is asking a question: answer it with roundhouse answer r1 --ask c1; a message isn't an answer. Nothing was sent.");
		w.report(w.r1, approving);
		await refused(["steer", "r1", "-m", "x"], "a1's agent is waiting for a tool approval: decide it first (in its tab: roundhouse agent open r1). Nothing was sent.");
		w.report(w.r2, approving);
		await refused(["steer", "r2", "-m", "x"], "a2's agent is waiting for a tool approval: decide it first (roundhouse agent permission r2). Nothing was sent.");
		w.report(w.r1, { ...working, generation: "g2" });
		await refused(["steer", "r1", "--generation", "g1", "-m", "x"], "a1's omp was relaunched (generation g2 now, not g1): look at it again. Nothing was sent.");
		rmSync(w.r1.inboxFile);
		await refused(["steer", "r1", "-m", "x"], "a1's agent's session has ended; nothing was sent.");
		expect(w.lines(w.r2)).toEqual([]);
		await refused(["steer", "r9", "-m", "x"], "No session r9 in this project: roundhouse agent list names them.");
		expect((await w.result(["steer", "r1", "-m", " "])).code).toBe(2);
	} finally { w.done(); }
});

test("a permission is decided with the request's own option, once, on a headless session only", async () => {
	const w = world();
	try {
		w.report(w.r2, approving);
		w.pending = [["p1", { approval: true, method: "select", title: "Allow tool: bash", options: OPTIONS }]];
		expect(await w.result(["permission", "r2", "--request", "p1", "--allow-session"])).toEqual({ code: 0, out: ["Approve bash for this session: written to a2's agent's input (omp hasn't confirmed it yet)."], err: [] });
		expect(w.sent).toEqual([{ type: "extension_ui_response", id: "p1", value: "Approve bash for this session" }]);
		expect(w.msgs[0]).toMatchObject({ op: "send", launch: 0, generation: "g1" }); // the owner rechecks what the decision was checked against
		// another client decided it first: the owner's gate refuses the second
		w.sendAnswer = { ok: false, why: "that approval isn't pending now" };
		expect(await w.result(["permission", "r2", "--request", "p1", "--deny"])).toEqual({ code: 1, out: [], err: ["a2's agent's owner refused it: that approval isn't pending now. Nothing was sent."] });
		w.sent.length = 0;
		const refused = async (argv, why) => { expect(await w.result(argv)).toEqual({ code: 1, out: [], err: [why] }); };
		await refused(["permission", "r2", "--request", "p9", "--deny"], "Request p9 isn't pending for a2's agent now (decided, cancelled, a question rather than an approval, or its omp was relaunched). Nothing was sent.");
		w.pending = [["p1", { approval: true, method: "select", options: ["Approve", "Deny"] }]];
		await refused(["permission", "r2", "--request", "p1", "--allow-session"], 'Request p1 offers no allow-session option (it offers "Approve", "Deny"). Nothing was sent.');
		// an offer outside omp's known form is refused whole, whatever its labels say: no choice is guessed from wording
		w.pending = [["p1", { approval: true, method: "select", options: ["Approve", "Allow all future uses", "Deny"] }]];
		for (const c of ["--allow-once", "--allow-session", "--deny"]) await refused(["permission", "r2", "--request", "p1", c], 'Request p1\'s options ("Approve", "Allow all future uses", "Deny") aren\'t a form whose scope is known, so none is chosen for it: a label\'s wording is no proof of what it grants. Nothing was sent.');
		w.pending = [["p1", { approval: true, method: "confirm" }]];
		await refused(["permission", "r2", "--request", "p1", "--allow-once"], "Request p1's options are missing, so none is chosen for it: a label's wording is no proof of what it grants. Nothing was sent.");
		w.pending = [["p1", { approval: true, method: "select", options: ["Approve", "Deny"] }]];
		await refused(["permission", "r2", "--request", "p1", "--deny", "--generation", "g0"], "a2's omp was relaunched (generation g1 now, not g0): look at it again. Nothing was sent.");
		w.report(w.r1, approving);
		await refused(["permission", "r1", "--request", "p1", "--deny"], "a1's agent runs in a Tern tab, whose tool approvals are decided there: roundhouse agent open r1. Nothing was sent.");
		expect(w.sent).toEqual([]);
		expect((await w.result(["permission", "r2", "--request", "p1", "--deny", "--allow-once"])).code).toBe(2);
	} finally { w.done(); }
});

test("a permission reports what the owner did with it: stale, not written, or unknown, never success; omp relaunched mid-ask sends nothing", async () => {
	const w = world();
	try {
		w.report(w.r2, approving);
		w.pending = [["p1", { approval: true, method: "select", options: OPTIONS }]];
		const argv = ["permission", "r2", "--request", "p1", "--deny", "--generation", "g1"];
		// the state file moved to another run between the --generation check and the owner's status
		w.onStatus = () => w.report(w.r2, { ...approving, generation: "g2" });
		expect(await w.result(argv)).toEqual({ code: 1, out: [], err: ["a2's omp was relaunched while it was asked (generation g2 now, not g1): look at it again. Nothing was sent."] });
		expect(w.sent).toEqual([]);
		w.onStatus = () => {};
		w.report(w.r2, approving);
		w.sendAnswer = { ok: false, delivery: "stale", why: "omp was relaunched (launch 1 now, not 0)" };
		expect(await w.result(argv)).toEqual({ code: 1, out: [], err: ["a2's omp changed before the decision was written: omp was relaunched (launch 1 now, not 0). Look at it again. Nothing was sent."] });
		w.sendAnswer = { ok: false, delivery: "failed", why: "omp's input refused the write, so nothing reached omp" };
		expect(await w.result(argv)).toEqual({ code: 1, out: [], err: ["a2's agent's owner couldn't write it: omp's input refused the write, so nothing reached omp. Nothing was sent."] });
		w.sendAnswer = { ok: false, delivery: "unknown", why: "the write to omp's input didn't finish" };
		expect(await w.result(argv)).toEqual({ code: 3, out: [], err: ["a2's agent's owner wrote it, but the write to omp's input didn't finish. Look at it again: roundhouse agent show r2."] });
		expect(await w.result(argv, { request: async (_s, _a, msg) => { if (msg.op === "status") return { reply: true, op: "status", ok: true, launch: 0, pendingUi: w.pending }; throw new Error("the owner closed the socket"); } }))
			.toEqual({ code: 3, out: [], err: ["a2's agent's worker owner can't be asked (the owner closed the socket): whether it got the decision is unknown."] });
	} finally { w.done(); }
});

test("show offers only the choices a request in the known form has, and none for any other form", async () => {
	const w = world();
	try {
		w.report(w.r2, approving);
		const action = async () => JSON.parse((await w.result(["show", "r2", "--json"])).out[0]).actions.permission;
		w.pending = [["p1", { approval: true, method: "select", options: ["Deny", "Approve"] }]];
		expect(await action()).toEqual({ command: "roundhouse agent permission r2 --request p1 --generation g1 --allow-once|--deny" });
		w.pending = [["p1", { approval: true, method: "select", options: ["Approve Once", "Always Approve", "Deny"] }]];
		expect(await action()).toEqual({ why: "request p1's options aren't a form whose scope is known, so none is chosen for it" });
	} finally { w.done(); }
});

test("transcript: entries by line; --from resumes a reconnecting follow with nothing printed twice; a mid-line cursor is refused", async () => {
	const w = world();
	try {
		const file = join(w.sessions, "s-r1.jsonl");
		const msg = (role, content, extra = {}) => appendFileSync(file, `${JSON.stringify({ type: "message", timestamp: "2026-01-01T10:00:00.000Z", message: { role, content, ...extra } })}\n`);
		writeFileSync(file, `${JSON.stringify({ type: "session", id: "s-r1" })}\n`);
		writeFileSync(w.r1.ompFile, JSON.stringify({ id: "s-r1", file }));
		msg("user", "build it");
		msg("assistant", [{ type: "thinking", thinking: "hm" }, { type: "text", text: "On it." }, { type: "toolCall", id: "t1", name: "bash", arguments: { command: "echo SECRET" }, intent: "Running tests" }]);
		const first = await w.result(["transcript", "r1"]);
		expect(first.out).toEqual(["10:00:00 user: build it", "10:00:00 agent: On it.", "10:00:00 → bash Running tests"]);
		const cursor = Number(/--from (\d+)/.exec(first.err[0])[1]);
		expect(cursor).toBe(readFileSync(file).length);
		// a follow: a result lands while it waits, then the client drops (Ctrl-C) and reconnects from its last cursor
		const stop = new AbortController();
		let tick = 0;
		w.onSleep = () => { if (++tick === 1) msg("toolResult", [{ type: "text", text: "1 failed" }], { toolCallId: "t1", toolName: "bash", isError: true }); else stop.abort(); };
		const follow = await w.result(["transcript", "r1", "--follow", "--json", "--from", String(cursor)], { signal: stop.signal });
		expect(follow.code).toBe(0);
		const got = follow.out.map((l) => JSON.parse(l));
		expect(got).toEqual([{ cursor: readFileSync(file).length, at: "2026-01-01T10:00:00.000Z", kind: "result", name: "bash", ok: false, note: "1 failed" }]);
		msg("assistant", "Fixed.");
		w.onSleep = () => {};
		const again = await w.result(["transcript", "r1", "--json", "--from", String(got[0].cursor)]);
		expect(again.out.map((l) => JSON.parse(l).text)).toEqual(["Fixed."]);
		// a follow ends once the session does
		const done = JSON.parse(readFileSync(join(w.runs, "r1.json"), "utf8"));
		writeFileSync(join(w.runs, "r1.json"), JSON.stringify({ ...done, state: "done" }));
		expect((await w.result(["transcript", "r1", "--follow", "--from", String(readFileSync(file).length)])).code).toBe(0);
		expect(await w.result(["transcript", "r1", "--from", String(cursor - 1)])).toEqual({ code: 1, out: [], err: [`${cursor - 1} isn't the end of a line in a1's agent's transcript: resume from a cursor it printed. Nothing was printed.`] });
		expect(await w.result(["transcript", "r2"])).toEqual({ code: 1, out: [], err: ["a2's agent has no transcript yet."] });
	} finally { w.done(); }
});

test("question: an ask-only frame's words and long options, bound to the very ask and generation; an approval, a replaced or stale ask is refused unread", async () => {
	const w = world();
	try {
		const file = join(w.sessions, "s-r1.jsonl");
		const msg = (role, content) => appendFileSync(file, `${JSON.stringify({ type: "message", timestamp: "2026-01-01T10:00:00.000Z", message: { role, content } })}\n`);
		writeFileSync(file, `${JSON.stringify({ type: "session", id: "s-r1" })}\n`);
		writeFileSync(w.r1.ompFile, JSON.stringify({ id: "s-r1", file }));
		const long = "Keep the branch open and wait for the next release ".repeat(8).trim();
		msg("assistant", [{ type: "toolCall", id: "t0", name: "bash", arguments: { command: "echo SECRET" } }]);
		// the frame holds the ask alone: no text before it says what it asks
		msg("assistant", [{ type: "toolCall", id: "c1", name: "ask", arguments: { i: "Asking", html: `<form><p>Which way?</p><label><input type="radio" name="w" value="a" checked> Upgrade now</label><label><input type="radio" name="w" value="b"> ${long}</label></form>` } }]);
		w.report(w.r1, asking);
		expect(await w.result(["question", "r1", "--ask", "c1"])).toEqual({ code: 0, err: [], out: ["Which way?", "Choose one of:", "○ Upgrade now (preselected)", `○ ${long}`, "Answer it: roundhouse answer r1 --ask c1 --generation g1 -m <text>"] });
		const j = JSON.parse((await w.result(["question", "r1", "--ask", "c1", "--generation", "g1", "--json"])).out[0]);
		expect(j).toEqual({ attempt: "r1", issue: "a1", ask: "c1", generation: "g1", why: null, parts: [
			{ kind: "text", text: "Which way?", head: false },
			{ kind: "choice", name: "w", multiple: false, options: [{ label: "Upgrade now", checked: true }, { label: long, checked: false }] }] });
		expect(JSON.stringify(j)).not.toContain("SECRET");
		const refused = async (argv, why) => { expect(await w.result(argv)).toEqual({ code: 1, out: [], err: [why] }); };
		// replaced: it asks c2 now; stale: its omp was relaunched; an approval is never shown as a question
		w.report(w.r1, { ...asking, ask: { id: "c2" } });
		await refused(["question", "r1", "--ask", "c1"], "a1's agent asks something else now (question c2): read that one instead. Nothing was read.");
		await refused(["question", "r1", "--ask", "c2"], "a1's agent's question c2 isn't in its transcript yet, so its words can't be shown: read it in its tab (roundhouse agent open r1).");
		w.report(w.r1, { ...asking, generation: "g2" });
		await refused(["question", "r1", "--ask", "c1", "--generation", "g1"], "a1's omp was relaunched (generation g2 now, not g1): its questions are a new run's. Nothing was read.");
		w.report(w.r1, approving);
		await refused(["question", "r1", "--ask", "c1"], "a1's agent is waiting for a tool approval, not a question: an approval isn't shown as one (decide it in its tab: roundhouse agent open r1). Nothing was read.");
		w.report(w.r1, working);
		await refused(["question", "r1", "--ask", "c1"], "a1's agent isn't asking anything now. Nothing was read.");
		await refused(["question", "r1", "--ask", "t0"], "a1's agent isn't asking anything now. Nothing was read.");
		// a tool call that isn't an ask is never read as one, even under the open ask's id
		w.report(w.r1, { ...asking, ask: { id: "t0" } });
		await refused(["question", "r1", "--ask", "t0"], "a1's agent's question t0 isn't in its transcript yet, so its words can't be shown: read it in its tab (roundhouse agent open r1).");
		// a form it can't read is said so, with where to read it
		msg("assistant", [{ type: "toolCall", id: "c3", name: "ask", arguments: { prompt: "?" } }]);
		w.report(w.r1, { ...asking, ask: { id: "c3" } });
		expect((await w.result(["question", "r1", "--ask", "c3"])).out[0]).toBe("a1's agent's question can't be shown here: its ask is in a form roundhouse can't read. Read it in its tab (roundhouse agent open r1).");
		expect((await w.result(["question", "r1"])).code).toBe(2);
	} finally { w.done(); }
});

test("open shows a Tern session's own tab in its loop's window; a parked block, a closed window, another program or a headless session is reported, nothing focused", async () => {
	const w = world();
	try {
		expect(await w.result(["open", "r1"])).toEqual({ code: 0, out: ["Showing a1's agent in Tern window 2 (session loop, tab 12)."], err: [] });
		expect(w.calls).toEqual([["tern", "inspect", "--json", "--window", "2"], ["tern", "focus", "12", "--window", "2"]]);
		const refused = async (why) => { w.calls.length = 0; expect(await w.result(["open", "r1"])).toEqual({ code: 1, out: [], err: [why] }); expect(w.calls.some((c) => c[1] === "focus")).toBe(false); };
		w.tern.inspect = { code: 0, out: JSON.stringify({ sessions: [{ name: "loop", tabs: [] }], detached: [{ id: 12, args: ["env", "ROUNDHOUSE_LAUNCH=tok-1", "omp"] }] }), err: "" };
		await refused("a1's agent is parked (in no tab): Tern's CLI can't reveal a parked block. Show it from Tern window 2's Roundhouse block (Show tab).");
		w.tern.inspect = { code: 0, out: JSON.stringify({ sessions: [{ name: "loop", tabs: [{ blocks: [{ id: 12, args: ["env", "ROUNDHOUSE_LAUNCH=tok-9", "omp"] }] }] }] }), err: "" };
		await refused("Tab 12 runs something else now, not a1's agent. Nothing was shown.");
		w.tern.inspect = { code: 1, out: "", err: "tern: no window has key \"2\"" };
		await refused("a1's agent's tab can't be shown: no Tern window 2 is open: open it, then try again (the agent runs on).");
		w.tern.inspect = { code: 1, out: "", err: "tern: no Tern is running" };
		await refused("a1's agent's tab can't be shown: Tern isn't running, so nothing can show it.");
		w.calls.length = 0;
		expect(await w.result(["open", "r2"])).toEqual({ code: 1, out: [], err: ["a2's agent runs headless, with no native view: read it with roundhouse agent transcript r2 --follow."] });
		expect(w.calls).toEqual([]);
		expect(existsSync(join(w.runs, "r1.json"))).toBe(true);
	} finally { w.done(); }
});

// Each Tern daemon is its own fake (tern-host-world), told apart by the socket a tern call's env reaches; both number
// their first tab 101, as two daemons do.
test("open routes to the run's saved window key and daemon, and focuses only a tab proven to be the run's", async () => {
	const w = world(), A = "/tmp/a.sock", B = "/tmp/b.sock", ternA = ternHostWorld("loop"), ternB = ternHostWorld("loop");
	const daemons = { [A]: ternA, [B]: ternB };
	const run = async (cmd, o) => (cmd[0] === "tern" ? daemons[o.env.TERN_DAEMON_SOCKET || o.env.TERN_PANE_SOCKET].tern(cmd.slice(1)) : w.exec(cmd));
	const caller = { ...w.env, TERN_PANE_SOCKET: B }; // agent open run from a pane of daemon B
	const cfg = join(w.runs, "r3.config.yml"), launch = `env ROUNDHOUSE_LAUNCH=tok-3 omp --config ${cfg} --session-id s-r3 /roundhouse-next generator a3`;
	const r3 = (target, instance = "loop (window 2)") => w.rec("r3", "a3", { tab: "101", configFile: cfg, attempt: { ...attempt("tern", instance, "tok-3"), ...(target && { target }) } });
	const focused = () => [...ternA.commands(), ...ternB.commands()].filter((c) => c[0] === "focus");
	const open = async (env = caller) => { for (const t of [ternA, ternB]) t.commands().length = 0; w.out.length = 0; w.err.length = 0; return { code: await w.run(["open", "r3"], { run, env }), out: [...w.out], err: [...w.err] }; };
	try {
		// a valid current launch on daemon A, window 2, while B has a shell at the same number: A's tab is shown
		ternA.tab(w.dir, launch); ternB.shell(w.dir);
		r3({ window: "2", daemon: A });
		expect(await open()).toEqual({ code: 0, out: ["Showing a3's agent in Tern window 2 (session loop, tab 101)."], err: [] });
		expect(ternA.commands()).toEqual([["inspect", "--json", "--window", "2"], ["focus", "101", "--window", "2"]]);
		expect(ternB.commands()).toEqual([]);

		// valid restored marks: Tern restored the tab without its env, on the proven target
		ternA.restoreBare("101");
		expect((await open()).code).toBe(0);
		expect(focused()).toEqual([["focus", "101", "--window", "2"]]);

		// a shell reusing the tab id on the proven target
		ternA.shellIn("101");
		expect(await open()).toEqual({ code: 1, out: [], err: ["Tab 101 runs something else now, not a3's agent. Nothing was shown."] });
		expect(focused()).toEqual([]);

		// wrong endpoint: the loop ran on Tern's default daemon, this caller names B: its 101, a shell or even the run's
		// command without the token, is never taken for the run's
		r3({ window: "2", daemon: null });
		const unproven = "Tab 101 in Tern window 2 doesn't show a3's agent's launch token, and its loop's Tern daemon and the one reached here can't be told the same (a socket is named on one side only), so it can't be told from a shell or another program there. Nothing was shown.";
		expect(await open()).toEqual({ code: 1, out: [], err: [unproven] });
		ternB.tab(w.dir, launch); ternB.restoreBare("102"); ternB.hide("101");
		w.rec("r3", "a3", { tab: "102", configFile: cfg, attempt: { ...attempt("tern", "loop (window 2)", "tok-3"), target: { window: "2", daemon: null } } });
		expect((await open()).code).toBe(1);
		expect(focused()).toEqual([]);
		// the saved daemon A has no tab 102: B's 102 is never shown in its place
		w.rec("r3", "a3", { tab: "102", configFile: cfg, attempt: { ...attempt("tern", "loop (window 2)", "tok-3"), target: { window: "2", daemon: A } } });
		expect(await open()).toEqual({ code: 1, out: [], err: ["a3's agent's tab 102 isn't in Tern window 2: it is in another window, or gone."] });
		expect(focused()).toEqual([]);
		// unproven, but the tab shows the run's launch token: that is proof enough
		ternB.tab(w.dir, launch);
		w.rec("r3", "a3", { tab: "103", configFile: cfg, attempt: { ...attempt("tern", "loop (window 2)", "tok-3"), target: { window: "2", daemon: null } } });
		expect((await open()).code).toBe(0);
		expect(focused()).toEqual([["focus", "103", "--window", "2"]]);

		// a record from before targets whose session name only looks like a window suffix ("proj (window 3)" on the first
		// window): neither key's tab is shown without the launch token, a restored one's marks included
		w.rec("r3", "a3", { tab: "102", configFile: cfg, attempt: attempt("tern", "proj (window 3)", "tok-3") });
		expect((await open()).err).toEqual(["Tab 102 in Tern window 3 doesn't show a3's agent's launch token, and its run was recorded before roundhouse saved its Tern target, so it can't be told from a shell or another program there. Nothing was shown."]);
		expect(ternB.commands().map((c) => c.join(" "))).toEqual(["inspect --json --window 3", "inspect --json --window "]);
		expect(focused()).toEqual([]);
		w.rec("r3", "a3", { tab: "103", configFile: cfg, attempt: attempt("tern", "proj (window 3)", "tok-3") });
		expect((await open()).code).toBe(0);
		expect(focused()).toEqual([["focus", "103", "--window", "3"]]);

		// a record from before launch tokens: its tab id alone proves nothing
		w.rec("r3", "a3", { tab: "103" });
		expect(await open()).toEqual({ code: 1, out: [], err: ["a3's agent's run is from before launch tokens, so nothing can show tab 103 is still its session. Nothing was shown: look for it in Tern yourself."] });
		expect(focused()).toEqual([]);
	} finally { w.done(); }
});

test("--checkout is refused for another project id before anything is read or sent, and accepted for this one", async () => {
	const w = world();
	try {
		w.report(w.r1, working);
		const id = basename(w.state), other = randomUUID();
		const refused = await w.result(["steer", "r1", "-m", "x", "--checkout", other]);
		expect(refused).toEqual({ code: 1, out: [], err: [`${w.dir} is project ${id} now, not ${other}: its checkout moved or was replaced. Nothing was read or sent.`] });
		expect(w.lines(w.r1)).toEqual([]);
		expect((await w.result(["list", "--json", "--checkout", id])).code).toBe(0);
		expect((await w.result(["list", "--checkout", "nope"])).code).toBe(2);
	} finally { w.done(); }
});

test("a finished attempt is shown and its transcript read from its log line; nothing can be sent to it", async () => {
	const w = world();
	try {
		const dir = join(w.sessions, "--x--");
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "2026-01-01T00-00-00-000Z_sess-9.jsonl");
		writeFileSync(file, `${JSON.stringify({ type: "message", timestamp: "2026-01-01T10:00:00.000Z", message: { role: "assistant", content: "All done." } })}\n`);
		writeFileSync(join(w.state, "log.jsonl"), `${JSON.stringify({ runId: "r7", id: "a7", title: "t7", role: "generator", host: "headless", omp: { session: "sess-9", cost: 1.5 }, handoff: { message: "shipped", blocker: null, status: "review", commit: "abc" } })}\n`);
		const shown = JSON.parse((await w.result(["show", "r7", "--json"])).out[0]);
		expect(shown).toMatchObject({ attempt: "r7", issue: "a7", run: "done", host: "headless", cost: 1.5, transcript: file, handoff: { message: "shipped", blocker: null, status: "review", commit: "abc" } });
		expect(shown.actions.steer).toEqual({ why: "its session has ended" });
		expect(shown.actions.transcript).toEqual({ command: "roundhouse agent transcript r7" });
		const read = await w.result(["transcript", "r7", "--follow"]);
		expect(read.out).toEqual(["10:00:00 agent: All done."]);
		const cursor = Number(/--from (\d+)/.exec(read.err[0])[1]);
		expect(cursor).toBe(readFileSync(file).length);
		expect((await w.result(["transcript", "r7", "--from", String(cursor)])).out).toEqual([]);
		expect(await w.result(["steer", "r7", "-m", "x"])).toEqual({ code: 1, out: [], err: ["a7's agent's session has ended; nothing was sent."] });
	} finally { w.done(); }
});
