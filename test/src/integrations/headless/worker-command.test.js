// roundhouse worker (src/integrations/headless/worker-command.ts) on a scratch state dir with written owner records, and a
// tiny Unix-socket server speaking the owner's newline-JSON protocol for follow and abort. ps and git are fakes.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { checkoutOf, setUpIdentity } from "../../../../src/runtime/project-state.ts";
import { main } from "../../../../src/integrations/headless/worker-command.ts";
import { scratchDir } from "../../../support/loop-fixture.js";

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

const START = "Fri Dec 18 10:00:00 2026";
async function world() {
	const base = scratchDir("roundhouse-worker-");
	const env = { HOME: join(base, "home"), XDG_STATE_HOME: join(base, "state"), PATH: process.env.PATH };
	const repo = join(base, "repo");
	mkdirSync(join(repo, ".git"), { recursive: true });
	const live = new Set(); // owner pids `ps` knows
	const run = async (cmd) => {
		if (cmd[0] === "ps") return live.has(Number(cmd.at(-1))) ? { code: 0, out: START, err: "" } : { code: 1, out: "", err: "" };
		if (cmd[1] === "rev-parse") return { code: 0, out: join(repo, ".git"), err: "" };
		if (cmd[1] === "ls-files") return { code: 0, out: "", err: "" };
		throw new Error(`unexpected ${cmd.join(" ")}`);
	};
	const { state } = await setUpIdentity(run, await checkoutOf(run, repo, env), { env });
	const workers = join(state.dir, "workers");
	const attempt = (name, rec, spec = { cwd: `/wt/${name}` }) => {
		const dir = join(workers, name);
		mkdirSync(dir, { recursive: true });
		if (rec) writeFileSync(join(dir, "owner.json"), JSON.stringify({ attempt: name, owner: { pid: 4000, start: START }, socket: join(base, "none.sock"), launches: [], status: "running", outcome: null, cleanup: null, ...rec }));
		if (spec) writeFileSync(join(dir, "spec.json"), JSON.stringify(spec));
		return dir;
	};
	const cmd = async (...argv) => {
		const out = [], err = [];
		const code = await main({ argv: ["worker", ...argv], cwd: repo, env, run, stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
		return { code, out: out.join("\n"), err: err.join("\n") };
	};
	return { base, env, state, workers, attempt, cmd, live };
}

// A tiny owner: answers attach with its journal, and `send` with whatever the test says.
function owner(socket, { journal = [], sendReply, closeAfterJournal = false }) {
	const seen = [];
	const server = createServer((c) => {
		let buf = "";
		c.on("data", (d) => {
			buf += d;
			for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
				const msg = JSON.parse(buf.slice(0, i));
				buf = buf.slice(i + 1);
				seen.push(msg);
				if (msg.op === "attach") {
					c.write(`${JSON.stringify({ reply: true, op: "attach", ok: true })}\n`);
					for (const f of journal.filter((f) => !(f.seq <= msg.from))) c.write(`${JSON.stringify(f)}\n`); // a gap frame has no seq
					if (closeAfterJournal) c.end();
				} else if (msg.op === "send") c.write(`${JSON.stringify({ reply: true, op: "send", ...sendReply })}\n`);
			}
		});
	});
	return new Promise((resolve) => server.listen(socket, () => { cleanup.push(() => new Promise((r) => server.close(r))); resolve(seen); }));
}

test("list: every attempt with status, outcome, owner liveness, cwd and end; json is the same rows; a missing workers dir is no workers", async () => {
	const w = await world();
	expect(await w.cmd("list")).toMatchObject({ code: 0, out: "No workers." });
	w.attempt("a1", { status: "finished", outcome: "finished", ended: "2026-12-18T10:05:00Z" });
	w.attempt("a2", { status: "running" });
	w.attempt("a3", null, null);
	writeFileSync(join(w.workers, "a3", "owner.json"), "not json");
	w.live.add(4000);
	const rows = JSON.parse((await w.cmd("list", "--json")).out);
	expect(rows).toEqual([
		{ attempt: "a1", status: "finished", outcome: "finished", alive: "alive", cwd: "/wt/a1", ended: "2026-12-18T10:05:00Z" },
		{ attempt: "a2", status: "running", outcome: null, alive: "alive", cwd: "/wt/a2", ended: null },
		expect.objectContaining({ attempt: "a3", status: expect.stringContaining("unreadable"), alive: null }),
	]);
	w.live.clear();
	expect(JSON.parse((await w.cmd("list", "--json")).out)[1].alive).toBe("dead");
	expect((await w.cmd("list")).out).toContain("a1  finished (finished)  owner dead  ended 2026-12-18T10:05:00Z  /wt/a1");
});

test("list and show make nothing: no workers dir appears, and an unknown attempt or a malformed name is refused", async () => {
	const w = await world();
	await w.cmd("list");
	expect(existsSync(w.workers)).toBe(false);
	expect(await w.cmd("show", "nope")).toMatchObject({ code: 1 });
	expect((await w.cmd("show", "nope")).err).toContain("no owner record");
	expect(await w.cmd("show", "../x")).toMatchObject({ code: 2 });
	expect(existsSync(w.workers)).toBe(false);
});

test("show: the record, why a blocked attempt's cleanup could not prove it clean, and json with liveness", async () => {
	const w = await world();
	w.attempt("b1", {
		status: "blocked", outcome: null,
		launches: [{ pid: 4001, start: START, resume: false, at: "2026-12-18T10:00:01Z", exit: { code: 1, signal: null, at: "x", inTurn: true, toolsRunning: 0 } }],
		cleanup: { at: "x", killed: [], survivors: [], suspects: [], services: [], errors: [], why: ["pid 4100 may still run", "no scan after the last launch"], proven: false },
	});
	const r = await w.cmd("show", "b1");
	expect(r.code).toBe(0);
	expect(r.out).toContain("b1  blocked");
	expect(r.out).toContain("launch 1: pid 4001 at 2026-12-18T10:00:01Z, exit 1");
	expect(r.out).toContain("cleanup: pid 4100 may still run");
	expect(r.out).toContain("cleanup: no scan after the last launch");
	expect(JSON.parse((await w.cmd("show", "b1", "--json")).out)).toMatchObject({ attempt: "b1", status: "blocked", alive: "dead", cwd: "/wt/b1" });
});

test("follow prints each journal frame after --from as a JSON line until the attempt's end; abort sends an abort frame", async () => {
	const w = await world();
	const socket = join(mkdtempSync("/tmp/rhw-"), "o.sock");
	cleanup.push(() => rmSync(join(socket, ".."), { recursive: true, force: true }));
	w.attempt("c1", { socket });
	const frames = [{ seq: 1, type: "event", n: 1 }, { seq: 2, type: "event", n: 2 }, { seq: 3, owner: "end" }];
	await owner(socket, { journal: frames, closeAfterJournal: true });
	const all = await w.cmd("follow", "c1");
	expect(all.code).toBe(0);
	expect(all.out.split("\n").map((l) => JSON.parse(l).seq)).toEqual([1, 2, 3]);
	expect((await w.cmd("follow", "c1", "--from", "2")).out.split("\n").map((l) => JSON.parse(l).seq)).toEqual([3]);
	expect(await w.cmd("follow", "c1", "--from", "x")).toMatchObject({ code: 2 });
});

test("follow: a gap is printed and named; a connection lost before the end says how to resume; an ended owner's journal file is the rest", async () => {
	const w = await world();
	const socket = join(mkdtempSync("/tmp/rhw-"), "o.sock");
	cleanup.push(() => rmSync(join(socket, ".."), { recursive: true, force: true }));
	const dir = w.attempt("g1", { socket });
	// The owner sends a gap (frames 3 and 4 weren't kept) and closes before the end, while the attempt runs.
	await owner(socket, { journal: [{ seq: 1 }, { seq: 2 }, { gap: { after: 2, next: 5, missed: 2 }, why: "cap" }, { seq: 5 }], closeAfterJournal: true });
	const cut = await w.cmd("follow", "g1");
	expect(cut.code).toBe(1);
	expect(cut.out.split("\n").map((l) => JSON.parse(l))).toEqual([{ seq: 1 }, { seq: 2 }, { gap: { after: 2, next: 5, missed: 2 }, why: "cap" }, { seq: 5 }]);
	expect(cut.err).toContain("2 frame(s) after 2 weren't kept");
	expect(cut.err).toContain("after seq 5; resume with: roundhouse worker follow g1 --from 5");
	// Its owner ended meanwhile: the same follow reads the rest from the journal file, naming what that file doesn't hold.
	w.attempt("g1", { socket, ended: "2026-12-18T10:00:00Z", status: "finished" });
	writeFileSync(join(dir, "journal.jsonl"), [{ seq: 1 }, { seq: 2 }, { seq: 5 }, { seq: 6 }, { seq: 9, owner: "end" }].map((f) => `${JSON.stringify(f)}\n`).join("") + '{"seq":10,"to');
	const rest = await w.cmd("follow", "g1");
	expect(rest.code).toBe(0);
	expect(rest.out.split("\n").map((l) => JSON.parse(l))).toEqual([{ seq: 1 }, { seq: 2 }, { gap: { after: 2, next: 5, missed: 2 }, why: "cap" }, { seq: 5 }, { seq: 6 }, { gap: { after: 6, next: 9, missed: 2 }, why: expect.any(String) }, { seq: 9, owner: "end" }]);
	// No owner to reach at all: the journal file alone, after --from.
	w.attempt("g2", { socket: join(w.base, "gone.sock"), ended: "2026-12-18T10:00:00Z", status: "finished" });
	writeFileSync(join(w.workers, "g2", "journal.jsonl"), [{ seq: 1 }, { seq: 2, owner: "end" }].map((f) => `${JSON.stringify(f)}\n`).join(""));
	expect(await w.cmd("follow", "g2", "--from", "1")).toMatchObject({ code: 0, out: JSON.stringify({ seq: 2, owner: "end" }) });
});

test("abort: the owner's acceptance prints and exits 0; its refusal is printed and exits 1; an unknown write exits 3; an owner that isn't there exits 1", async () => {
	const w = await world();
	const dir = mkdtempSync("/tmp/rhw-");
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const okSocket = join(dir, "ok.sock"), noSocket = join(dir, "no.sock");
	w.attempt("d1", { socket: okSocket });
	w.attempt("d2", { socket: noSocket });
	w.attempt("d3", { socket: join(dir, "gone.sock") });
	const seenOk = await owner(okSocket, { sendReply: { ok: true } });
	await owner(noSocket, { sendReply: { ok: false, error: "abort is only sent in a turn" } });
	expect(await w.cmd("abort", "d1")).toMatchObject({ code: 0 });
	expect(seenOk.find((m) => m.op === "send")).toMatchObject({ frame: { type: "abort" } });
	const refused = await w.cmd("abort", "d2");
	expect(refused.code).toBe(1);
	expect(refused.err).toContain("abort is only sent in a turn");
	expect((await w.cmd("abort", "d3")).code).toBe(1);
	const unknownSocket = join(dir, "unknown.sock");
	w.attempt("d4", { socket: unknownSocket });
	await owner(unknownSocket, { sendReply: { ok: false, delivery: "unknown", why: "the write to omp's input didn't finish" } });
	expect(await w.cmd("abort", "d4")).toMatchObject({ code: 3, err: expect.stringContaining("didn't finish") });
});
