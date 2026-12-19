// The terminal views' session overlay (`i`, `w`; apps/tui/agents.ts) in a real PTY (test/support/pty.js): bin/roundhouse
// project / dashboard against a daemon in this process serving the Graph study's project (test/support/graph-fixture.js),
// whose checkout is a temp git repo, kata a fake on PATH and whose sessions are run records in its state dir (the files
// src/integrations/agent-command.ts reads, as test/src/integrations/agent-command.test.js writes them). What the keys
// decide is in test/apps/tui/state.test.js; here: the real `roundhouse agent …` commands behind the overlay.
// TUI_SHOTS=<dir> keeps a text capture of each state named below.
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDaemon } from "../../src/daemon/server.ts";
import { issueTree } from "../../src/tower/issues.ts";
import { makeViews } from "../../src/views/service.ts";
import { ballastIssues, ballastRepo } from "../support/graph-fixture.js";
import { fakeKataIssues } from "../support/fake-kata-issues.js";
import { identify } from "../support/identity.js";
import { runCommand } from "../../src/runtime/command.ts";
import { KEY, pty } from "../support/pty.js";

const BIN = join(import.meta.dir, "../../bin/roundhouse");
const ID = "22222222-2222-4222-8222-222222222222";
const RIGHT = "\x1b[C";
const SPLIT = "Preserve split positions", TAB = "Restore the selected tab", LAY = "Session layout";

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

const working = { state: "working", generation: "g1" };
const asking = { state: "waiting_input", ask: { id: "c1", since: "2026-01-01T00:00:00.000Z" }, generation: "g1" };
const msg = (text) => `${JSON.stringify({ type: "message", timestamp: "2026-01-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text }] } })}\n`;

// ballast's loop runs r1 (split, evaluator, a Tern tab), r2 (tab, generator, headless) and r3 (impl, no record: its row
// only). Each record has its state file, inbox and omp sidecar; r2's transcript holds one line to begin with.
async function world() {
	const home = mkdtempSync("/tmp/rh-tuia-"), repo = join(home, "ballast"), bin = join(home, "bin"), sessions = join(home, "sessions");
	cleanup.push(() => rmSync(home, { recursive: true, force: true }));
	mkdirSync(repo, { recursive: true });
	mkdirSync(bin);
	mkdirSync(join(sessions, "--x--"), { recursive: true });
	const kata = fakeKataIssues(bin, ballastIssues());
	const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, PI_CODING_AGENT_SESSION_DIR: sessions, PATH: `${bin}:${process.env.PATH}`, ...kata.env };
	const state = identify(repo, env, ID), runs = join(state, "runs");
	const git = (...a) => runCommand(["git", ...a], { cwd: repo });
	await git("init", "-q", "-b", "main");
	await git("add", ".");
	await git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
	mkdirSync(runs, { recursive: true });
	const transcript = join(sessions, "--x--", "2026-01-01T00-00-00-000Z_s-r2.jsonl");
	writeFileSync(transcript, msg("first-line-zz"));
	const rec = (runId, id, role, host, instance, tab, report) => {
		const r = { runId, id, title: `${id} title`, role, state: "running", start: 1, tab, stateFile: join(runs, `${runId}.state.json`), inboxFile: join(runs, `${runId}.inbox.jsonl`), ompFile: join(runs, `${runId}.omp.json`), ompSession: `s-${runId}`,
			attempt: { host, instance, harness: "omp", launchToken: `tok-${runId}`, release: { version: null, hash: "h" } } };
		writeFileSync(join(runs, `${runId}.json`), JSON.stringify(r));
		writeFileSync(r.inboxFile, "");
		writeFileSync(r.ompFile, JSON.stringify({ id: r.ompSession, file: runId === "r2" ? transcript : join(sessions, "--x--", `none-${runId}.jsonl`) }));
		writeFileSync(r.stateFile, JSON.stringify(report));
		return r;
	};
	const r1 = rec("r1", "split", "evaluator", "tern", "loop (window 2)", "7", working);
	const r2 = rec("r2", "tab", "generator", "headless", "local", "8", working);
	const projects = [{ id: ID, name: "ballast", slots: 2, host: "headless", added: "x", shown: "ballast", path: repo, status: "ok", why: null, intent: null }];
	const views = makeViews({
		instance: "aaaaaaaa-0000-4000-8000-000000000001", env, poll: 3_600_000,
		list: async () => ({ revision: 1, projects }),
		loops: async () => ({ loops: [{ id: ID, desired: { revision: 1, run: true, mode: "continuous", paused: false }, observed: { stale: false, act: "running", alive: true } }] }),
		read: async () => ballastRepo(issueTree), act: async () => ({}),
	});
	const d = await startDaemon({ env, release: "1.0.0", instance: "aaaaaaaa-0000-4000-8000-000000000001", methods: { ...views.methods, "projects.list": { access: "read", run: () => ({ revision: 1, projects }) } } });
	expect(d.code).toBe(0);
	await views.start();
	cleanup.push(async () => { views.close(); await d.stop(); });
	const open = async (args = ["project", "ballast"]) => {
		const t = await pty([process.execPath, BIN, ...args], { cols: 140, rows: 42, env });
		cleanup.push(() => t.close());
		return t;
	};
	// A fake headless owner for r2 (src/integrations/headless/client.ts's newline JSON): its status lists pending, each
	// send is kept in sent and accepted. No omp runs: the approval goes nowhere but here.
	const owner = (pending) => {
		const socket = join(home, "o.sock"), sent = [];
		mkdirSync(join(state, "workers", r2.tab), { recursive: true });
		writeFileSync(join(state, "workers", r2.tab, "owner.json"), JSON.stringify({ attempt: r2.tab, owner: { pid: 1, start: "x" }, socket, launches: [], status: "running", outcome: null, cleanup: null }));
		const answer = (s, m) => s.write(`${JSON.stringify({ reply: true, ok: true, ...m })}\n`);
		const server = Bun.listen({ unix: socket, socket: { data(s, d) {
			for (const line of new TextDecoder().decode(d).split("\n").filter(Boolean)) {
				const m = JSON.parse(line);
				if (m.op === "send") sent.push(m.frame);
				answer(s, m.op === "status" ? { op: "status", launch: 0, pendingUi: pending } : { op: m.op });
			}
		} } });
		cleanup.push(() => server.stop(true));
		return sent;
	};
	return { open, owner, state, runs, r1, r2, transcript, sessions, daemon: d, report: (r, o) => writeFileSync(r.stateFile, JSON.stringify(o)) };
}

const shot = (t, name) => { const dir = process.env.TUI_SHOTS; if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${name}.txt`), `${t.screen()}\n`); } };
const chosen = (t) => t.screen().split("\n").find((l) => l.includes("▌") && !/▌(Tree|List|Board|Graph|Inspector|Queue|Needs you|Request|Projects|Activity)/.test(l))?.split("▌")[1] ?? "";
// The Project's list selection moved (↓, else ↑ from below it) to the issue titled text; a key that changes nothing is the list's end.
async function pick(t, text) {
	for (const key of [KEY.down, KEY.up]) {
		for (let i = 0; i < 30 && !chosen(t).includes(text); i++) {
			const before = t.screen();
			await t.send(key, 20);
			if (!(await t.waitFor((s) => s !== before, 2_000).then(() => true, () => false))) break;
		}
		if (chosen(t).includes(text)) return;
	}
	expect(chosen(t)).toContain(text);
}
const count = (t, text) => t.screen().split(text).length - 1;
// The Project, its list on issue, then i.
async function details(t, issue, title) {
	await t.waitFor("Window restoration");
	await pick(t, title);
	await t.send("i");
	await t.waitFor(`Session · ${issue} ·`);
}

describe("the session overlay in the terminal views", () => {
	test("details: host, generation and Reveal by host, from the Project and the Dashboard", async () => {
		const w = await world(), t = await w.open();
		await details(t, "tab", TAB);
		await t.waitFor("host headless");
		await t.waitFor("o Reveal: unsupported");
		expect(t.screen()).toContain("generation g1");
		expect(t.screen()).not.toContain("roundhouse agent open");
		shot(t, "agents-details-headless");
		await t.send(KEY.esc);
		// The list takes keys only once the overlay has closed: a key sent before that goes to the overlay.
		await t.waitFor((s) => !s.includes("Session · tab ·"));
		await pick(t, SPLIT);
		await t.send("i");
		await t.waitFor("Session · split ·");
		await t.waitFor("host tern (loop (window 2))");
		expect(t.screen()).toContain("generation g1");
		await t.waitFor("o Reveal: roundhouse agent open r1");
		shot(t, "agents-details-tern");

		const d = await w.open(["dashboard"]);
		await d.waitFor("ballast");
		for (let i = 0; i < 8 && !chosen(d).includes("split"); i++) { await d.send(KEY.down, 150); }
		expect(chosen(d)).toContain("split");
		await d.send("i");
		await d.waitFor("host tern (loop (window 2))");
		// The overlay draws in several frames: wait for its last line rather than assert on the first one.
		await d.waitFor("o Reveal: roundhouse agent open r1");
		shot(d, "agents-dashboard-details");
		await d.send(KEY.esc);
		await d.waitFor((s) => !s.includes("host tern"));
		await d.send("q");
	}, 60_000);

	test("the transcript follows new lines, each once", async () => {
		const w = await world(), t = await w.open();
		await details(t, "tab", TAB);
		await t.send("t");
		await t.waitFor("first-line-zz");
		shot(t, "agents-transcript");
		appendFileSync(w.transcript, msg("second-line-yy") + msg("third-line-xx"));
		await t.waitFor((s) => s.includes("second-line-yy") && s.includes("third-line-xx"), 8_000);
		for (const x of ["first-line-zz", "second-line-yy", "third-line-xx"]) expect(count(t, x)).toBe(1);
		shot(t, "agents-transcript-followed");
		await t.send(KEY.esc);
		await t.waitFor("t Transcript: roundhouse agent transcript r2");
	}, 60_000);

	test("a steer is refused while a question is open, nothing written", async () => {
		const w = await world();
		w.report(w.r2, asking);
		const t = await w.open();
		await details(t, "tab", TAB);
		await t.waitFor("It asks you a question (c1)");
		await t.send("s");
		await t.waitFor((s) => s.split("\n").some((l) => /│ Steer: it is asking a question/.test(l)));
		expect(t.screen()).toContain("Session · tab ·");
		expect(t.screen()).not.toContain("[ Send ]");
		shot(t, "agents-steer-refused");
		expect(readFileSync(w.r2.inboxFile, "utf8")).toBe("");
	}, 60_000);

	test("a steer to a relaunched omp is refused, its draft kept", async () => {
		const w = await world(), t = await w.open();
		await details(t, "tab", TAB);
		await t.waitFor("generation g1");
		await t.send("s");
		await t.waitFor("[ Send ]");
		await t.send("hello again");
		await t.waitFor("hello again█");
		w.report(w.r2, { ...working, generation: "g2" });
		await Bun.sleep(2_500);
		await t.send(KEY.tab);
		await t.waitFor("▌[ Send ]");
		await t.send(KEY.enter);
		await t.waitFor((s) => s.includes("was relaunched (generation g2 now, not g1)"), 15_000);
		shot(t, "agents-steer-stale");
		expect(readFileSync(w.r2.inboxFile, "utf8")).toBe("");
		await t.send(KEY.esc);
		await t.waitFor("generation g2");
		await t.send("s");
		await t.waitFor("hello again");
		expect(t.screen()).toContain("[ Send ]");
		expect(readFileSync(w.r2.inboxFile, "utf8")).toBe("");
	}, 60_000);

	test("with no generation reported, steer is off and says why; it opens once one shows", async () => {
		const w = await world();
		w.report(w.r2, { state: "working" });
		const t = await w.open();
		await details(t, "tab", TAB);
		await t.waitFor("s Steer: unavailable: its omp hasn't said which run it is");
		await t.send("s");
		await t.waitFor((s) => s.split("\n").some((l) => /│ Steer: its omp hasn't said which run it is/.test(l)));
		expect(t.screen()).not.toContain("[ Send ]");
		shot(t, "agents-steer-unbound");
		w.report(w.r2, { ...working, generation: "g5" });
		await t.waitFor("generation g5", 10_000);
		await t.send("s");
		await t.waitFor("[ Send ]");
		expect(t.screen()).toContain("generation g5");
		expect(readFileSync(w.r2.inboxFile, "utf8")).toBe("");
	}, 60_000);

	test("w opens the next waiting agent, or says none waits", async () => {
		const w = await world(), t = await w.open();
		await t.waitFor("Window restoration");
		await t.send("w");
		await t.waitFor("No agent of this project is waiting on you.");
		expect(t.screen()).not.toContain("Session ·");
		w.report(w.r2, asking);
		await t.send("w");
		await t.waitFor("Next waiting agent: tab's generator asks you a question");
		await t.waitFor("Session · tab · r2");
		await t.waitFor("It asks you a question (c1)");
		shot(t, "agents-next-waiting");
	}, 60_000);

	test("w with the daemon gone says it couldn't read, never that none waits", async () => {
		const w = await world(), t = await w.open();
		w.report(w.r2, asking);
		await t.waitFor("Window restoration");
		await w.daemon.stop();
		await t.send("w");
		await t.waitFor("Couldn't read whether an agent of this project waits on you");
		expect(t.screen()).not.toContain("No agent of this project is waiting on you.");
		shot(t, "agents-next-offline");
	}, 60_000);

	// S23c: at the 80×24 floor a request far longer than the sheet scrolls in a box of its own; the scopes and Cancel
	// stay on screen through scrolling and resizes, and nothing reaches the owner until a scope is chosen on purpose.
	test("a long permission request at 80×24: choices and Cancel stay visible, Enter sends only a deliberate choice", async () => {
		const w = await world();
		const title = ["Allow tool: bash", ...Array.from({ length: 40 }, (_, i) => `cmd-line-${String(i + 1).padStart(2, "0")} rm -rf build && make all`)].join("\n");
		const sent = w.owner([["p1", { approval: true, method: "select", title, options: ["Approve", "Approve bash for this session", "Deny"] }]]);
		w.report(w.r2, { state: "waiting_approval", generation: "g1" });
		const t = await w.open();
		await details(t, "tab", TAB);
		await t.waitFor("tool approval: p1");
		await t.resize(80, 24);
		await t.waitFor("Session · tab");
		const controls = (s) => ["[ Allow once ]", "[ Allow for this session ]", "[ Deny ]", "[ Cancel ]"].every((x) => s.includes(x));
		await t.send("p");
		await t.waitFor((s) => controls(s) && s.includes("cmd-line-01"));
		expect(t.screen()).not.toContain("cmd-line-40");
		expect(t.screen()).not.toContain("▌[ "); // nothing preselected
		shot(t, "agents-permit-long-80x24");
		await t.send(KEY.enter);
		await t.waitFor("Choose with ↑↓ first: nothing was sent.");
		await t.send("\x1b[F"); // End: the request's last line, the controls still there
		await t.waitFor((s) => controls(s) && s.includes("cmd-line-40"));
		shot(t, "agents-permit-long-end");
		await t.resize(70, 20);
		await t.waitFor("needs at least 80×24 (now 70×20)");
		await t.send(KEY.enter, 300); // below the floor: heard by nothing
		await t.resize(80, 24);
		await t.waitFor((s) => controls(s) && s.includes("Permit or deny · tab"));
		await t.send(KEY.up); // from none, ↑ is Cancel
		await t.waitFor("▌[ Cancel ]");
		await t.send(KEY.enter);
		await t.waitFor((s) => s.includes("Session · tab") && !s.includes("[ Cancel ]"));
		expect(sent).toEqual([]);
		await t.send("p");
		await t.waitFor("[ Cancel ]");
		for (let i = 0; i < 3; i++) await t.send(KEY.down);
		await t.waitFor("▌[ Deny ]");
		shot(t, "agents-permit-deny-chosen");
		await t.send(KEY.enter);
		await t.waitFor(() => sent.length > 0, 15_000);
		expect(sent).toEqual([{ type: "extension_ui_response", id: "p1", value: "Deny" }]);
	}, 60_000);

	test("a long pasted steer at 80×24 keeps Send, Cancel and the caret in view; q below the floor keeps the draft", async () => {
		const w = await world(), t = await w.open();
		await details(t, "tab", TAB);
		await t.waitFor("generation g1");
		await t.resize(80, 24);
		await t.send("s");
		await t.waitFor("[ Send ]");
		const draft = Array.from({ length: 30 }, (_, i) => `draft-line-${String(i + 1).padStart(2, "0")}`).join("\n");
		await t.send(`\x1b[200~${draft}\x1b[201~`, 150);
		const controls = (s) => s.includes("[ Send ]") && s.includes("[ Cancel ]");
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30█"));
		expect(t.screen()).not.toContain("draft-line-01");
		shot(t, "agents-steer-long-80x24");
		await t.send("\x1b[H"); // Home: the draft's first line, the buttons still there
		await t.waitFor((s) => controls(s) && s.includes("draft-line-01"));
		await t.resize(70, 20);
		await t.waitFor("needs at least 80×24 (now 70×20)");
		await t.send("q");
		await t.send("zz", 300);
		expect(t.exit).toBeNull();
		await t.resize(80, 24);
		await t.waitFor((s) => controls(s) && s.includes("draft-line-30█")); // a new size shows the caret again
		expect(t.screen()).not.toContain("zz");
		await t.send(KEY.tab);
		await t.send(KEY.tab);
		await t.waitFor("▌[ Cancel ]");
		await t.send(KEY.enter);
		await t.waitFor((s) => s.includes("Session · tab") && !s.includes("[ Send ]"));
		await t.send("s");
		await t.waitFor("draft-line-30"); // cancelled, not lost
		expect(readFileSync(w.r2.inboxFile, "utf8")).toBe("");
	}, 60_000);

	test("a finished attempt from the History tab: details and its whole transcript", async () => {
		const w = await world();
		const file = join(w.sessions, "--x--", "2026-01-01T00-00-00-000Z_sess-9.jsonl");
		writeFileSync(file, msg("old-line-one") + msg("old-line-two"));
		writeFileSync(join(w.state, "log.jsonl"), `${JSON.stringify({ runId: "r9", id: "lay", title: "lay title", role: "generator", host: "headless", start: "2026-01-01T09:00:00.000Z", end: "2026-01-01T10:00:00.000Z", omp: { session: "sess-9", cost: 1.5 }, handoff: { message: "shipped", blocker: null, status: "review", commit: "abc" } })}\n`);
		const t = await w.open();
		await t.waitFor("Window restoration");
		await pick(t, LAY);
		await t.send(KEY.tab);
		await t.waitFor("▌Inspector");
		await t.send(RIGHT);
		await t.send(RIGHT);
		await t.waitFor("Implementation");
		await t.send(KEY.down);
		await t.send("i");
		await t.waitFor("Session · lay · r9");
		await t.waitFor("ended");
		expect(t.screen()).toContain("host headless");
		expect(t.screen()).toContain("shipped · status review · commit abc"); // the recorded handoff, shown, never acted on
		shot(t, "agents-finished-details");
		await t.send("t");
		await t.waitFor("Ended: read to its end.");
		expect(t.screen()).toContain("old-line-one");
		expect(t.screen()).toContain("old-line-two");
		shot(t, "agents-finished-transcript");
	}, 60_000);
});
