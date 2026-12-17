// integrations/tern-view.js: makeTernView and the degraded-Tern cases.
import { describe, expect } from "bun:test";
import { makeTernView, TERN_EVENTS } from "../../../src/integrations/tern-view.ts";
import { concurrent as test, until } from "../../support/loop-fixture.js";

describe("degraded Tern", () => {
	const quiet = () => new ReadableStream({ start() {} });
	test("a null first tern inspect is reported, kills the child and starts another with a fresh read", async () => {
		const reads = [null, { sessions: [{ name: "s" }] }], broke = [], killed = [];
		let n = 0;
		const view = makeTernView({
			spawn: () => {
				let end; const id = n++;
				return { stdout: quiet(), stderr: new ReadableStream({ start(c) { c.close(); } }), exited: new Promise((r) => { end = r; }), kill: () => { killed.push(id); end(1); } };
			},
			inspect: async () => reads.shift(), after: (fn) => setTimeout(fn, 5), broke: (w) => broke.push(w),
		});
		await view.ready;
		expect(view.known()).toBe(false);
		expect(broke[0]).toBe("tern inspect: it answered nothing usable");
		expect(killed).toEqual([0]);
		await until("the second tern inspect", () => view.known(), 1000);
		expect(view.hasSession("s")).toBe(true);
	});
	test("a failing tern inspect is one message, and still starts another child", async () => {
		const broke = [];
		let n = 0;
		const view = makeTernView({
			spawn: () => {
				let end; n++;
				return { stdout: quiet(), stderr: new ReadableStream({ start(c) { c.close(); } }), exited: new Promise((r) => { end = r; }), kill: () => end(1) };
			},
			inspect: async () => { throw new Error("daemon down"); }, after: (fn) => setTimeout(fn, 5), broke: (w) => broke.push(w),
		});
		await view.ready;
		await until("a second child", () => n >= 2, 1000);
		expect(broke[0]).toBe("tern inspect: daemon down");
		expect(broke.filter((w) => w.startsWith("tern events exited"))).toEqual([]);
		view.close();
	});
});

describe("makeTernView", () => {
	const enc = new TextEncoder();
	// A fake `tern events` child: say(e) writes one JSON line, end(code, stderr) exits it.
	const fakeTern = () => {
		const kids = [];
		const spawn = (cmd) => {
			let out, err, done;
			let open = true;
			const k = { cmd, stdout: new ReadableStream({ start(c) { out = c; } }), stderr: new ReadableStream({ start(c) { err = c; } }), exited: new Promise((r) => { done = r; }) };
			k.say = (e) => out.enqueue(enc.encode(`${typeof e === "string" ? e : JSON.stringify(e)}\n`));
			k.end = (code, stderr = "") => { if (!open) return; open = false; if (stderr) err.enqueue(enc.encode(stderr)); err.close(); out.close(); done(code); };
			k.kill = () => k.end(143);
			kids.push(k);
			return k;
		};
		return { kids, spawn };
	};
	const seen = (f) => until("the view's changes", f);
	test("one tern inspect read, the lines that came meanwhile applied over it, then each event kind", async () => {
		const { kids, spawn } = fakeTern(), timers = [], changed = [];
		let answer;
		const view = makeTernView({ spawn, inspect: () => new Promise((r) => { answer = r; }), after: (fn, ms) => timers.push({ fn, ms }), changed: (id) => changed.push(id ?? "read") });
		try {
			expect(kids[0].cmd).toEqual(["tern", "events", "--filter", TERN_EVENTS]);
			expect([view.known(), view.block(1), view.windows(), view.hasSession("s")]).toEqual([false, null, null, false]);
			kids[0].say({ event: "pane_spawned", pane: 9 });
			await Bun.sleep(10);
			expect(changed).toEqual([]); // held until the read lands
			answer({ sessions: [{ name: "s", tabs: [{ blocks: [{ id: 1, exited: null }] }] }], clients: [{ kind: "window", conn: "c1" }, { kind: "cli", conn: "c2" }] });
			await view.ready;
			expect(view.known()).toBe(true);
			expect(changed).toEqual(["9", "read"]);
			expect(view.block("1")).toEqual({ id: 1, exited: null, session: "s" });
			expect(view.block(9)).toEqual({ id: 9, exited: null });
			expect([view.ids(), view.windows(), view.hasSession("s")]).toEqual([["1", "9"], 1, true]);
			expect(timers.map((t) => t.ms)).toEqual([60_000]); // the backoff resets once this child has run a minute
			for (const e of [{ event: "pane_exited", pane: 1, status: 2 }, { event: "pane_exited", pane: 5 }, { event: "pane_spawned", pane: 1 }, { event: "pane_closed", pane: 9 },
				{ event: "client_connected", kind: "window", conn: "c3" }, { event: "client_connected", kind: "cli", conn: "c4" }, { event: "client_left", conn: "c1" }, "not json"]) kids[0].say(e);
			await seen(() => changed.length === 6);
			expect(changed.slice(2)).toEqual(["1", "5", "1", "9"]); // client events touch no block
			expect(view.block(1)).toEqual({ id: 1, exited: 2, session: "s" });
			expect(view.block(5)).toEqual({ id: 5, exited: -1 });
			expect(view.block(9)).toBeUndefined();
			expect(view.windows()).toBe(1);
			view.add(7, "t");
			expect([view.block("7"), view.hasSession("t")]).toEqual([{ id: 7, exited: null, session: "t" }, true]);
		} finally { view.close(); }
	});
	test("a parked block (in no tab: inspect's detached) is known, never gone, until it closes", async () => {
		const { kids, spawn } = fakeTern();
		const view = makeTernView({ spawn, inspect: async () => ({ sessions: [{ name: "s", tabs: [] }], detached: [{ id: 4, exited: null, keep_open: true }] }), after: () => {} });
		try {
			await view.ready;
			expect(view.block(4)).toEqual({ id: 4, exited: null, keep_open: true, session: null });
			kids[0].say({ event: "pane_exited", pane: 4, status: 7 });
			await seen(() => view.block(4).exited === 7);
			kids[0].say({ event: "pane_closed", pane: 4 });
			await seen(() => view.block(4) === undefined);
		} finally { view.close(); }
	});
	test("an ended child is reported with its first stderr line, nothing is known, and it restarts after a doubling backoff capped at 60 s", async () => {
		const { kids, spawn } = fakeTern(), timers = [], broke = [];
		const view = makeTernView({ spawn, inspect: () => new Promise(() => {}), after: (fn, ms) => timers.push({ fn, ms }), broke: (w) => broke.push(w) });
		for (let i = 0; i < 8; i++) {
			kids[i].end(1, i ? "" : "\n  boom  \nmore");
			await seen(() => timers.length === i + 1);
			expect(view.block(1)).toBeNull();
			timers[i].fn();
			expect(kids).toHaveLength(i + 2);
		}
		expect(broke[0]).toBe("tern events exited 1: boom");
		expect(broke[1]).toBe("tern events exited 1");
		expect(timers.map((t) => t.ms)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
		view.close(); // kills the child: no report, no restart
		await Bun.sleep(10);
		expect([broke.length, timers.length]).toEqual([8, 8]);
		timers[7].fn();
		expect(kids).toHaveLength(9);
	});
	test("a spawn that throws is reported, settles ready, and is retried", async () => {
		const timers = [], broke = [];
		let n = 0;
		const view = makeTernView({ spawn: () => { if (n++ === 0) throw new Error("nope"); return fakeTern().spawn([]); }, inspect: () => new Promise(() => {}), after: (fn, ms) => timers.push({ fn, ms }), broke: (w) => broke.push(w) });
		await view.ready;
		expect([broke, timers.map((t) => t.ms), view.known()]).toEqual([["tern events didn't start: nope"], [1_000], false]);
		timers[0].fn();
		expect(n).toBe(2);
		view.close();
	});
});
