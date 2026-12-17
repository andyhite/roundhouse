// roundhouse tower as a command: its flags, --watch (refresh, folding, stdin's lines, seen), the snapshot in tower.json (merge, --forget, outage, corrupt files, concurrent reads) and what src/tower/collect.ts reads per repo.
import { expect } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { issuesKey } from "../../../src/tower/issues.ts";
import { main as towerMain } from "../../../src/tower/tower.ts";
import { alive, NOW, repo, root, test, tower, towerIn, towerRaw, world } from "../../support/tower-world.js";

test("a session's evidence is offered only for a real directory in its worktree's own .evidence: not a file, an executable, a link out of it or a linked .evidence", async () => {
	const r = root();
	const a = await repo(r, "alpha"), out = join(r, "elsewhere");
	const ev = (id) => { const p = join(a.dir, ".worktrees", id, ".evidence"); mkdirSync(p, { recursive: true }); return p; };
	mkdirSync(join(out, "linked"), { recursive: true });
	mkdirSync(join(ev("dir"), "dir"));
	writeFileSync(join(ev("file"), "file"), "x");
	writeFileSync(join(ev("exe"), "exe"), "#!/bin/sh\n", { mode: 0o755 });
	symlinkSync(out, join(ev("out"), "out"));
	mkdirSync(join(ev("in"), "real"));
	symlinkSync(join(ev("in"), "real"), join(ev("in"), "in")); // inside .evidence: its real path is too
	mkdirSync(join(a.dir, ".worktrees/linked"));
	symlinkSync(out, join(a.dir, ".worktrees/linked/.evidence")); // the session made its .evidence a link: elsewhere/linked is a folder under it
	const ids = ["dir", "file", "exe", "out", "in", "linked", "none"];
	log(a, ids.map((id, i) => logged(`r${i}`, id, i + 1)));
	const v = await tower(a.dir);
	expect(Object.fromEntries(ids.map((id, i) => [id, v.targets[`done r${i}`].hasEvidence]))).toEqual({ dir: true, file: false, exe: false, out: false, in: true, linked: false, none: false });
});
// The selected row's issue history (detail.history), as "label: text" lines per kv part and "cell | cell" lines per
// table part (Attempts).
const spansText = (c) => (typeof c === "string" ? c : c.map((s) => s.t).join(""));
const history = (t) => Object.fromEntries(t.detail.history.map((h) => [h.title, h.rows ? h.rows.map((row) => row.map(spansText).join(" | ")) : h.facts.map(([k, v]) => `${k}: ${spansText(v)}`)]));
const towerArgs = (args) => args.flatMap((a, i) => (a.startsWith("--") || args[i - 1]?.startsWith("--") ? [a] : ["--project", a]));
const withData = (data, ...args) => towerIn({ TERN_PLUGIN_DATA: data }, ...args);
const keptDirs = (data) => Object.keys(JSON.parse(readFileSync(join(data, "tower.json"), "utf8")).repos).sort();
// the unknown Needs you rows' text: "<project> · <why it can't be read>"
const cant = (v) => v.shellNeeds.rows.filter((r) => r.item.kind === "unknown").map((r) => r.item.detail);
const logged = (runId, id, ago, over = {}) => ({ runId, id, role: "generator", title: `Title ${id}`, start: new Date(NOW - (ago + 10) * 60_000).toISOString(), end: new Date(NOW - ago * 60_000).toISOString(), exit: 0, status: "open", labels: [], landed: false, handoff: { reported: null, commit: "c".repeat(40), acceptance: { closed: 0, total: 0 } }, notes: [], omp: null, ...over });
const log = (x, records) => x.put("log.jsonl", records.map((rec) => JSON.stringify(rec)).join("\n") + "\n");

test("sections list the projects in --project's order, whatever their names, and a lost one in its place; unlisted kept repos follow by name", async () => {
	const r = root();
	const a = await repo(r, "a"), b = await repo(r, "b"), c = await repo(r, "c"), z = await repo(r, "z"), k = await repo(r, "k");
	for (const p of [a, b, c]) p.put("checks.json", {}); // ran once: a clean read the snapshot keeps
	z.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	k.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const gone = join(r, "gone"), data = { TERN_PLUGIN_DATA: join(r, "plugin-data") };
	expect((await towerIn(data, c.dir, gone, a.dir, b.dir, "--keep", z.dir, "--keep", k.dir)).sections.map((s) => s.name)).toEqual(["c", "gone", "a", "b", "k", "z"]);
	expect((await tower(b.dir, a.dir, c.dir)).sections.map((s) => s.name)).toEqual(["b", "a", "c"]);
	// the outage answer, drawn from the snapshot, keeps the order too
	const o = await towerRaw(["--outage", "refresh failed", c.dir, gone, a.dir, b.dir], data);
	expect(JSON.parse(o.out).sections.map((s) => s.name)).toEqual(["c", "gone", "a", "b", "k", "z"]); // the snapshot's unlisted ones, by name, after
});

// --watch, in this process: stdin a stream, fs.watch a fake whose callbacks the test fires (a burst of them is one answer).
test("--watch answers at once, again on a change in a read repo's state and on each stdin line with its at, watching what it read; stdin's end ends it", async () => {
	const r = root();
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	a.put("feed.jsonl", "");
	const stdin = new PassThrough(), lines = [], watched = new Map();
	let wake = () => {};
	// resolves once n answers are out and what follows the nth (its watches) has run
	const answers = (n) => new Promise((res) => { wake = () => lines.length >= n && setImmediate(res); wake(); });
	const watch = (p, { recursive }, cb) => { watched.set(p, { recursive, cb }); return { close: () => watched.delete(p), on: () => {} }; };
	const done = world().main(towerMain, ["tower", "--watch", "--project", a.dir], {
		env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW) }, alive, stdin, watch, stdout: (t) => { lines.push(JSON.parse(t)); wake(); },
	});
	await answers(1);
	expect(lines[0].at).toBe(0);
	expect(lines[0].sections.map((s) => s.name)).toEqual(["alpha"]);
	expect([...watched].map(([p, w]) => [p, w.recursive])).toEqual([[a.state, true]]);
	a.put("feed.jsonl", `${JSON.stringify({ time: new Date(NOW).toISOString(), level: "info", text: "a fresh line" })}\n`);
	const changed = watched.get(a.state).cb;
	changed();
	changed();
	await answers(2);
	// beta has no identity yet: nothing of it is watched (the host's next input finds its state once init made it)
	stdin.write(`${JSON.stringify({ at: 7, args: ["--project", b.dir] })}\n`);
	await answers(3);
	expect(lines[2].at).toBe(7);
	expect(lines[2].sections.map((s) => s.name)).toEqual(["beta"]);
	expect([...watched]).toEqual([]);
	stdin.end();
	expect((await done).code).toBe(0);
	expect(lines.length).toBe(3); // the burst of two changes was one answer
	expect(watched.size).toBe(0);
});

test("--watch carries each answer's seen to its next: a notice new since toasts once, whatever its lines' args say", async () => {
	const r = root();
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const stdin = new PassThrough(), lines = [];
	let wake = () => {};
	const answers = (n) => new Promise((res) => { wake = () => lines.length >= n && setImmediate(res); wake(); });
	const watch = () => ({ close: () => {}, on: () => {} });
	const done = world().main(towerMain, ["tower", "--watch", "--project", a.dir], {
		env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW) }, alive, stdin, watch, stdout: (t) => { lines.push(JSON.parse(t)); wake(); },
	});
	await answers(1);
	expect(lines[0].toast).toBeNull(); // the first only learns
	a.put("loop.lock/board.json", { waitingOnYou: [{ id: "a9", title: "Name it", why: "which name?" }] });
	stdin.write(`${JSON.stringify({ at: 1, args: ["--project", a.dir] })}\n`);
	await answers(2);
	expect(lines[1].toast).toEqual({ level: "info", text: "alpha: Name it needs you", sub: "a9 · which name?" });
	stdin.write(`${JSON.stringify({ at: 2, args: ["--project", a.dir] })}\n`);
	await answers(3);
	expect(lines[2].toast).toBeNull(); // still true: no repeat
	stdin.end();
	expect((await done).code).toBe(0);
});

// one repo's misshapen status, feed line or run record costs that repo (or that row), never the whole block
const goodStatus = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });

// 85a5: the host's Remove runs `tower --forget` while the poll before it may still be reading the project; that poll's
// save mustn't bring the entry back (an outage would draw a removed project). Listed again, its next read is kept.
test("a read that started before tower --forget and saves after it doesn't bring the forgotten project back; a later read does", async () => {
	const r = root();
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	for (const x of [a, b]) x.put("runs/ok.json", { runId: "ok", id: "x1", role: "generator", state: "recovery", start: NOW }); // a clean read, kept
	const data = join(r, "plugin-data"), beta = realpathSync(b.dir), w = world();
	let clock = 1_000; // the tower's wall clock (an entry's `at`, a forget's mark): each run starts a tick later
	const run = async (...args) => { const p = await w.main(towerMain, ["tower", ...towerArgs(args)], { env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW), TERN_PLUGIN_DATA: data }, alive, now: () => clock }); expect(p.code).toBe(0); };
	const snapshot = () => Object.keys(JSON.parse(readFileSync(join(data, "tower.json"), "utf8")).repos).map((d) => d.split("/").pop()).sort();
	await run(a.dir, b.dir);
	expect(snapshot()).toEqual(["alpha", "beta"]);
	// the poll before the Remove, held at beta's first git command until the forget has landed
	let reached, release, hold = true;
	const atBeta = new Promise((ok) => { reached = ok; }), gate = new Promise((ok) => { release = ok; });
	w.override(async (_, opts) => { if (hold && opts.cwd === beta) { hold = false; reached(); await gate; } });
	clock += 1;
	const poll = run(a.dir, b.dir);
	await atBeta;
	clock += 1;
	await run("--forget", b.dir);
	expect(snapshot()).toEqual(["alpha"]);
	clock += 1;
	release();
	await poll;
	expect(snapshot()).toEqual(["alpha"]);
	await run(a.dir, b.dir); // listed again: its read started after the forget
	expect(snapshot()).toEqual(["alpha", "beta"]);
});

test("tower with no arguments draws an empty block and keeps an empty snapshot", async () => {
	const data = join(root(), "data");
	const v = await withData(data);
	expect(keptDirs(data)).toEqual([]);
});

test("a corrupt or old-format tower.json is dropped, never thrown on: an outage has nothing kept to draw, and the next clean read keeps a good snapshot", async () => {
	const r = root(), a = await repo(r, "alpha"), data = join(r, "data"), file = join(data, "tower.json"), dir = realpathSync(a.dir);
	a.put("runs/ok.json", { runId: "ok", id: "a1", role: "generator", title: "First", state: "recovery", start: NOW });
	mkdirSync(data);
	const old = { dir, status: goodStatus() }; // kept before name, common and cwds were
	for (const bad of ["{", "", "null", '"x"', "[1]", '{"repos":null}', '{"repos":[1]}', JSON.stringify({ repos: { [dir]: old, "/x": null } })]) {
		writeFileSync(file, bad);
		const out = await withData(data, "--outage", "refresh failed", a.dir);
		expect([bad, out.head.updated, out.sections.map((s) => s.name), cant(out), out.shell.projects[0].sessions]).toEqual([bad, expect.stringContaining("unavailable"), ["alpha"], ["alpha · refresh failed"], []]);
		const v = await withData(data, a.dir);
		expect([bad, v.head.stale, v.sections.map((s) => s.name), cant(v)]).toEqual([bad, false, ["alpha"], []]);
		expect(keptDirs(data)).toEqual([dir]);
	}
});

test("concurrent reads sharing a data dir each draw in full and leave one whole snapshot an outage can draw", async () => {
	const r = root(), data = join(r, "data");
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	for (const x of [a, b]) x.put("runs/ok.json", { runId: "ok", id: "a1", role: "generator", title: "First", state: "recovery", start: NOW });
	const views = await Promise.all(Array.from({ length: 8 }, () => withData(data, a.dir, b.dir)));
	for (const v of views) expect([v.sections.map((s) => s.name), cant(v)]).toEqual([["alpha", "beta"], []]);
	expect(keptDirs(data)).toEqual([realpathSync(a.dir), realpathSync(b.dir)].sort());
	const out = await withData(data, "--outage", "down", a.dir, b.dir);
	expect([out.sections.map((s) => s.name), cant(out)]).toEqual([["alpha", "beta"], ["alpha · down", "beta · down"]]);
});

// A live map the host passes that isn't an { [pane]: … } object (a torn kv value) is no agent data; an object still is.
test("--agents or --asked JSON that isn't an object is ignored: the block draws as a run without it does", async () => {
	const r = root(), a = await repo(r, "alpha");
	// a session on tab 0, which an array or a string would index
	a.put("runs/r1.json", { runId: "r1", id: "g1", role: "generator", title: "Issue one", state: "running", start: NOW, tab: "0" });
	const waiting = JSON.stringify({ 0: "waiting_input" });
	const plain = await tower(a.dir), asking = await tower("--agents", waiting, a.dir);
	expect([plain.targets["run r1"].input, asking.targets["run r1"].input]).toEqual([null, { kind: "unknown", run: "r1", ask: null }]); // an object still counts
	for (const bad of ['"x"', "[1]", '["waiting_input"]', '"waiting_input"', "42", "null", "{"]) {
		expect([bad, await tower("--agents", bad, a.dir)]).toEqual([bad, plain]);
		expect([bad, await tower("--agents", waiting, "--asked", bad, a.dir)]).toEqual([bad, asking]);
	}
});

// --names: a listed project's display name replaces its folder's wherever the answer names the project, on a live read
// and on an outage's kept snapshot; a blank one, or one for another dir, changes nothing.
test("--names shows a project under its display name: its section, row, status-line segment, a needs-you row's project and the outage's snapshot", async () => {
	const r = root(), data = { TERN_PLUGIN_DATA: join(r, "plugin-data") };
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: { r1: "stuck" } });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: NOW - 5 * 60_000 });
	const names = JSON.stringify({ [a.dir]: "Roundhouse app", [b.dir]: "   ", "/nowhere": "Nobody" });
	const v = await towerIn(data, a.dir, b.dir, "--names", names);
	expect(v.sections.map((s) => s.name)).toEqual(["Roundhouse app", "beta"]);
	expect(v.status.flatMap((s) => s.segments.map((x) => x.text))).toContain("Roundhouse app 1/2 busy");
	// nothing but the label changes: the section is the same checkout
	expect(v.sections[0].dir).toBe(a.dir);
	// an outage draws the kept snapshot (the folder's name inside it) under the name it is handed now, and under the folder's without
	const o = JSON.parse((await towerRaw(["--outage", "down", "--project", a.dir, "--names", JSON.stringify({ [a.dir]: "Renamed" })], data)).out);
	expect(o.sections.map((s) => s.name)).toEqual(["Renamed"]);
	const folder = JSON.parse((await towerRaw(["--outage", "down", "--project", a.dir], data)).out);
	expect(folder.sections.map((s) => s.name)).toEqual(["alpha"]);
});

test("on Windows a section built from git's C:/a/b is the C:\\a\\b project resolve stores, so the host's == finds it", async () => {
	const out = [];
	const run = async (cmd) => (cmd[0] === "git" && cmd.includes("--git-common-dir") ? { code: 0, out: "C:/a/b/.git", err: "" } : { code: 1, out: "", err: `no ${cmd[0]} here` });
	const code = await towerMain({ argv: ["tower", "--project", "C:\\a\\b"], env: { ROUNDHOUSE_NOW: String(NOW) }, run, alive, platform: "win32", stdout: (t) => out.push(t), stderr: (t) => out.push(t) });
	expect(code).toBe(0);
	expect(JSON.parse(out.join("")).sections.map((s) => [s.dir, s.name])).toEqual([["C:\\a\\b", "b"]]);
});


const line = (text) => `${JSON.stringify({ time: new Date(NOW - 60_000).toISOString(), level: "info", issue: null, text })}\n`;
const activity = (v) => JSON.stringify(v.shell.activity);

test("a listed repo's feed is read from its state dir under the XDG state home, and that dir is what --watch watches", async () => {
	const r = root(), a = await repo(r, "alpha");
	a.put("feed.jsonl", line("from the state dir"));
	expect(a.state.startsWith(join(world().env.XDG_STATE_HOME, "roundhouse/projects"))).toBe(true);
	expect(activity(await tower(a.dir))).toContain("from the state dir");
	const stdin = new PassThrough(), watched = [];
	const done = world().main(towerMain, ["tower", "--watch", "--project", a.dir], { env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW) }, alive, stdin, watch: (p) => { watched.push(p); return { close: () => {}, on: () => {} }; }, stdout: () => { setImmediate(() => stdin.end()); } });
	expect((await done).code).toBe(0);
	expect(watched).toEqual([a.state]);
});

test("a listed repo with no identity is read without making anything: its folder and the state home are as they were", async () => {
	const r = root(), a = await repo(r, "alpha"), home = world().env.XDG_STATE_HOME;
	const listing = () => [a.dir, home].map((d) => { try { return readdirSync(d, { recursive: true }).sort(); } catch { return []; } });
	const before = listing();
	const v = await tower(a.dir);
	expect(v.sections.map((s) => s.name)).toEqual(["alpha"]);
	expect(listing()).toEqual(before);
});

test("an outage read of a kept repo reads its feed from the state dir the snapshot stored; an entry kept without one draws no feed", async () => {
	const r = root(), a = await repo(r, "alpha"), data = join(r, "data"), file = join(data, "tower.json"), dir = realpathSync(a.dir);
	a.put("runs/ok.json", { runId: "ok", id: "a1", role: "generator", title: "First", state: "recovery", start: NOW });
	a.put("feed.jsonl", line("kept feed line"));
	await withData(data, a.dir);
	const kept = JSON.parse(readFileSync(file, "utf8"));
	expect(kept.repos[dir].state).toBe(a.state);
	expect(activity(await withData(data, "--outage", "down", a.dir))).toContain("kept feed line");
	delete kept.repos[dir].state;
	writeFileSync(file, JSON.stringify(kept));
	expect(activity(await withData(data, "--outage", "down", a.dir))).not.toContain("kept feed line");
});
