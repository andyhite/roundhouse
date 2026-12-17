// integrations/omp-usage.js: ompUsage, ompSteps and runUsage, a session's cost from omp's files.
import { describe, expect, spyOn } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { usage } from "../../../src/cli/args.ts";
import { ompSteps, ompUsage, runUsage } from "../../../src/integrations/omp-usage.ts";
import { ompSessionsDir } from "../../../src/integrations/omp.ts";
import { budgetSummary } from "../../../src/loop/budget.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("omp usage", () => {
	test("cost sums the session and its nested subagents; an unreadable transcript leaves it unknown", () => {
		const d = tmp(), file = join(d, "s.jsonl"), stats = join(d, "omp.json");
		const said = (cost) => JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: cost } } } });
		writeFileSync(file, [JSON.stringify({ type: "session" }), said(1.5), JSON.stringify({ type: "message", message: { role: "user" } }), said(0.25)].join("\n"));
		mkdirSync(join(d, "s", "Sub"), { recursive: true });
		writeFileSync(join(d, "s", "A.jsonl"), said(2));
		writeFileSync(join(d, "s", "Sub", "B.jsonl"), said(0.01));
		writeFileSync(stats, JSON.stringify({ id: "abc", file }));
		expect(ompUsage({ ompFile: stats }, d)).toEqual({ session: "abc", cost: 3.76, turns: 2 });
		writeFileSync(stats, JSON.stringify({ id: "abc", file: join(d, "gone.jsonl") }));
		expect(ompUsage({ ompFile: stats }, d)).toEqual({ session: "abc" });
		expect(ompUsage({ ompFile: join(d, "missing.json") }, d)).toBeNull();
	});
	test("a sidecar naming a file outside omp's session directory is neither read nor scanned: its cost is unknown", () => {
		const d = tmp(), sessions = join(d, "sessions"), stats = join(d, "omp.json");
		const said = (cost) => JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: cost } } } });
		mkdirSync(join(d, "out"), { recursive: true });
		mkdirSync(sessions);
		writeFileSync(join(d, "out.jsonl"), said(5)); // a transcript beside the session directory, its "subagents" under out/
		writeFileSync(join(d, "out", "A.jsonl"), said(7));
		const glob = spyOn(Bun.Glob.prototype, "scanSync");
		try {
			for (const file of ["/", "..", `${sessions}/..`, `${sessions}/../out.jsonl`, join(d, "out.jsonl"), `${sessions}x/a.jsonl`]) {
				writeFileSync(stats, JSON.stringify({ id: "abc", file }));
				expect(ompUsage({ ompFile: stats }, sessions)).toEqual({ session: "abc" });
				expect(ompUsage({ ompFile: stats, ompSession: "abc" }, sessions)).toEqual({ session: "abc" }); // the run's own id: still not read
			}
			expect(glob).not.toHaveBeenCalled();
		} finally { glob.mockRestore(); }
		writeFileSync(join(sessions, "s.jsonl"), said(1));
		writeFileSync(stats, JSON.stringify({ id: "abc", file: join(sessions, "s.jsonl") }));
		expect(ompUsage({ ompFile: stats }, sessions)).toEqual({ session: "abc", cost: 1, turns: 1 }); // inside it, read as before
	});
	// The run's id (rec.ompSession, given to omp as --session-id) is known before the sidecar: a run reports it with no
	// sidecar yet, and a sidecar another omp wrote (another id) is ignored, so neither its id nor its cost is the run's.
	// A record from before ompSession takes the sidecar's id.
	test("a run's own session id stands without a sidecar; a sidecar naming another session is ignored; an old record takes the sidecar's", () => {
		const d = tmp(), file = join(d, "s.jsonl"), id = "0b6f6a2e-1f6c-4c3e-9d2a-5d1c2b3a4f5e";
		const rec = { ompFile: join(d, "omp.json"), stateFile: join(d, "state.json"), ompSession: id };
		const call = (i, at) => JSON.stringify({ type: "message", timestamp: at, message: { role: "assistant", content: [{ type: "toolCall", id: i, name: "bash", arguments: { command: "ls" } }], usage: { cost: { total: 1.25 } } } });
		writeFileSync(file, call("c1", "2026-01-01T00:00:00Z"));
		// no sidecar yet, a state file already counting
		writeFileSync(rec.stateFile, JSON.stringify({ state: "working", cost: 1.25 }));
		for (const usage of [ompUsage(rec, d), runUsage(rec, d)]) expect(usage).toEqual({ session: id });
		expect(ompSteps(rec, d)).toBeNull();
		// another omp's sidecar
		writeFileSync(rec.ompFile, JSON.stringify({ id: "11111111-2222-3333-4444-555555555555", file }));
		for (const usage of [ompUsage(rec, d), runUsage(rec, d)]) expect(usage).toEqual({ session: id });
		expect(ompSteps(rec, d)).toBeNull();
		// its own
		writeFileSync(rec.ompFile, JSON.stringify({ id, file }));
		expect(ompUsage(rec, d)).toEqual({ session: id, cost: 1.25, turns: 1 });
		expect(runUsage(rec, d)).toEqual({ session: id, cost: 1.25 });
		expect(ompSteps(rec, d)).toMatchObject({ count: 1, current: { name: "bash", target: "" } }); // a command is never a target
		// an old record: any sidecar is its own, none is no session
		const old = { ompFile: join(d, "old.json"), stateFile: join(d, "none.json") };
		expect([ompUsage(old, d), runUsage(old, d), ompSteps(old, d)]).toEqual([null, null, null]);
		writeFileSync(old.ompFile, JSON.stringify({ id: "s-old", file }));
		expect(ompUsage(old, d)).toEqual({ session: "s-old", cost: 1.25, turns: 1 });
		expect(ompSteps(old, d)).toMatchObject({ count: 1 });
	});
	test("omp's session directory: PI_CODING_AGENT_SESSION_DIR, else PI_CODING_AGENT_DIR's sessions, else ~/.omp/agent/sessions", () => {
		expect(ompSessionsDir({ HOME: "/h" })).toBe("/h/.omp/agent/sessions");
		expect(ompSessionsDir({ HOME: "/h", PI_CODING_AGENT_DIR: "/a" })).toBe("/a/sessions");
		expect(ompSessionsDir({ HOME: "/h", PI_CODING_AGENT_DIR: "/a", PI_CODING_AGENT_SESSION_DIR: "/s/" })).toBe("/s");
	});
	test("a running session's cost comes from its state file, without opening the transcript; no cost there falls back to the transcript", () => {
		const d = tmp(), file = join(d, "s.jsonl"), rec = { ompFile: join(d, "omp.json"), stateFile: join(d, "state.json") };
		writeFileSync(rec.ompFile, JSON.stringify({ id: "abc", file: join(d, "gone.jsonl") })); // no transcript to open
		writeFileSync(rec.stateFile, JSON.stringify({ state: "working", cost: 2.755 }));
		expect(runUsage(rec)).toEqual({ session: "abc", cost: 2.76 });
		const f = join(tmp(), "log.jsonl");
		writeFileSync(f, "");
		expect(budgetSummary(f, null, { run: 0, records: [{ runId: "r", id: "x", ...rec }], ids: ["x"] }).issues.x.active).toEqual({ usd: 2.76, unknown: 0, sessions: 1 });
		writeFileSync(file, JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 0.5 } } } }));
		writeFileSync(rec.ompFile, JSON.stringify({ id: "abc", file }));
		for (const state of ["{torn", JSON.stringify({ state: "working", cost: "1" })]) { // torn, or no usable cost: the transcript
			writeFileSync(rec.stateFile, state);
			expect(budgetSummary(f, null, { records: [{ runId: "r", id: "x", ...rec }], ids: ["x"], sessions: d }).issues.x.active.usd).toBe(0.5);
		}
		expect(runUsage({})).toBeNull();
	});
	test("the extension's running cost, subagents included, matches ompUsage over the transcripts", async () => {
		const d = tmp(), file = join(d, "s.jsonl"), rec = { ompFile: join(d, "omp.json"), stateFile: join(d, "state.json") };
		const handlers = {};
		const oneShot = (await import("../../../omp/extensions/one-shot.ts")).default; // imported before the env patch: that stays synchronous, so no other concurrent test sees it
		const saved = process.env.ROUNDHOUSE_MANAGED; // a managed session's guard needs omp's zod, which this fake lacks
		delete process.env.ROUNDHOUSE_MANAGED;
		const savedState = process.env.ROUNDHOUSE_STATE;
		process.env.ROUNDHOUSE_STATE = rec.stateFile;
		try { oneShot({ on: (name, fn) => (handlers[name] ??= []).push(fn) }); }
		finally { if (savedState === undefined) delete process.env.ROUNDHOUSE_STATE; else process.env.ROUNDHOUSE_STATE = savedState; }
		if (saved !== undefined) process.env.ROUNDHOUSE_MANAGED = saved;
		const main = { agent: { kind: "main" } }, sub = { agent: { kind: "sub" } };
		const say = (ctx, cost, role = "assistant") => { for (const h of handlers.message_end) h({ message: { role, usage: { cost: { total: cost } } } }, ctx); };
		const said = (cost) => JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: cost } } } });
		mkdirSync(join(d, "s"), { recursive: true });
		writeFileSync(file, [said(0.0123), said(1.5)].join("\n"));
		writeFileSync(join(d, "s", "A.jsonl"), [said(0.4567), said(2)].join("\n"));
		writeFileSync(rec.ompFile, JSON.stringify({ id: "abc", file }));
		for (const h of handlers.agent_start) h({}, main);
		say(main, 0.0123);
		say(sub, 0.4567); // a subagent's message lands between the main agent's events
		say(main, 0, "user");
		say(sub, 2);
		say(main, 1.5);
		expect(runUsage(rec)).toEqual({ session: "abc", cost: 3.97 });
		expect(runUsage(rec).cost).toBe(ompUsage(rec, d).cost);
	});
});
