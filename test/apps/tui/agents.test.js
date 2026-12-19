// The session overlay without a terminal (apps/tui/agents.ts, state.ts's overlay keys and settledAgent, ops.ts's agent
// commands): each action is offered only where `agent show` gives it a command, a steer keeps the generation it was
// opened on and its draft through a refusal, a permission carries the exact request and generation shown, a transcript
// read starts at the last cursor, and the next waiting agent is the one after the session shown.
import { describe, expect, test } from "bun:test";
import { agentOf, nextWaiting, permitChoices, transcriptFollow, UNBOUND, waitingOutcome } from "../../../apps/tui/agents.ts";
import { issueOps } from "../../../apps/tui/ops.ts";
import { dashboard, draftOf, mayQuit, press, settledAgent, start, steerDraft } from "../../../apps/tui/state.ts";

const P = "11111111-1111-4111-8111-111111111111";
const OPTIONS = ["Approve", "Approve bash for this session", "Deny"];
const act = (command) => ({ command });
const no = (why, unsupported) => ({ why, ...(unsupported ? { unsupported } : {}) });
// agent show --json as src/integrations/agent-command.ts answers it
const shown = (over = {}) => ({
	attempt: "r1", issue: "a1", title: "a1 title", role: "generator", run: "running", host: "headless", instance: "local", handle: "tok",
	state: "working", since: null, tool: null, cost: 0.5, generation: "g1", question: null, permission: false, transcript: "/s/x.jsonl", handoff: null,
	actions: { transcript: act("roundhouse agent transcript r1 --follow"), steer: act("roundhouse agent steer r1 --generation g1 -m <text>"), answer: no("it isn't asking a question"),
		permission: no("no permission is pending"), reveal: no("a headless session has no native view: read its transcript", true) },
	...over,
});
const ctx = (agent) => ({ width: "wide", keys: () => [], open: () => null, session: () => ({ project: P, attempt: "r1", issue: "a1" }), agent: () => (agent ? agentOf(agent) : null) });
const keys = (nav, list, c) => list.reduce((n, k) => press(n, typeof k === "string" ? (k.length === 1 ? { name: k, sequence: k } : { name: k }) : k, c).nav, nav);

describe("the session overlay's actions", () => {
	test("i opens the details; Esc closes; an action with no command says why and sends nothing", () => {
		const c = ctx(shown({ state: "waiting_input", question: "c1", actions: { ...shown().actions, steer: no("it is asking a question: answer it, a message isn't an answer") } }));
		let nav = keys(start(dashboard()), ["i"], c);
		expect(nav.session).toMatchObject({ project: P, attempt: "r1", mode: "details" });
		const out = press(nav, { name: "s", sequence: "s" }, c);
		expect([out.effect, out.nav.session.mode, out.nav.session.error]).toEqual([undefined, "details", "Steer: it is asking a question: answer it, a message isn't an answer"]);
		const reveal = press(nav, { name: "o", sequence: "o" }, c);
		expect([reveal.effect, reveal.nav.session.error]).toEqual([undefined, "Reveal: a headless session has no native view: read its transcript"]);
		nav = keys(nav, ["escape"], c);
		expect(nav.session).toBeNull();
		// i where no session is selected says why, opening nothing
		expect(press(start(dashboard()), { name: "i", sequence: "i" }, { ...c, session: () => ({ why: "Select a session first." }) })).toMatchObject({ notice: "Select a session first.", nav: { session: null } });
	});

	test("a steer is bound to the generation it opened on, keeps its draft through a refusal, and is refused here once a question opens", () => {
		let c = ctx(shown());
		let nav = keys(start(dashboard()), ["i", "s", "h", "i", "tab"], c);
		expect(nav.session).toMatchObject({ mode: "steer", generation: "g1", focus: "send" });
		// relaunched since (the overlay re-read g2): the steer still carries g1, so the command refuses it
		c = ctx(shown({ generation: "g2" }));
		const out = press(nav, { name: "return" }, c);
		expect(out.effect).toMatchObject({ kind: "steer", project: P, attempt: "r1", generation: "g1", text: "hi" });
		const refused = settledAgent(out.nav, out.effect, { ok: false, error: "a1's omp was relaunched (generation g2 now, not g1): look at it again. Nothing was sent." });
		expect(refused.nav.session).toMatchObject({ mode: "steer", busy: null, error: "a1's omp was relaunched (generation g2 now, not g1): look at it again. Nothing was sent." });
		expect(draftOf(refused.nav, P, steerDraft("r1")).text).toBe("hi");
		// a question opened since: Send is refused before anything is sent, the draft kept
		const asked = ctx(shown({ question: "c1", actions: { ...shown().actions, steer: no("it is asking a question: answer it, a message isn't an answer") } }));
		const held = press(refused.nav, { name: "return" }, asked);
		expect([held.effect, held.nav.session.error]).toEqual([undefined, "it is asking a question: answer it, a message isn't an answer Nothing was sent; your draft is kept."]);
		// sent: the draft goes, the overlay returns to the details saying so
		nav = press(refused.nav, { name: "return" }, ctx(shown())).nav;
		const done = settledAgent(nav, { ...out.effect, sent: nav.session.busy, rev: draftOf(nav, P, steerDraft("r1")).rev }, { ok: true, message: "Sent to a1's agent." });
		expect([done.nav.session.mode, done.nav.session.note, draftOf(done.nav, P, steerDraft("r1")).text]).toEqual(["details", "Sent to a1's agent.", ""]);
	});

	test("a permission is sent against the request and generation shown, with only the choices its form offers", () => {
		const waiting = shown({ state: "waiting_approval", permission: true, requests: [{ id: "p1", title: "Allow tool: bash", options: OPTIONS }],
			actions: { ...shown().actions, steer: no("a permission is pending: decide it first"), permission: act("roundhouse agent permission r1 --request p1 --generation g1 --allow-once|--allow-session|--deny") } });
		const c = ctx(waiting);
		let nav = keys(start(dashboard()), ["i", "p"], c);
		expect(nav.session).toMatchObject({ mode: "permit", request: "p1", generation: "g1", choices: ["allow-once", "allow-session", "deny"], pick: null });
		// nothing is preselected: Enter before a choice sends nothing, whatever the first scope is
		const early = press(nav, { name: "return" }, c);
		expect([early.effect, early.nav.session.mode, early.nav.session.error]).toEqual([undefined, "permit", "Choose with ↑↓ first: nothing was sent."]);
		// PgDn Home End scroll the request's text, choosing nothing
		for (const k of ["pagedown", "home", "end"]) expect(press(nav, { name: k }, c)).toMatchObject({ scroll: k === "pagedown" ? { pages: 1 } : k === "home" ? "start" : "end", nav: { session: { pick: null } } });
		nav = keys(nav, ["down", "down", "down"], c);
		expect(press(nav, { name: "return" }, c).effect).toMatchObject({ kind: "permit", request: "p1", choice: "deny", generation: "g1" });
		// Cancel, the row after the scopes (↑ from none reaches it): Enter there returns to the details, nothing sent
		const cancel = keys(early.nav, ["up"], c);
		expect(cancel.session).toMatchObject({ pick: 3, error: null });
		const out = press(cancel, { name: "return" }, c);
		expect([out.effect, out.nav.session.mode]).toEqual([undefined, "details"]);
		expect(keys(nav, ["down"], c).session.pick).toBe(3); // deny → Cancel, then round to the first scope
		expect(keys(nav, ["down", "down"], c).session.pick).toBe(0);
		// a Tern session's approvals are decided in its tab: unsupported, nothing sent
		const tern = ctx(shown({ host: "tern", actions: { ...shown().actions, permission: no("its tool approvals are decided in its Tern tab (roundhouse agent open)", true) } }));
		expect(press(keys(start(dashboard()), ["i"], tern), { name: "p", sequence: "p" }, tern).nav.session.error).toBe("Permit or deny: its tool approvals are decided in its Tern tab (roundhouse agent open)");
		// options in no known form: nothing is chosen for it
		expect(permitChoices({ id: "p2", title: null, options: ["Approve Once", "Always Approve"] })).toEqual([]);
		expect(permitChoices({ id: "p3", title: null, options: ["Deny", "Approve"] })).toEqual(["allow-once", "deny"]);
	});

	test("with no generation shown, steer and permit are off and say why; one shown later is bound, never the latest at send", () => {
		const waiting = (over) => shown({ state: "waiting_approval", permission: true, requests: [{ id: "p1", title: null, options: OPTIONS }],
			actions: { ...shown().actions, steer: no("a permission is pending: decide it first"), permission: act("roundhouse agent permission r1 --request p1 --allow-once|--allow-session|--deny") }, ...over });
		// the command offered unscoped (no state generation): the overlay refuses both, nothing sent
		const unknown = ctx(shown({ generation: null, actions: { ...shown().actions, steer: act("roundhouse agent steer r1 -m <text>") } }));
		expect(agentOf(shown({ generation: null })).actions.steer).toEqual({ command: null, why: UNBOUND, unsupported: false });
		let nav = keys(start(dashboard()), ["i"], unknown);
		const s = press(nav, { name: "s", sequence: "s" }, unknown);
		expect([s.effect, s.nav.session.mode, s.nav.session.error]).toEqual([undefined, "details", `Steer: ${UNBOUND}`]);
		const pc = ctx(waiting({ generation: null }));
		const p = press(keys(start(dashboard()), ["i"], pc), { name: "p", sequence: "p" }, pc);
		expect([p.effect, p.nav.session.mode, p.nav.session.error]).toEqual([undefined, "details", `Permit or deny: ${UNBOUND}`]);

		// a draft written on g1, the generation then lost: Send refuses, the draft kept; s stays off until one shows
		nav = keys(start(dashboard()), ["i", "s", "h", "i", "tab"], ctx(shown()));
		const lost = press(nav, { name: "return" }, unknown);
		expect([lost.effect, lost.nav.session.error]).toEqual([undefined, `${UNBOUND} Nothing was sent; your draft is kept.`]);
		nav = keys(lost.nav, ["escape"], unknown);
		expect(press(nav, { name: "s", sequence: "s" }, unknown).nav.session.mode).toBe("details");
		expect(draftOf(nav, P, steerDraft("r1")).text).toBe("hi");
		// the generation appears: s opens on it with the kept draft, and sends for it
		const g3 = ctx(shown({ generation: "g3" }));
		nav = keys(nav, ["s", "tab"], g3);
		expect(nav.session).toMatchObject({ mode: "steer", generation: "g3" });
		expect(press(nav, { name: "return" }, g3).effect).toMatchObject({ kind: "steer", generation: "g3", text: "hi" });

		// a request id reused by a relaunched omp: the decision stays bound to the generation it was opened on
		const g1 = ctx(waiting({}));
		nav = keys(start(dashboard()), ["i", "p", "down"], g1); // a scope chosen on purpose: none is preselected
		expect(press(nav, { name: "return" }, ctx(waiting({ generation: "g2" }))).effect).toMatchObject({ kind: "permit", request: "p1", generation: "g1" });
	});

	test("below the floor q never quits from under a steer's draft; Ctrl+C always does", () => {
		const c = ctx(shown());
		const q = { name: "q", sequence: "q" }, ctrlC = { name: "c", ctrl: true };
		const steer = keys(start(dashboard()), ["i", "s", { name: "paste", sequence: "line one\nline two" }], c);
		expect([mayQuit(steer, q), mayQuit(steer, ctrlC)]).toEqual([false, true]);
		expect(draftOf(steer, P, steerDraft("r1")).text).toBe("line one\nline two");
		expect(mayQuit(keys(steer, ["escape"], c), q)).toBe(true); // the details: no field to type into
		// PgUp PgDn Home End scroll the draft from any focus, never typing or sending
		for (const n of [steer, keys(steer, ["tab"], c)]) {
			const out = press(n, { name: "pageup" }, c);
			expect([out.scroll, out.effect, draftOf(out.nav, P, steerDraft("r1")).text]).toEqual([{ pages: -1 }, undefined, "line one\nline two"]);
		}
	});

	test("the next waiting agent is the one after the session shown, wrapping; none says so", () => {
		const a = { project: "p", attempt: "r1", issue: "a1" }, b = { project: "p", attempt: "r2", issue: "a2" }, c = { project: "q", attempt: "r1", issue: "b1" };
		expect(nextWaiting([], null)).toBeNull();
		expect(nextWaiting([a, b, c], null)).toEqual(a);
		expect(nextWaiting([a, b, c], a)).toEqual(b);
		expect(nextWaiting([a, b, c], { project: "q", attempt: "r1" })).toEqual(a); // same attempt id, another project's: told apart
		expect(nextWaiting([b], b)).toEqual(b);
		expect(press(start(dashboard()), { name: "w", sequence: "w" }, ctx(null)).effect).toEqual({ kind: "nextAgent" });
	});

	test("w says none waits only when every read answered; a failed read is named with why, another project's hit kept", () => {
		const r1 = { attempt: "r1", issue: "a1" }, r2 = { attempt: "r2", issue: "b1" };
		const p = (agents) => ({ project: "p", name: "alpha", agents }), q = (agents) => ({ project: "q", name: "beta", agents });
		const down = { project: "q", name: "beta", why: "The daemon isn't answering." }, refused = { project: "p", name: "alpha", why: "exit 2" };
		// all empty: none waits
		expect(waitingOutcome([p([]), q([])], null, "dashboard")).toEqual({ pick: null, count: 0, none: "No agent is waiting on you.", missed: "" });
		expect(waitingOutcome([p([])], null, "project").none).toBe("No agent of this project is waiting on you.");
		// normal: the next after the one shown, across projects
		expect(waitingOutcome([p([r1]), q([r2])], { project: "p", attempt: "r1" }, "dashboard")).toEqual({ pick: { project: "q", a: r2 }, count: 2, none: "No agent is waiting on you.", missed: "" });
		// offline: the only read failed, so nothing says none waits
		expect(waitingOutcome([{ ...down, project: "p", name: "alpha" }], null, "project").none).toBe("Couldn't read whether an agent of this project waits on you: alpha: The daemon isn't answering.");
		expect(waitingOutcome([down], null, "dashboard").none).toBe("Couldn't read whether an agent waits on you in beta: The daemon isn't answering.");
		// partial failure: the hit elsewhere is kept and the miss named; with no hit, none waits only in the projects read
		expect(waitingOutcome([p([r1]), down], null, "dashboard")).toEqual({ pick: { project: "p", a: r1 }, count: 1, none: expect.any(String), missed: " Couldn't read whether one waits in beta: The daemon isn't answering." });
		expect(waitingOutcome([p([]), down], null, "dashboard").none).toBe("No agent waits on you in the projects read; couldn't read whether one waits in beta: The daemon isn't answering.");
		expect(waitingOutcome([refused, down], null, "dashboard").none).toBe("Couldn't read whether an agent waits on you in alpha: exit 2 · beta: The daemon isn't answering.");
	});

	test("agent show's answer is narrowed: a malformed one is refused, never cast", () => {
		expect(agentOf(shown())).toMatchObject({ attempt: "r1", host: "headless", transcript: true, actions: { reveal: { command: null, unsupported: true } } });
		expect(agentOf({ ...shown(), actions: { ...shown().actions, steer: 3 } })).toBeNull();
		expect(agentOf({ ...shown(), requests: [{ title: "no id" }] })).toBeNull();
	});
});

describe("the agent commands the overlay runs", () => {
	const fake = (answer) => {
		const calls = [];
		return { calls, ops: issueOps({ run: async (cmd) => { calls.push(cmd.slice(1)); return { code: 0, signal: null, out: "", err: "", timedOut: false, ...answer(cmd) }; }, cwd: "/p", project: P, env: {}, roundhouse: ["rh"] }) };
	};

	test("each is bound to the project's checkout and carries what was shown", async () => {
		const { calls, ops } = fake(() => ({ out: "Sent." }));
		await ops.agentSteer("r1", "g1", "run the tests");
		await ops.agentPermit("r1", "p1", "allow-session", "g1");
		await ops.agentOpen("r1");
		expect(calls).toEqual([
			["agent", "steer", "r1", "--generation", "g1", "--checkout", P, "-m", "run the tests"],
			["agent", "permission", "r1", "--request", "p1", "--allow-session", "--generation", "g1", "--checkout", P],
			["agent", "open", "r1", "--checkout", P],
		]);
	});

	test("a transcript read starts at the cursor given and ends at the last one, so nothing is read twice", async () => {
		const line = (cursor, text) => JSON.stringify({ cursor, at: "2026-01-01T00:00:01.000Z", kind: "assistant", text });
		const { calls, ops } = fake(() => ({ out: `${line(40, "one")}\n${line(90, "two")}\n`, err: "--from 120 continues after this.\n" }));
		const r = await ops.agentTranscript("r1", 10);
		expect(calls[0]).toEqual(["agent", "transcript", "r1", "--from", "10", "--json", "--checkout", P]);
		expect(r).toEqual({ ok: true, transcript: { lines: ["00:00:01 agent: one", "00:00:01 agent: two"], next: 120 } });
		const refused = await fake(() => ({ code: 1, err: "a1's agent has no transcript yet.\n" })).ops.agentTranscript("r1", 0);
		expect(refused).toEqual({ ok: false, error: "a1's agent has no transcript yet." });
	});

	test("a question read is bound to the ask and omp run shown; only a well-formed answer is drawn", async () => {
		const parts = [{ kind: "text", text: "Which?", head: false }, { kind: "choice", name: "w", multiple: true, options: [{ label: "A", checked: true }] }, { kind: "card", text: "Ship?", yes: "Fix", no: "Ignore" }];
		const { calls, ops } = fake(() => ({ out: JSON.stringify({ ask: "c1", parts, why: null }) }));
		expect(await ops.agentQuestion("r1", "c1", "g1")).toEqual({ ok: true, question: { lines: [{ text: "Which?", head: false }, { text: "Choose any of:", head: false }, { text: "□ A (preselected)", head: false }, { text: "? Ship? (Fix or Ignore)", head: false }] } });
		expect(calls[0]).toEqual(["agent", "question", "r1", "--ask", "c1", "--generation", "g1", "--json", "--checkout", P]);
		expect(await fake(() => ({ out: JSON.stringify({ parts: null, why: "its ask is in a form roundhouse can't read" }) })).ops.agentQuestion("r1", "c1", null)).toEqual({ ok: true, question: { lines: null, why: "its ask is in a form roundhouse can't read" } });
		const odd = { ok: false, error: "roundhouse agent question answered something unexpected" };
		expect(await fake(() => ({ out: JSON.stringify({ parts: [{ kind: "html", html: "<b>x</b>" }] }) })).ops.agentQuestion("r1", "c1", null)).toEqual(odd);
		expect(await fake(() => ({ code: 1, err: "a1's agent asks something else now (question c2): read that one instead. Nothing was read.\n" })).ops.agentQuestion("r1", "c1", null)).toEqual({ ok: false, error: "a1's agent asks something else now (question c2): read that one instead. Nothing was read." });
	});
});

// The overlay's wiring (apps/tui/app.ts): every result redraws, every draw calls open(), the 1s timer calls tick().
describe("the transcript's reads", () => {
	const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
	function world(answer, ended = () => false) {
		const froms = [];
		let draws = 0, f;
		const read = (from) => { froms.push(from); return answer(from); };
		f = transcriptFollow(read, ended, () => { draws++; f.open(); });
		return { f, froms, draws: () => draws };
	}
	const empty = (from) => Promise.resolve({ ok: true, transcript: { lines: [], next: from } });
	const data = (from) => Promise.resolve({ ok: true, transcript: { lines: [`line ${from}`], next: from + 1 } });
	const refused = () => Promise.resolve({ ok: false, error: "no transcript yet" });

	for (const [name, answer] of [["empty", empty], ["data", data], ["refused", refused]]) {
		test(`an instant ${name} result redraws without reading again: one read per tick`, async () => {
			const w = world(answer);
			w.f.open();
			await settle();
			for (let i = 0; i < 50; i++) w.f.open(); // keypresses and unrelated redraws
			await settle();
			expect(w.froms.length).toBe(1);
			expect(w.draws()).toBe(1);
			for (let i = 0; i < 3; i++) { w.f.tick(); await settle(); }
			expect(w.froms.length).toBe(4);
			expect(w.draws()).toBe(4);
		});
	}

	test("never two at once, and each read starts at the last cursor", async () => {
		const pending = [];
		const w = world((from) => new Promise((ok) => pending.push(() => ok({ ok: true, transcript: { lines: [`l${from}`], next: from + 5 } }))));
		w.f.open();
		w.f.tick();
		w.f.open();
		expect(w.froms).toEqual([0]);
		pending.shift()();
		await settle();
		w.f.tick();
		w.f.tick();
		expect(w.froms).toEqual([0, 5]);
		pending.shift()();
		await settle();
		expect(w.f.state).toMatchObject({ lines: ["l0", "l5"], next: 10, reading: false, error: null, done: false });
	});

	test("an ended session gets one more read, to its end, then none", async () => {
		let ended = false;
		const w = world(data, () => ended);
		w.f.open();
		await settle();
		ended = true;
		w.f.tick();
		await settle();
		expect(w.f.state.done).toBe(true);
		for (let i = 0; i < 5; i++) { w.f.tick(); w.f.open(); }
		await settle();
		expect(w.froms).toEqual([0, 1]);
		expect(w.f.state.lines).toEqual(["line 0", "line 1"]);
	});

	test("a refused read keeps the lines read so far and the cursor", async () => {
		let refuse = false;
		const w = world((from) => (refuse ? refused() : data(from)));
		w.f.open();
		await settle();
		refuse = true;
		w.f.tick();
		await settle();
		expect(w.f.state).toMatchObject({ lines: ["line 0"], next: 1, error: "no transcript yet" });
		refuse = false;
		w.f.tick();
		await settle();
		expect(w.froms).toEqual([0, 1, 1]);
		expect(w.f.state.error).toBe(null);
	});
});
