// omp/one-shot.js's shutdown pause: a check that finds the session busy is repeated until it is idle.
import { expect, test } from "bun:test";
import oneShot from "../omp/one-shot.js";

// Run the extension against a fake pi with a manual clock (the pause is a plain setTimeout).
function setup() {
	const handlers = {};
	const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
	let now = 0, next = 1;
	const timers = new Map();
	globalThis.setTimeout = (fn, ms) => { timers.set(next, [now + ms, fn]); return next++; };
	globalThis.clearTimeout = (id) => timers.delete(id);
	const managed = process.env.ROUNDHOUSE_MANAGED; // a managed session's guard needs omp's zod, which this fake lacks
	delete process.env.ROUNDHOUSE_MANAGED;
	oneShot({ on: (n, fn) => (handlers[n] ??= []).push(fn) });
	if (managed !== undefined) process.env.ROUNDHOUSE_MANAGED = managed;
	const advance = (ms) => {
		const end = now + ms;
		for (;;) {
			const due = [...timers].filter(([, [t]]) => t <= end).sort((a, b) => a[1][0] - b[1][0])[0];
			if (!due) break;
			timers.delete(due[0]);
			now = due[1][0];
			due[1][1]();
		}
		now = end;
	};
	return { handlers, advance, restore: () => Object.assign(globalThis, real) };
}

test("a busy check is repeated and shuts down once idle, with no further agent_end", () => {
	const t = setup();
	try {
		let idle = false, shutdowns = 0;
		const ctx = { isIdle: () => idle, hasPendingMessages: () => false, shutdown: () => shutdowns++ };
		t.handlers.agent_end[0]({}, ctx);
		t.advance(10_000);
		t.advance(20_000);
		expect(shutdowns).toBe(0); // still busy: kept checking
		idle = true;
		t.advance(10_000);
		expect(shutdowns).toBe(1);
		t.advance(60_000);
		expect(shutdowns).toBe(1); // checking stopped after the shutdown
	} finally { t.restore(); }
});

test("a running retry is not shut down; the check resumes when it ends", () => {
	const t = setup();
	try {
		let shutdowns = 0;
		const ctx = { isIdle: () => true, hasPendingMessages: () => false, shutdown: () => shutdowns++ };
		t.handlers.auto_retry_start[0]({}, ctx);
		t.handlers.agent_end[0]({}, ctx);
		t.advance(60_000);
		expect(shutdowns).toBe(0);
		t.handlers.auto_retry_end[0]({}, ctx);
		t.advance(10_000);
		expect(shutdowns).toBe(1);
	} finally { t.restore(); }
});
