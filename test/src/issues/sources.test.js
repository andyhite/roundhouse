// What roundhouse sync decides (src/issues/sources.ts), run in-process: main() on the fixture's fake kata (test/support/fake-loop-kata.js's
// kataCall, answered in this process on a temp kata.json) and a fake source command answered here; no process starts
// and nothing waits on real time. A kata write is any logged call but list and show.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main as replyMain } from "../../../src/issues/reply.ts";
import { main as syncMain, ticketHash } from "../../../src/issues/sources.ts";
import { kataCall } from "../../support/fake-loop-kata.js";
import { identify } from "../../support/identity.js";

const dirs = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const NOW = "2026-01-03T00:00:00Z"; // the fake kata's comment time, so a stored question reads as its comment's
const issue = (id, o = {}) => ({ short_id: id, title: `Issue ${id}`, body: `Body of ${id}`, status: "open", labels: [], owner: null, priority: 2, created_at: "2026-01-01T00:00:00Z", metadata: {}, comments: [], ...o });
const ticket = (key, o = {}) => ({ key, url: `https://tracker.example/${key}`, title: `Title of ${key}`, body: `Body of ${key}`, ...o });
// A mirror as sync files one for t, with source.gone when gone.
const mirror = (id, t, o = {}) => issue(id, { title: `${t.key}: ${t.title}`, labels: ["source"], ...o, metadata: { "source.key": t.key, "source.url": t.url, "source.hash": ticketHash(t), ...o.metadata } });

function world(issues = [], { source = { command: "list-tickets" } } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-sync-"));
	dirs.push(dir);
	const root = join(realpathSync(dir), "repo");
	mkdirSync(join(root, ".git"), { recursive: true });
	mkdirSync(join(root, ".roundhouse"));
	writeFileSync(join(root, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", ...(source !== undefined && { source }) }));
	writeFileSync(join(dir, "kata.json"), JSON.stringify({ issues: Object.fromEntries(issues.map((i) => [i.short_id, i])) }));
	writeFileSync(join(dir, "kata.log"), "");
	const env = { HOME: dir, XDG_STATE_HOME: join(dir, "xdg"), PATH: process.env.PATH, KATA_AUTHOR: "human" };
	const state = identify(root, env);
	let answer = { code: 0, out: "[]", err: "", timedOut: false };
	const w = {
		dir, root, state, commands: [],
		tickets: (list) => { answer = { code: 0, out: JSON.stringify(list), err: "", timedOut: false }; },
		answer: (r) => { answer = { code: 0, out: "", err: "", timedOut: false, ...r }; },
		run: async (cmd, opts = {}) => {
			if (cmd[0] === "git") return { code: 0, out: cmd[1] === "ls-files" ? "" : join(root, ".git"), err: "", timedOut: false };
			if (cmd[0] === "sh") { w.commands.push({ cmd, cwd: opts.cwd, timeout: opts.timeout }); return { signal: null, ...answer }; }
			if (cmd[0] === "kata") { const r = await kataCall(cmd.slice(1), { ...opts.env, FAKE_DIR: dir }); return { ...r, out: r.out.trim(), timedOut: false }; }
			throw new Error(`unexpected command ${cmd.join(" ")}`);
		},
		sync: async (...flags) => {
			const out = [], err = [];
			const code = await syncMain({ argv: ["sync", ...flags], cwd: root, env, run: w.run, stdout: (t) => out.push(t), stderr: (t) => err.push(t), now: () => NOW, flock: async () => ({ code: 0, release() {} }), clock: () => Date.parse(NOW) });
			return { code, out: out.join("\n"), err: err.join("\n"), json: flags.includes("--json") && code === 0 ? JSON.parse(out.join("")) : null };
		},
		state: () => readFileSync(join(dir, "kata.json"), "utf8"),
		issues: () => JSON.parse(w.state()).issues,
		writes: () => readFileSync(join(dir, "kata.log"), "utf8").split("\n").filter((l) => l && !/^(list|show) /.test(l)),
		edit: (fn) => { const s = JSON.parse(w.state()); fn(s.issues); writeFileSync(join(dir, "kata.json"), JSON.stringify(s)); },
	};
	return w;
}

describe("roundhouse sync", () => {
	test("two tickets make two mirrors (title, label, meta, needs-human, comment, no priority); a second pass writes nothing and reports both unchanged", async () => {
		const w = world();
		const a = ticket("A-1"), b = ticket("B-2", { url: "", body: "" });
		w.tickets([a, b]);
		const first = await w.sync("--json");
		expect(first.code).toBe(0);
		expect(w.commands).toEqual([{ cmd: ["sh", "-c", "list-tickets"], cwd: w.root, timeout: 60_000 }]);
		const made = Object.values(w.issues());
		expect(made.map((i) => i.short_id)).toEqual(first.json.created);
		expect(first.json).toEqual({ created: ["s1", "s2"], updated: [], closed: [], reopened: [], held: [], unchanged: [] });
		for (const [i, t] of [[made[0], a], [made[1], b]]) {
			expect(i.title).toBe(`${t.key}: ${t.title}`);
			expect(i.labels).toEqual(["source"]);
			expect(i.labelBy).toEqual({ source: "roundhouse" });
			expect(i.priority).toBeNull();
			expect(i.metadata).toEqual({ "source.key": t.key, "source.url": t.url, "source.hash": ticketHash(t), "work.attention": "needs-human" });
			expect(i.body.split("\n")[0]).toBe(`This issue mirrors ${t.url || t.key}; every roundhouse sync rewrites it, so edit the ticket in the tracker, not here.`);
			expect(i.body).toEndWith(`\n\n${t.body}`);
			expect(i.comments).toEqual([{ author: "roundhouse", body: `roundhouse sync: ${t.key} is yours. Plan it into issues: roundhouse plan ${i.short_id}`, created_at: NOW }]);
		}
		const writes = w.writes().length;
		const second = await w.sync("--json");
		expect(second.json).toEqual({ created: [], updated: [], closed: [], reopened: [], held: [], unchanged: ["s1", "s2"] });
		expect(w.writes().length).toBe(writes);
		const text = await w.sync();
		expect(text.out).toBe("0 created, 0 updated, 0 closed, 0 reopened, 0 held, 2 unchanged");
		// roundhouse waiting marks each as a mirror with its key: the block plans it rather than unblocking it
		const out = [];
		expect(await replyMain({ argv: ["waiting"], cwd: w.root, env: { HOME: w.dir }, run: w.run, stdout: (t) => out.push(t), stderr: () => {} })).toBe(0);
		expect(JSON.parse(out.join("")).map((e) => [e.id, e.source])).toEqual([["s1", "A-1"], ["s2", "B-2"]]);
	});

	test("a changed ticket rewrites its mirror only; with a child the changed-after-planning comment appears once and the child stays byte-identical", async () => {
		const a = ticket("A-1"), b = ticket("B-2");
		const w = world([mirror("m1", a), mirror("m2", b), issue("c1", { parent: "m1", title: "Child", body: "Child body\n" })]);
		const child = () => JSON.stringify(w.issues().c1);
		const before = child(), m2 = JSON.stringify(w.issues().m2);
		const a2 = { ...a, body: "New body" };
		w.tickets([a2, b]);
		const r = await w.sync("--json");
		expect(r.json).toEqual({ created: [], updated: ["m1"], closed: [], reopened: [], held: [], unchanged: ["m2"] });
		const m1 = w.issues().m1;
		expect(m1.title).toBe("A-1: Title of A-1");
		expect(m1.body).toEndWith("\n\nNew body");
		expect(m1.metadata["source.hash"]).toBe(ticketHash(a2));
		expect(JSON.stringify(w.issues().m2)).toBe(m2);
		expect(child()).toBe(before);
		await w.sync();
		await w.sync();
		expect(w.issues().m1.comments.map((c) => c.body)).toEqual(["roundhouse sync: A-1 changed in the tracker after it was planned."]);
		expect(child()).toBe(before);
		expect(w.writes().filter((l) => /\bc1\b/.test(l))).toEqual([]);
	});

	test("a changed ticket whose mirror has no child is rewritten with no comment", async () => {
		const a = ticket("A-1");
		const w = world([mirror("m1", a)]);
		w.tickets([{ ...a, title: "Renamed" }]);
		expect((await w.sync("--json")).json.updated).toEqual(["m1"]);
		expect(w.issues().m1.title).toBe("A-1: Renamed");
		expect(w.issues().m1.comments).toEqual([]);
	});

	for (const [name, answer, why] of [
		["exits 1", { code: 1, err: "tracker: not logged in" }, "the source command exited 1: tracker: not logged in"],
		["times out", { code: 124, timedOut: true }, "the source command timed out after 60 s"],
		["prints not json", { out: "not json" }, "the source command's output isn't JSON"],
		["prints an object", { out: JSON.stringify({ key: "A-1" }) }, "the source command's output isn't a JSON array of tickets"],
		["prints an entry without key", { out: JSON.stringify([{ url: "", title: "t", body: "" }]) }, "the source command's ticket 0 has no key"],
		["prints two entries with one key", { out: JSON.stringify([ticket("A-1"), ticket("A-1")]) }, 'the source command\'s ticket 1 repeats key "A-1"'],
	]) {
		test(`a command that ${name}: exit 1, why printed, zero kata writes, existing mirrors untouched`, async () => {
			const a = ticket("A-1"), gone = ticket("Z-9");
			const w = world([mirror("m1", a), mirror("m2", gone, { status: "open" })]);
			const before = w.state();
			w.answer(answer);
			const r = await w.sync();
			expect(r.code).toBe(1);
			expect(r.err).toContain(why);
			expect(r.err).toContain("Nothing in kata changed.");
			expect(w.writes()).toEqual([]);
			expect(w.state()).toBe(before);
		});
	}

	test("a valid [] is an empty list: an open childless mirror is withdrawn", async () => {
		const w = world([mirror("m1", ticket("A-1"))]);
		w.tickets([]);
		expect((await w.sync("--json")).json.closed).toEqual(["m1"]);
	});

	describe("a ticket leaving the list", () => {
		const a = ticket("A-1"), b = ticket("B-2"), c = ticket("C-3"), keep = ticket("K-0");
		const setup = () => world([
			mirror("m1", a), // childless
			mirror("m2", b), issue("d1", { parent: "m2", status: "closed" }), issue("d2", { parent: "m2", status: "closed" }), // all children closed
			mirror("m3", c), issue("u1", { parent: "m3", metadata: { "intake.done": "done", "work.status": "ready" } }), issue("g1", { parent: "m3", owner: "generator", metadata: { "work.status": "building" } }), // open children
			mirror("m4", keep),
		]);

		test("childless: closed wontfix; all children closed: closed done; open children: source.gone, the unowned child asked, the generating one untouched; a second pass writes nothing", async () => {
			const w = setup();
			const g1 = JSON.stringify(w.issues().g1);
			w.tickets([keep]);
			const r = await w.sync("--json");
			expect(r.json).toEqual({ created: [], updated: [], closed: ["m1", "m2"], reopened: [], held: ["m3"], unchanged: ["m4"] });
			const s = w.issues();
			expect([s.m1.status, s.m1.closed_reason]).toEqual(["closed", "wontfix"]);
			expect([s.m2.status, s.m2.closed_reason]).toEqual(["closed", "done"]);
			expect(w.writes().find((l) => l.startsWith("close m1"))).toContain("A-1 left the source's filter");
			expect(w.writes().find((l) => l.startsWith("close m2"))).toContain("B-2 left the source's filter");
			expect(s.m3.status).toBe("open");
			expect(s.m3.metadata["source.gone"]).toBe("true");
			expect(s.m3.comments).toHaveLength(1);
			expect(s.u1.labels).toEqual([]);
			expect(s.u1.metadata).toMatchObject({ "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.attention_msg": "C-3 left your tracker filter. Keep building this?" });
			expect(JSON.parse(s.u1.metadata["work.question"])).toEqual({
				decision: "C-3 left your tracker filter. Keep building this?",
				options: [{ answer: "Keep building", consequence: "the issue stays in the queue and is built as planned" }, { answer: "Drop it", consequence: "close the issue as wontfix" }],
				recommended: "Drop it", why: "The ticket is no longer yours in the tracker, so its work likely isn't wanted.", context: null, by: "roundhouse", at: NOW,
			});
			expect(s.u1.comments).toHaveLength(1);
			expect(JSON.stringify(s.g1)).toBe(g1);
			// roundhouse waiting (what the block and roundhouse reply read) gives the question its structured form
			const out = [];
			expect(await replyMain({ argv: ["waiting"], cwd: w.root, env: { HOME: w.dir }, run: w.run, stdout: (t) => out.push(t), stderr: () => {} })).toBe(0);
			const u1 = JSON.parse(out.join("")).find((e) => e.id === "u1");
			expect(u1.ask).toMatchObject({ decision: "C-3 left your tracker filter. Keep building this?", recommended: "Drop it" });
			const writes = w.writes().length;
			const again = await w.sync("--json");
			expect(again.json).toEqual({ created: [], updated: [], closed: [], reopened: [], held: [], unchanged: ["m3", "m4"] });
			expect(w.writes().length).toBe(writes);
			expect(w.issues().u1.comments).toHaveLength(1);
			expect(w.issues().m3.comments).toHaveLength(1);
		});

		test("the ticket returning reopens the closed mirror and clears source.gone", async () => {
			const w = setup();
			w.tickets([keep]);
			await w.sync();
			w.tickets([keep, a, c]);
			const r = await w.sync("--json");
			expect(r.json).toEqual({ created: [], updated: [], closed: [], reopened: ["m3", "m1"], held: [], unchanged: ["m4"] });
			const s = w.issues();
			expect(s.m1.status).toBe("open");
			expect(s.m3.status).toBe("open");
			expect("source.gone" in s.m3.metadata).toBe(false);
			const writes = w.writes().length;
			await w.sync();
			expect(w.writes().length).toBe(writes);
		});
	});

	test("a mirror whose only child closes is closed done on the next pass while its ticket is still listed", async () => {
		const a = ticket("A-1");
		const w = world([mirror("m1", a), issue("c1", { parent: "m1" })]);
		w.tickets([a]);
		expect((await w.sync("--json")).json.unchanged).toEqual(["m1"]);
		w.edit((s) => { s.c1.status = "closed"; });
		const r = await w.sync("--json");
		expect(r.json).toEqual({ created: [], updated: [], closed: ["m1"], reopened: [], held: [], unchanged: [] });
		expect([w.issues().m1.status, w.issues().m1.closed_reason]).toEqual(["closed", "done"]);
		const writes = w.writes().length;
		await w.sync();
		expect(w.writes().length).toBe(writes);
	});

	test("an open issue without the source label titled with a listed key is never edited or closed", async () => {
		const a = ticket("A-1");
		const w = world([issue("x1", { title: "A-1: Title of A-1", metadata: { "source.key": "A-1" } }), issue("x2", { title: "B-2: something" })]);
		const before = [JSON.stringify(w.issues().x1), JSON.stringify(w.issues().x2)];
		w.tickets([a]);
		expect((await w.sync("--json")).json.created).toEqual(["s3"]);
		w.tickets([]);
		await w.sync();
		expect([JSON.stringify(w.issues().x1), JSON.stringify(w.issues().x2)]).toEqual(before);
		expect(w.writes().filter((l) => /\bx[12]\b/.test(l))).toEqual([]);
	});

	test("with no source configured it says so and exits 2, running nothing", async () => {
		const w = world([], { source: null });
		const r = await w.sync();
		expect(r.code).toBe(2);
		expect(r.err).toContain("no source is configured");
		expect(w.commands).toEqual([]);
		expect(w.writes()).toEqual([]);
		expect((await w.sync("--all")).code).toBe(2);
	});

	test("--checkout (the Dashboard's Sync now): another project's id is refused before the source runs or kata is asked; its own syncs", async () => {
		const w = world(), own = JSON.parse(readFileSync(join(w.root, ".roundhouse/state.json"), "utf8")).id, other = "99999999-9999-4999-8999-999999999999";
		w.tickets([ticket("A-1")]);
		const refused = await w.sync("--checkout", other);
		expect([refused.code, refused.err]).toEqual([1, expect.stringContaining(`is project ${own}, not ${other}`)]);
		expect([w.commands, w.writes()]).toEqual([[], []]);
		expect((await w.sync("--checkout", "not-a-uuid")).code).toBe(2);
		const ok = await w.sync("--json", "--checkout", own);
		expect([ok.code, ok.json.created]).toEqual([0, ["s1"]]);
	});
});
