// src/views/service.ts and the shared subscriber (src/views/client.ts) in this process, on a fake registry, supervisor,
// repo reads and clock, wired through in-memory connections that deliver each notification as it is sent (so a
// snapshot's answer and the changes after it can arrive in either order). A connection can lose a frame (a gap), be
// full (a slow client) or close (a reconnect, a replaced daemon). The real socket is in test/src/views/socket.test.js.
import { describe, expect, test } from "bun:test";
import { DaemonError } from "../../../src/daemon/client.ts";
import { MethodError, rpcError } from "../../../src/daemon/protocol.ts";
import { HELD_MAX, subscribe, watchViews } from "../../../src/views/client.ts";
import { makeViews } from "../../../src/views/service.ts";
import { askingOf } from "../../../src/views/model.ts";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

function world({ instance = "inst-1" } = {}) {
	let t = 1_000_000;
	const timers = [];
	const members = [A, B].map((id, i) => ({ id, name: null, slots: 2, host: "tern", added: "2026-12-18T00:00:00Z", shown: i ? "beta" : "alpha", path: `/x/${i ? "beta" : "alpha"}`, status: "ok", why: null, intent: null }));
	const loops = {};
	const loopOf = (id) => (loops[id] ??= { desired: { revision: 0, run: false, mode: "continuous", paused: false }, observed: { stale: false, act: null, alive: false } });
	const repos = {}; // id -> what the next read returns (or throws)
	const reads = [], acts = [];
	const repoOf = (id) => repos[id] ?? { dir: `/x/${id}`, name: id, listed: true, status: null, error: null, waiting: [] };
	const deps = {
		instance, env: { HOME: "/home" }, now: () => t,
		timer: (ms, fn) => { const x = { at: t + ms, fn, dead: false }; timers.push(x); return () => { x.dead = true; }; },
		list: async () => ({ revision: 1, projects: members.map((m) => ({ ...m })) }),
		loops: async () => ({ loops: Object.entries(loops).map(([id, l]) => ({ id, desired: { ...l.desired }, observed: { ...l.observed } })) }),
		read: async (path, id) => { reads.push(id); const r = repoOf(id); if (r instanceof Error) throw r; return structuredClone(r); },
		act: async (kind, ask) => {
			acts.push({ kind, ...ask });
			const l = loopOf(ask.id);
			if (ask.revision !== l.desired.revision) throw new MethodError(rpcError("stale", "loop moved"));
			l.desired = { ...l.desired, revision: l.desired.revision + 1, run: kind === "start" || (l.desired.run && !["drain", "detach"].includes(kind)), paused: kind === "pause" ? true : kind === "resume" ? false : l.desired.paused };
			return { id: ask.id, did: kind === "start" ? "started" : kind, revision: l.desired.revision };
		},
	};
	for (const id of [A, B]) loopOf(id);
	const make = (over = {}) => makeViews({ ...deps, ...over });
	const advance = async (ms) => { t += ms; for (const x of timers.filter((x) => !x.dead && x.at <= t)) { x.dead = true; x.fn(); } await flush(); };
	return { members, loops, repos, reads, acts, make, advance, deps };
}

// An in-memory connection to views: a writer unless role says otherwise. lose(n): the next n notifications are
// "sent" but never arrive (a gap). full: notify refuses (a slow client) until drain().
function wire(views, { instance = "inst-1", client = "cli", role = "writer" } = {}) {
	const listeners = new Set(), closers = new Set(), sinkClosers = new Set(), drains = [];
	const add = (set, fn) => { set.add(fn); return () => { set.delete(fn); }; };
	let lost = 0, closed = false;
	const got = [];
	const sink = {
		id: Math.random(), full: false,
		notify: (method, params) => {
			if (closed || sink.full) return false;
			if (lost > 0) { lost--; return true; }
			got.push({ method, params: structuredClone(params) });
			for (const f of listeners) f(method, structuredClone(params));
			return true;
		},
		onClose: (fn) => add(sinkClosers, fn), onDrain: (fn) => drains.push(fn),
	};
	const session = { hello: { client, role, release: "1", token: "", protocol: { min: 1, max: 1 } }, protocol: 1, conn: sink };
	const conn = {
		hello: { instance, protocol: 1, release: "1", pid: 1, role, capabilities: [] },
		call: async (method, params = {}) => {
			if (closed) throw new DaemonError("unavailable", "closed");
			const m = views.methods[method];
			if (m.access === "write" && role !== "writer") throw new DaemonError("refused", "connect as a writer");
			try { return structuredClone(await m.run(params, session)); } catch (e) {
				if (e instanceof MethodError) throw new DaemonError(e.error.data.kind, e.error.message, e.error.data.next);
				throw e;
			}
		},
		close: () => { if (closed) return; closed = true; for (const f of sinkClosers) f(); for (const f of closers) f(new DaemonError("unavailable", "the daemon closed the connection")); },
		onNotify: (fn) => add(listeners, fn), onClose: (fn) => add(closers, fn),
	};
	// held: what each side keeps registered for this connection (client listeners and closers, the daemon's close callbacks)
	const held = () => ({ listeners: listeners.size, closers: closers.size, sinkClosers: sinkClosers.size });
	return { conn, sink, got, held, lose: (n) => { lost = n; }, drain: () => { sink.full = false; for (const f of drains.splice(0)) f(); } };
}
const kindOf = (p) => p.then(() => null, (e) => e.kind ?? e.message);
// Holds each views.snapshot answer (computed when asked, as the daemon would) until release(), or fails it with fail.
function gateSnapshots(c) {
	const call = c.conn.call, gate = { asked: 0, fail: null, waiting: [] };
	c.conn.call = async (method, params) => {
		if (method !== "views.snapshot") return call(method, params);
		gate.asked++;
		if (gate.fail) { const e = gate.fail; gate.fail = null; throw e; }
		const answer = await call(method, params);
		await new Promise((r) => gate.waiting.push(r));
		return answer;
	};
	gate.release = async () => { await flush(); for (const r of gate.waiting.splice(0)) r(); await flush(); };
	return gate;
}
const strip = (s) => s.projects.map(({ at, ...p }) => p);

describe("shared views", () => {
	test("two subscribers see the same projects, state and enabled actions, and both get each change", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const one = wire(v), two = wire(v, { client: "tern" });
		const s1 = await subscribe(one.conn, { scope: "dashboard" }, () => {}), s2 = await subscribe(two.conn, { scope: "dashboard" }, () => {});
		expect(strip(s1.state())).toEqual(strip(s2.state()));
		expect(s1.state().projects.map((p) => [p.settings.name, p.state, p.actions.start.enabled, p.actions.drain])).toEqual([
			["alpha", "fresh", true, { enabled: false, why: "its loop isn't running", basis: expect.any(String) }], ["beta", "fresh", true, { enabled: false, why: "its loop isn't running", basis: expect.any(String) }]]);
		// another client starts alpha's loop through the views: both see it, with the receipt, at once
		const basis = s1.state().projects[0].actions.start.basis;
		const r = await one.conn.call("views.act", { id: A, action: "start", basis, op: "op-1" });
		expect(r.receipt).toMatchObject({ op: "op-1", action: "start", outcome: "started", client: "cli" });
		const alpha = (s) => s.state().projects.find((p) => p.id === A);
		expect(alpha(s2).loop.desired.run).toBe(true);
		expect(alpha(s2).receipts.map((x) => x.outcome)).toEqual(["started"]);
		expect([alpha(s2).actions.start.enabled, alpha(s2).actions.drain.enabled, alpha(s2).actions.pause.enabled]).toEqual([false, true, true]);
		expect(strip(s1.state())).toEqual(strip(s2.state()));
		// a Dashboard subscription carries no project's details; a Project one does
		expect([alpha(s1).issues, alpha(s1).asking]).toEqual([undefined, undefined]);
		const p = await subscribe(wire(v).conn, { scope: "project", id: A }, () => {});
		expect(p.state().projects.map((x) => x.id)).toEqual([A]);
		expect(p.state().projects[0]).toHaveProperty("decisions");
		expect(p.state().projects[0].asking).toEqual([]);
	});

	test("asking: each session whose omp reports a live question now, from a fresh, whole read alone", () => {
		const repo = (reported, x = {}) => ({ dir: "/x", name: "x", error: null, status: { running: true, active: [{ runId: "r1", id: "i1", role: "generator", title: "T", reported },
			{ runId: "r2", id: "i2", role: "evaluator", reported: { state: "working" } }, { id: "i3", reported }], ...x } });
		const asked = { state: "waiting_input", since: "2026-01-01T00:00:00.000Z", ask: { id: "a1" }, generation: "g1" };
		expect(askingOf(repo(asked))).toEqual([{ run: "r1", ask: "a1", generation: "g1", issue: "i1", title: "T", role: "generator", since: "2026-01-01T00:00:00.000Z" }]);
		// an approval, an ask with no id, a stale or partial read, or no read: nothing to answer from here
		for (const r of [repo({ ...asked, state: "waiting_approval" }), repo({ ...asked, ask: {} }), { ...repo(asked), error: "read failed" }, repo(asked, { unreadable: ["r1.state.json"] }), null])
			expect(askingOf(r)).toEqual([]);
	});

	test("Kata changed elsewhere reaches subscribers on the next poll, with no client's mutation; an unchanged poll sends nothing", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), s = await subscribe(c.conn, { scope: "dashboard" }, () => {});
		await w.advance(10_000);
		expect(c.got).toEqual([]); // same facts: no change, though time moved
		w.repos[B] = { dir: `/x/${B}`, name: B, listed: true, status: null, error: null, waiting: [{ id: "b1", title: "Pick a name", question: { author: "generator", at: new Date(1_000_000).toISOString(), body: "Which name?" } }] };
		await w.advance(10_000);
		expect(c.got.map((n) => [n.method, n.params.project.id])).toEqual([["views.changed", B]]);
		expect(s.state().projects.find((p) => p.id === B).needs.length).toBe(1);
	});

	test("a running loop whose settings changed since it started is marked for a restart, and the mark goes once they match again", async () => {
		const w = world(), v = w.make();
		const running = (settingsChanged) => ({ dir: `/x/${A}`, name: A, listed: true, error: null, waiting: [], status: { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [], settingsChanged } });
		w.repos[A] = running(true);
		await v.start(); await flush();
		const s = await subscribe(wire(v).conn, { scope: "dashboard" }, () => {});
		const marks = () => s.state().projects.map((p) => [p.settings.name, p.settings.restart]);
		expect(marks()).toEqual([["alpha", true], ["beta", false]]);
		w.repos[A] = running(false);
		await w.advance(10_000);
		expect(marks()).toEqual([["alpha", false], ["beta", false]]);
	});

	test("a lost change (a seq gap) makes the client take a fresh snapshot, ending equal to the daemon's", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), whys = [];
		const s = await subscribe(c.conn, { scope: "dashboard" }, (_, why) => whys.push(why));
		c.lose(1);
		w.loops[A].observed.act = "starting"; await v.refresh(A); // lost
		w.loops[B].observed.act = "starting"; await v.refresh(B); // arrives with a gap
		await flush();
		expect(whys).toEqual(["snapshot", "snapshot"]);
		expect(s.state().projects.map((p) => p.loop.observed.act)).toEqual(["starting", "starting"]);
		const fresh = await subscribe(wire(v).conn, { scope: "dashboard" }, () => {});
		expect(strip(s.state())).toEqual(strip(fresh.state()));
	});

	test("a slow client gets nothing queued: once its backlog drains it is told to reset and takes a fresh snapshot", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), whys = [];
		const s = await subscribe(c.conn, { scope: "dashboard" }, (_, why) => whys.push(why));
		c.sink.full = true;
		for (const act of ["starting", "running", "draining"]) { w.loops[A].observed.act = act; await v.refresh(A); }
		expect(c.got).toEqual([]);
		c.drain(); await flush();
		expect(c.got.map((n) => [n.method, n.params.reason])).toEqual([["views.reset", "slow"]]);
		expect(whys).toEqual(["snapshot", "snapshot"]);
		expect(s.state().projects[0].loop.observed.act).toBe("draining");
		// and it follows changes again
		w.loops[A].observed.act = "running"; await v.refresh(A);
		expect(s.state().projects[0].loop.observed.act).toBe("running");
	});

	test("a missing checkout shows its last read, labelled, with start refused and why; it recovers once the checkout is back", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const s = await subscribe(wire(v).conn, { scope: "project", id: A }, () => {});
		Object.assign(w.members[0], { status: "missing", why: "/x/alpha doesn't exist: if it moved, relocate the project to where it is now" });
		const readsBefore = w.reads.length;
		await v.refresh(A);
		const gone = s.state().projects[0];
		expect([gone.state, gone.problem, gone.actions.start]).toEqual(["missing", w.members[0].why, { enabled: false, why: w.members[0].why, basis: expect.any(String) }]);
		expect(gone.summary).not.toBeNull(); // the last read, still shown
		expect(w.reads.length).toBe(readsBefore); // nothing read from where it isn't
		Object.assign(w.members[0], { status: "ok", why: null });
		await v.refresh(A);
		expect([s.state().projects[0].state, s.state().projects[0].actions.start.enabled]).toEqual(["fresh", true]);
	});

	test("a failed read shows the last one as stale; an unreconciled loop enables nothing", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const s = await subscribe(wire(v).conn, { scope: "dashboard" }, () => {});
		w.repos[A] = new Error("kata timed out");
		w.loops[A].observed.stale = true;
		await v.refresh(A);
		const a = s.state().projects[0];
		expect([a.state, a.problem]).toEqual(["stale", "can't read alpha: kata timed out"]);
		expect(Object.values(a.actions).every((x) => !x.enabled && x.why === "the daemon hasn't reconciled this project's loop yet")).toBe(true);
	});

	test("a project subscription never receives another project's changes; no view carries a transcript, detail reads one project's", async () => {
		const w = world(), v = w.make();
		w.repos[B] = { dir: `/x/${B}`, name: B, listed: true, error: null, waiting: [],
			status: { running: true, slots: 1, main: { status: "ok" }, pending: [], recent: [], active: [{ runId: "rb", id: "b1", role: "generator", title: "T", start: 999_000, state: "running", steps: [{ tool: "bash", args: "PRIVATE-B" }] }] } };
		await v.start(); await flush();
		const a = wire(v), dash = wire(v);
		await subscribe(a.conn, { scope: "project", id: A }, () => {});
		const d = await subscribe(dash.conn, { scope: "dashboard" }, () => {});
		w.repos[B].status.active[0].steps.push({ tool: "read", args: "PRIVATE-B2" });
		w.loops[B].observed.act = "running";
		await v.refresh(B);
		expect(a.got).toEqual([]);
		expect(dash.got.length).toBe(1);
		expect(JSON.stringify([d.state(), dash.got])).not.toContain("PRIVATE-B");
		const pb = await subscribe(wire(v).conn, { scope: "project", id: B }, () => {});
		expect(JSON.stringify(pb.state())).not.toContain("PRIVATE-B");
		expect((await a.conn.call("views.detail", { id: B, session: "rb" })).transcript).toEqual({ session: "rb", issue: "b1", role: "generator", steps: [{ tool: "bash", args: "PRIVATE-B" }, { tool: "read", args: "PRIVATE-B2" }] });
		expect((await a.conn.call("views.detail", { id: A, session: "rb" })).transcript).toBeNull();
	});

	test("a stale view can't authorize an action: an old basis, another daemon's, or an action not enabled now does nothing", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), s = await subscribe(c.conn, { scope: "dashboard" }, () => {});
		const old = s.state().projects[0].actions;
		// another client starts it: the old view's basis is stale
		await c.conn.call("views.act", { id: A, action: "start", basis: old.start.basis });
		expect(await kindOf(c.conn.call("views.act", { id: A, action: "drain", basis: old.drain.basis }))).toBe("stale");
		// a view from another daemon instance, same loop state
		const other = world({ instance: "inst-2" }), ov = other.make();
		Object.assign(other.loops[A], structuredClone(w.loops[A]));
		await ov.start(); await flush();
		const foreign = (await subscribe(wire(ov).conn, { scope: "dashboard" }, () => {})).state().projects[0].actions.drain.basis;
		expect(await kindOf(c.conn.call("views.act", { id: A, action: "drain", basis: foreign }))).toBe("stale");
		// another action's basis authorizes nothing else
		expect(await kindOf(c.conn.call("views.act", { id: A, action: "detach", basis: s.state().projects[0].actions.drain.basis }))).toBe("stale");
		// a current view, but start isn't enabled: refused, with its why
		const now = s.state().projects[0].actions;
		expect(await kindOf(c.conn.call("views.act", { id: A, action: "start", basis: now.start.basis }))).toBe("refused");
		// a reader can't act at all
		expect(await kindOf(wire(v, { role: "reader" }).conn.call("views.act", { id: A, action: "drain", basis: now.drain.basis }))).toBe("refused");
		expect(w.acts.map((a) => a.kind)).toEqual(["start"]);
		// the current one acts, with the loop revision it showed and the owner it reaches
		await c.conn.call("views.act", { id: A, action: "drain", basis: now.drain.basis });
		expect(w.acts.at(-1)).toMatchObject({ kind: "drain", revision: 1, expect: { owner: null } });
	});

	test("a start's basis binds the checkout and launch settings it would run with; what is only shown binds nothing", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), s = await subscribe(c.conn, { scope: "dashboard" }, () => {});
		const was = s.state().projects[0].actions;
		// a display name, a repo read: same bases
		w.members[0].shown = "alpha (renamed)";
		w.repos[A] = { dir: `/x/${A}`, name: A, listed: true, status: null, error: null, waiting: [{ id: "a1", title: "Q", question: { author: "generator", at: new Date(1_000_000).toISOString(), body: "?" } }] };
		await v.refresh(A);
		expect(s.state().projects[0].settings.name).toBe("alpha (renamed)");
		expect(s.state().projects[0].actions).toEqual(was);
		// slots, host, session name or the checkout's path: start is stale; restart for the slots it relaunches with and
		// the path; drain isn't
		for (const [k, val] of [["slots", 5], ["host", "headless"], ["name", "other"], ["path", "/y/alpha"]]) {
			const before = { ...w.members[0] };
			w.members[0][k] = val;
			await v.refresh(A);
			const now = s.state().projects[0].actions;
			expect([k, now.start.basis === was.start.basis, now.restart.basis === was.restart.basis, now.drain.basis === was.drain.basis]).toEqual([k, false, k === "host" || k === "name", true]);
			expect(await kindOf(c.conn.call("views.act", { id: A, action: "start", basis: was.start.basis }))).toBe("stale");
			Object.assign(w.members[0], before);
		}
		expect(w.acts).toEqual([]);
		// unchanged: it acts, carrying what it was decided on for the supervisor to check again
		await v.refresh(A);
		await c.conn.call("views.act", { id: A, action: "start", basis: was.start.basis });
		expect(w.acts).toMatchObject([{ kind: "start", revision: 0, expect: { owner: null, checkout: "/x/alpha", launch: { host: "tern", slots: 2, name: null } } }]);
	});

	test("a loop replaced with the same revision makes the old view's actions stale", async () => {
		const w = world(), v = w.make();
		Object.assign(w.loops[A], { desired: { revision: 1, run: true, mode: "continuous", paused: false }, observed: { stale: false, act: "running", alive: true, owner: "o:first" } });
		await v.start(); await flush();
		const c = wire(v), s = await subscribe(c.conn, { scope: "dashboard" }, () => {});
		const old = s.state().projects[0].actions.drain.basis;
		w.loops[A].observed.owner = "o:second"; // crashed and relaunched: revision, alive and act as they were
		expect(await kindOf(c.conn.call("views.act", { id: A, action: "drain", basis: old }))).toBe("stale");
		expect(w.acts).toEqual([]);
	});

	test("a failed registry or loops read refuses an action as unavailable instead of deciding on the cached view", async () => {
		const w = world();
		let failing = null;
		const v = w.make({ loops: async () => { if (failing === "loops") throw new Error("supervisor busy"); return w.deps.loops(); }, list: async () => { if (failing === "list") throw new Error("registry locked"); return w.deps.list(); } });
		await v.start(); await flush();
		const c = wire(v), s = await subscribe(c.conn, { scope: "dashboard" }, () => {});
		const basis = s.state().projects[0].actions.start.basis;
		for (const f of ["loops", "list"]) {
			failing = f;
			expect(await kindOf(c.conn.call("views.act", { id: A, action: "start", basis }))).toBe("unavailable");
		}
		expect(w.acts).toEqual([]);
		failing = null;
		await c.conn.call("views.act", { id: A, action: "start", basis });
		expect(w.acts.map((a) => a.kind)).toEqual(["start"]);
	});

	test("a refusal from the supervisor is a receipt too, and changes nothing", async () => {
		const w = world();
		const v = w.make({ act: async () => { throw new MethodError(rpcError("unsupported", "the headless host isn't available yet")); } });
		await v.start(); await flush();
		const c = wire(v), s = await subscribe(c.conn, { scope: "dashboard" }, () => {});
		expect(await kindOf(c.conn.call("views.act", { id: A, action: "start", basis: s.state().projects[0].actions.start.basis }))).toBe("unsupported");
		expect(s.state().projects[0].receipts).toMatchObject([{ action: "start", outcome: "unsupported", message: "the headless host isn't available yet" }]);
		expect(s.state().projects[0].loop.desired.run).toBe(false);
	});

	test("reconnecting to the same daemon is a fresh snapshot; to a replaced one, a new generation whose state replaces the old", async () => {
		const w = world(), v1 = w.make({ instance: "inst-1" });
		await v1.start(); await flush();
		const w2 = world({ instance: "inst-2" });
		w2.members.splice(1, 1); // beta was removed while the daemon was replaced
		const v2 = w2.make();
		await v2.start(); await flush();
		const plan = [() => wire(v1, { instance: "inst-1" }), () => wire(v1, { instance: "inst-1" }), () => wire(v2, { instance: "inst-2" })];
		const opened = [], seen = [], downs = [];
		const ac = new AbortController();
		let woke = () => {};
		const done = watchViews({
			connect: async () => { const c = plan.shift()?.(); if (!c) throw new DaemonError("unavailable", "no daemon"); opened.push(c); return c.conn; },
			scope: { scope: "dashboard" }, signal: ac.signal, sleep: async () => {}, onDown: (e) => downs.push(e.kind),
			onState: (s, why) => { seen.push([why, s.instance, s.projects.map((p) => p.settings.name)]); woke(); },
		});
		const next = () => new Promise((r) => { woke = r; });
		await flush();
		let wait = next(); opened[0].conn.close(); await wait;
		wait = next(); opened[1].conn.close(); await wait;
		ac.abort();
		await done;
		expect(seen).toEqual([["snapshot", "inst-1", ["alpha", "beta"]], ["snapshot", "inst-1", ["alpha", "beta"]], ["generation", "inst-2", ["alpha"]]]);
		expect(downs).toEqual(["unavailable", "unavailable"]);
		// a basis from the old generation is stale on the new daemon
		const oldBasis = (await subscribe(wire(v1).conn, { scope: "dashboard" }, () => {})).state().projects[0].actions.start.basis;
		expect(await kindOf(wire(v2).conn.call("views.act", { id: A, action: "start", basis: oldBasis }))).toBe("stale"); // the watch closed its own on abort
	});

	test("a registry or loop write through the daemon refreshes the views at once", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), s = await subscribe(c.conn, { scope: "dashboard" }, () => {});
		const wrapped = v.afterWrites({ "loops.pause": { access: "write", run: async (p) => { w.loops[p.id].desired = { ...w.loops[p.id].desired, run: true, paused: true, revision: 9 }; return {}; } } });
		await wrapped["loops.pause"].run({ id: B }, {});
		await flush();
		expect(s.state().projects[1].loop.desired).toMatchObject({ paused: true, revision: 9 });
		expect(s.state().projects[1].actions.resume.enabled).toBe(true);
		// a project removed from the registry disappears from every subscription
		w.members.splice(0, 1);
		await v.sync();
		expect(s.state().projects.map((p) => p.id)).toEqual([B]);
	});

	test("a project added to the registry is subscribable at once, before any refresh has run", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const C = "33333333-3333-4333-8333-333333333333";
		w.members.push({ ...w.members[0], id: C, shown: "gamma", path: "/x/gamma" });
		const c = wire(v);
		const s = await subscribe(c.conn, { scope: "project", id: C }, () => {});
		expect(s.state().projects.map((p) => p.id)).toEqual([C]);
		// an id the registry doesn't hold is still refused
		expect(await kindOf(c.conn.call("views.subscribe", { scope: "project", id: "44444444-4444-4444-8444-444444444444" }))).toBe("refused");
	});

	test("a fresh snapshot that fails on a still-open connection, with no later change, is reported and recovered by reconnecting", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const opened = [], seen = [], downs = [], waits = [];
		const ac = new AbortController();
		const done = watchViews({
			connect: async () => { const c = wire(v); opened.push(c); if (opened.length === 1) gateSnapshots(c).fail = new DaemonError("unavailable", "views.snapshot got no answer in 3000 ms"); return c.conn; },
			scope: { scope: "dashboard" }, signal: ac.signal, sleep: async (ms) => { waits.push(ms); }, onDown: (e) => downs.push(e.message),
			onState: (s, why) => seen.push([why, s.projects.map((p) => p.loop.observed.act)]),
		});
		await flush();
		opened[0].lose(1);
		w.loops[A].observed.act = "starting"; await v.refresh(A); // lost
		w.loops[B].observed.act = "starting"; await v.refresh(B); // a gap: its snapshot times out, and nothing more arrives
		await flush();
		expect(downs).toEqual(["views.snapshot got no answer in 3000 ms"]);
		expect(waits).toEqual([100]);
		expect(opened.length).toBe(2);
		expect(seen).toEqual([["snapshot", [null, null]], ["snapshot", ["starting", "starting"]]]); // never the stale one again as fresh
		const fresh = await subscribe(wire(v).conn, { scope: "dashboard" }, () => {});
		expect(seen.at(-1)[1]).toEqual(fresh.state().projects.map((p) => p.loop.observed.act));
		ac.abort();
		await done;
	});

	test("a reset that arrives while a fresh snapshot is awaited reads again, ending equal to the daemon's", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), gate = gateSnapshots(c), whys = [];
		const s = await subscribe(c.conn, { scope: "dashboard" }, (_, why) => whys.push(why));
		c.lose(1);
		w.loops[A].observed.act = "starting"; await v.refresh(A); // lost
		w.loops[B].observed.act = "starting"; await v.refresh(B); // a gap: a snapshot is asked for and held back
		expect(gate.asked).toBe(1);
		c.sink.full = true;
		w.loops[A].observed.act = "running"; await v.refresh(A); // dropped: the held snapshot predates it
		c.drain(); await flush(); // the reset arrives during the snapshot
		await gate.release();
		expect(gate.asked).toBe(2);
		await gate.release();
		expect(s.state().projects.map((p) => p.loop.observed.act)).toEqual(["running", "starting"]);
		expect(whys).toEqual(["snapshot", "snapshot", "snapshot"]);
	});

	test("more changes than can be held during a snapshot are dropped for one more fresh read", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), gate = gateSnapshots(c);
		const s = await subscribe(c.conn, { scope: "dashboard" }, () => {});
		c.sink.notify("views.reset", { sub: s.sub, instance: "inst-1", reason: "slow" });
		for (let i = 0; i <= HELD_MAX; i++) c.sink.notify("views.changed", { sub: s.sub, instance: "inst-1", seq: 1000 + i, project: { id: A, removed: true } });
		await gate.release();
		expect(gate.asked).toBe(2);
		await gate.release();
		expect(s.state().projects.map((p) => p.id)).toEqual([A, B]); // none of the dropped changes applied
	});

	test("a frame-limit refusal ends the watch with that error, at subscribe or at a fresh snapshot, without retrying", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const tooLarge = () => new DaemonError("too-large", "the answer is over the frame limit", "Ask for a narrower scope.");
		let connects = 0;
		const refused = wire(v);
		refused.conn.call = async () => { throw tooLarge(); };
		const first = watchViews({ connect: async () => { connects++; return refused.conn; }, scope: { scope: "dashboard" }, sleep: async () => {}, onState: () => {} });
		expect(await kindOf(first)).toBe("too-large");
		expect(connects).toBe(1);
		const c = wire(v), downs = [];
		gateSnapshots(c).fail = tooLarge();
		const later = watchViews({ connect: async () => { connects++; return c.conn; }, scope: { scope: "dashboard" }, sleep: async () => {}, onDown: (e) => downs.push(e), onState: () => {} });
		await flush();
		w.loops[A].observed.act = "starting"; c.lose(1); await v.refresh(A);
		w.loops[B].observed.act = "starting"; await v.refresh(B);
		expect(await kindOf(later)).toBe("too-large");
		expect([connects, downs]).toEqual([2, []]);
	});

	test("aborting a watch while its fresh snapshot is awaited ends it cleanly: nothing is reported after", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), gate = gateSnapshots(c), seen = [], downs = [];
		const ac = new AbortController();
		const done = watchViews({ connect: async () => c.conn, scope: { scope: "dashboard" }, signal: ac.signal, sleep: async () => {}, onDown: (e) => downs.push(e), onState: (_, why) => seen.push(why) });
		await flush();
		c.lose(1);
		w.loops[A].observed.act = "starting"; await v.refresh(A);
		w.loops[B].observed.act = "starting"; await v.refresh(B);
		expect(gate.asked).toBe(1);
		ac.abort();
		await done;
		await gate.release();
		expect([seen, downs]).toEqual([["snapshot"], []]);
	});

	test("Project opens on a Dashboard's connection, refused or closed, even mid-snapshot, leave only the Dashboard registered and still fed", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), dash = [];
		const d = await subscribe(c.conn, { scope: "dashboard" }, (s) => dash.push(s.seq));
		const base = c.held();
		expect(base).toEqual({ listeners: 1, closers: 0, sinkClosers: 1 });
		const missing = "44444444-4444-4444-8444-444444444444";
		const disposed = [], call = c.conn.call;
		for (let i = 0; i < 20; i++) {
			// a refused open (no such project) registers nothing that outlives it
			expect(await kindOf(subscribe(c.conn, { scope: "project", id: missing }, () => disposed.push("refused")))).toBe("refused");
			// an open then close (unsubscribe) drops its listener and the daemon's close callback
			const p = await subscribe(c.conn, { scope: "project", id: A }, () => disposed.push(`open ${i}`));
			disposed.length = 0;
			await p.close();
			// a close while its fresh snapshot is in flight: the snapshot that answers reaches no one
			const q = await subscribe(c.conn, { scope: "project", id: B }, () => disposed.push(`pending ${i}`));
			disposed.length = 0;
			const { promise: gate, resolve: answer } = Promise.withResolvers();
			let asked = false;
			c.conn.call = async (method, params) => { if (method === "views.snapshot" && params.sub === q.sub) { asked = true; await gate; } return call(method, params); };
			c.lose(2); // the Dashboard's and q's
			w.loops[B].observed.act = `a${i}`; await v.refresh(B); // lost
			w.loops[B].observed.act = `b${i}`; await v.refresh(B); // a gap: both ask for a snapshot
			await flush();
			expect(asked).toBe(true);
			await q.close();
			answer(); await flush();
			c.conn.call = call;
			expect(disposed).toEqual([]);
		}
		expect(c.held()).toEqual(base);
		expect(v.subscriptions()).toBe(1);
		// the Dashboard took every change (its own resyncs included) and keeps following
		const before = dash.length;
		w.loops[A].observed.act = "running"; await v.refresh(A); await flush();
		expect(dash.length).toBe(before + 1);
		expect(d.state().projects.find((p) => p.id === A).loop.observed.act).toBe("running");
		expect(d.state().projects.find((p) => p.id === B).loop.observed.act).toBe("b19");
	});

	test("Project subscriptions whose fresh snapshot fails on a Dashboard's connection, past the per-connection limit, leave only the Dashboard registered and still fed", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const c = wire(v), dash = [];
		const d = await subscribe(c.conn, { scope: "dashboard" }, (s) => dash.push(s.seq));
		const base = c.held(), call = c.conn.call, failed = [];
		for (let i = 0; i < 20; i++) {
			const q = await subscribe(c.conn, { scope: "project", id: B }, () => {}, (e) => failed.push(e.kind)); // onFail keeps the connection
			c.conn.call = async (method, params) => { if (method === "views.snapshot" && params.sub === q.sub) throw new DaemonError("unavailable", "views.snapshot got no answer in 2000 ms"); return call(method, params); };
			c.lose(2); // the Dashboard's and q's
			w.loops[B].observed.act = `a${i}`; await v.refresh(B); // lost
			w.loops[B].observed.act = `b${i}`; await v.refresh(B); // a gap: both ask for a snapshot, q's fails
			await flush();
			c.conn.call = call;
		}
		expect(failed).toEqual(Array(20).fill("unavailable"));
		expect([c.held(), v.subscriptions()]).toEqual([base, 1]);
		const p = await subscribe(c.conn, { scope: "project", id: A }, () => {});
		expect(p.state().projects.map((x) => x.id)).toEqual([A]);
		const before = dash.length;
		w.loops[A].observed.act = "running"; await v.refresh(A); await flush();
		expect(dash.length).toBe(before + 1);
		expect(d.state().projects.map((x) => x.loop.observed.act)).toEqual(["running", "b19"]);
	});

	test("a watch over many reconnects keeps only the current connection's close and abort listeners", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const ac = new AbortController();
		let aborts = 0;
		const add = ac.signal.addEventListener.bind(ac.signal), remove = ac.signal.removeEventListener.bind(ac.signal);
		ac.signal.addEventListener = (...a) => { if (a[0] === "abort") aborts++; add(...a); };
		ac.signal.removeEventListener = (...a) => { if (a[0] === "abort") aborts--; remove(...a); };
		const opened = [];
		let woke = () => {};
		const done = watchViews({
			connect: async () => { const c = wire(v); opened.push(c); return c.conn; },
			scope: { scope: "dashboard" }, signal: ac.signal, sleep: async () => {}, onState: () => woke(),
		});
		const next = () => new Promise((r) => { woke = r; });
		let wait = next(); await wait;
		for (let i = 0; i < 10; i++) { wait = next(); opened.at(-1).conn.close(); await wait; }
		expect(aborts).toBe(1);
		expect(opened.at(-1).held().closers).toBe(1);
		ac.abort();
		await done;
		expect(aborts).toBe(0);
	});

	test("a watch aborted while it connects closes that connection without subscribing or reporting", async () => {
		const w = world(), v = w.make();
		await v.start(); await flush();
		const ac = new AbortController(), c = wire(v), seen = [];
		await watchViews({ connect: async () => { ac.abort(); return c.conn; }, scope: { scope: "dashboard" }, signal: ac.signal, sleep: async () => {}, onState: (_, why) => seen.push(why) });
		expect([seen, v.subscriptions(), c.held()]).toEqual([[], 0, { listeners: 0, closers: 0, sinkClosers: 0 }]);
	});
});
