// src/projects/registry.ts, its daemon methods (src/projects/registry-methods.ts) and `roundhouse projects`
// (src/projects/projects.ts) in this process, on real git repos in a temp state home (git's own view of worktrees,
// moves and copies is the point): linked worktrees, two clones with one name, moved, missing and copied checkouts,
// repeated and interrupted imports, a torn registry, stale previews and revisions, removal that keeps history and
// refuses live work, and an import that starts nothing.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "../../../src/runtime/command.ts";
import { projectsDir } from "../../../src/runtime/project-state.ts";
import { addProject, applyImport, listProjects, moveProject, previewImport, readRegistry, relocateProject, removeProject, setProject } from "../../../src/projects/registry.ts";
import { registryMethods } from "../../../src/projects/registry-methods.ts";
import { commandLine, main as projects } from "../../../src/projects/projects.ts";
import { startDaemon } from "../../../src/daemon/server.ts";
import { DaemonError, connect } from "../../../src/daemon/client.ts";
import { identify } from "../../support/identity.js";

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

// A temp state home (under /tmp: a daemon's socket path must stay short) and repos in it.
function world() {
	const root = realpathSync(mkdtempSync(join(process.platform === "win32" ? process.env.TEMP : "/tmp", "rhr-")));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const env = { HOME: root, XDG_STATE_HOME: join(root, "state"), LOCALAPPDATA: join(root, "state"), PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
	const ran = [];
	const run = (cmd, opts) => { ran.push(cmd); return runCommand(cmd, opts); };
	const git = async (cwd, ...args) => { const r = await runCommand(["git", ...args], { cwd, env }); if (r.code) throw new Error(r.err); return r.out; };
	const repo = async (rel, { identity = true } = {}) => {
		const dir = join(root, rel);
		mkdirSync(dir, { recursive: true });
		await git(dir, "init", "-q", "-b", "main");
		if (identity) identify(dir, env);
		writeFileSync(join(dir, "README"), rel);
		await git(dir, "add", "README");
		await git(dir, "commit", "-qm", "init");
		return dir;
	};
	const idOf = (dir) => JSON.parse(readFileSync(join(dir, ".roundhouse/state.json"), "utf8")).id;
	const registryFile = join(env.XDG_STATE_HOME, "roundhouse", "registry.json");
	return { root, env, run, ran, git, repo, idOf, registryFile, deps: { env, run } };
}
const imported = async (deps, entries, source = "kv.json") => { const p = await previewImport(deps, entries, source); return applyImport(deps, entries, source, p.digest); };
const outcomes = (p) => p.entries.map((e) => e.outcome);
const rejection = (p) => p.then(() => null, (e) => e.kind ?? e.message);

// The words a printed command line reaches roundhouse with, never its text split on spaces. POSIX: run for real by sh,
// with a roundhouse that prints its arguments. Windows: the rules bun.exe (MSVCRT's) splits its command line by, which is
// what bin\roundhouse.cmd's %* hands it from cmd or PowerShell (test/integration/windows.test.js runs both for real).
async function argvOf(line, platform = process.platform) {
	if (platform !== "win32") {
		const r = await runCommand(["sh", "-c", `roundhouse() { printf '%s\\0' roundhouse "$@"; }; ${line}`]);
		expect(r.code).toBe(0);
		return r.out.split("\0").slice(0, -1);
	}
	const args = [];
	let cur = null, quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (c === "\\") {
			let n = 0;
			while (line[i] === "\\") { n++; i++; }
			if (line[i] === '"') { cur = (cur ?? "") + "\\".repeat(n >> 1) + (n % 2 ? '"' : ""); if (!(n % 2)) quoted = !quoted; }
			else { cur = (cur ?? "") + "\\".repeat(n); i--; }
		} else if (c === '"') { cur ??= ""; quoted = !quoted; }
		else if (!quoted && (c === " " || c === "\t")) { if (cur !== null) args.push(cur); cur = null; }
		else cur = (cur ?? "") + c;
	}
	if (cur !== null) args.push(cur);
	return args;
}

describe("importing the Tern list", () => {
	test("a linked worktree and its main checkout are one project, listed once", async () => {
		const w = world();
		const main = await w.repo("app");
		const wt = join(w.root, "app-wt");
		await w.git(main, "worktree", "add", "-q", wt);
		const p = await imported(w.deps, [{ path: main, name: "App" }, { path: wt, name: "Other" }]);
		expect(outcomes(p)).toEqual(["add", "alias"]);
		expect(p.entries[1].id).toBe(w.idOf(main));
		expect(p.entries[1].why).toContain("the same project as entry 1; its name and slots aren't used");
		const l = await listProjects(w.deps);
		expect(l.projects.map((x) => [x.id, x.shown, x.path, x.status])).toEqual([[w.idOf(main), "App", main, "ok"]]);
	});

	test("a worktree alone brings its main checkout, not the worktree", async () => {
		const w = world();
		const main = await w.repo("app");
		const wt = join(w.root, "wt");
		await w.git(main, "worktree", "add", "-q", wt);
		const p = await previewImport(w.deps, [{ path: wt }], "kv");
		expect(p.entries[0]).toMatchObject({ outcome: "add", id: w.idOf(main), root: main });
		expect(p.entries[0].why).toBe(`${wt} is in the checkout ${main}`);
	});

	test("two clones with the same folder name stay two projects, each named as sharing it", async () => {
		const w = world();
		const a = await w.repo("one/app"), b = await w.repo("two/app");
		const p = await imported(w.deps, [{ path: a }, { path: b }]);
		expect(outcomes(p)).toEqual(["add", "add"]);
		expect(p.entries[0].sameName).toEqual([w.idOf(b)]);
		expect(p.entries[1].sameName).toEqual([w.idOf(a)]);
		expect((await listProjects(w.deps)).projects.map((x) => [x.shown, x.path])).toEqual([["app", a], ["app", b]]);
	});

	test("a moved checkout is found where it is now and its record follows; its old path is missing, naming its history", async () => {
		const w = world();
		const old = await w.repo("before"), id = w.idOf(old), now = join(w.root, "after");
		renameSync(old, now);
		const gone = await previewImport(w.deps, [{ path: old }], "kv");
		expect(gone.entries[0]).toMatchObject({ outcome: "missing", candidates: [id] });
		expect(gone.changes).toBe(0);
		const p = await imported(w.deps, [{ path: now }]);
		expect(p.entries[0]).toMatchObject({ outcome: "add", id, moved: old });
		expect(JSON.parse(readFileSync(join(projectsDir(w.env), id, "project.json"), "utf8")).checkout).toBe(now);
		expect((await listProjects(w.deps)).projects[0]).toMatchObject({ id, path: now, status: "ok" });
	});

	test("a copy carrying another checkout's identity is a visible conflict and isn't registered", async () => {
		const w = world();
		const orig = await w.repo("orig"), copy = join(w.root, "copy");
		cpSync(orig, copy, { recursive: true });
		const p = await imported(w.deps, [{ path: orig }, { path: copy }]);
		expect(outcomes(p)).toEqual(["add", "conflict"]);
		expect(p.entries[1].why).toContain("it is a copy");
		expect(p.entries[1].next).toContain("roundhouse init --new");
		expect(readRegistry(w.env).projects.map((m) => m.id)).toEqual([w.idOf(orig)]);
	});

	test("checkouts with no identity, not a repo, or a bad entry are reported, never adopted by name", async () => {
		const w = world();
		const bare = await w.repo("fresh", { identity: false }), plain = join(w.root, "plain");
		mkdirSync(plain);
		const p = await imported(w.deps, [{ path: bare, name: "fresh" }, { path: plain }, { name: "no path" }, "junk"]);
		expect(outcomes(p)).toEqual(["uninitialized", "unresolved", "invalid", "invalid"]);
		expect(p.entries[0].next).toContain("roundhouse init");
		expect(p.changes).toBe(0);
		expect(existsSync(w.registryFile)).toBe(false);
	});

	test("importing again changes nothing; a member whose values differ keeps the registry's, shown as differs", async () => {
		const w = world();
		const a = await w.repo("a"), b = await w.repo("b");
		const list = [{ path: a, name: "A", slots: 3 }, { path: b, run: true }];
		const first = await imported(w.deps, list);
		expect(first.changes).toBe(3); // two members and one intent
		const before = readFileSync(w.registryFile, "utf8");
		const again = await imported(w.deps, list);
		expect(outcomes(again)).toEqual(["match", "match"]);
		expect(again.changes).toBe(0);
		expect(readFileSync(w.registryFile, "utf8")).toBe(before);
		const other = await previewImport(w.deps, [{ path: a, name: "Renamed", slots: 5 }], "kv");
		expect(other.entries[0].outcome).toBe("differs");
		expect(other.entries[0].why).toContain(`listed already with name "A" (the Tern list says "Renamed") and slots 3 (the Tern list says 5): the registry's are kept`);
	});

	test("a run in the list becomes an unconfirmed intent: no loop, no lock, only git is run", async () => {
		const w = world();
		const a = await w.repo("a"), id = w.idOf(a);
		w.ran.length = 0;
		const p = await imported(w.deps, [{ path: a, run: true, slots: 2, since: 1, restart: 99, pid: 12345 }]);
		expect(p.entries[0].intent).toBe(true);
		const reg = readRegistry(w.env);
		expect(reg.projects[0]).toMatchObject({ id, slots: 2, host: null });
		expect(reg.intents[id]).toMatchObject({ run: true, host: "tern", source: "import", confirmed: false });
		expect(w.ran.every((c) => c[0] === "git")).toBe(true);
		expect(existsSync(join(projectsDir(w.env), id, "loop.lock"))).toBe(false);
	});

	test("an interrupted write leaves the registry as it was, and the import retried completes", async () => {
		const w = world();
		const a = await w.repo("a"), b = await w.repo("b");
		await addProject(w.deps, { path: a });
		const before = readFileSync(w.registryFile, "utf8");
		const list = [{ path: b }];
		const p = await previewImport(w.deps, list, "kv");
		const failing = { ...w.deps, write: () => { throw new Error("disk full"); } };
		expect(await rejection(applyImport(failing, list, "kv", p.digest))).toBe("disk full");
		expect(readFileSync(w.registryFile, "utf8")).toBe(before);
		const done = await applyImport(w.deps, list, "kv", p.digest);
		expect(done.changes).toBe(1);
		expect(readRegistry(w.env).projects.map((m) => m.id)).toEqual([w.idOf(a), w.idOf(b)]);
	});

	test("a torn registry.json is refused and never written over", async () => {
		const w = world();
		const a = await w.repo("a");
		await addProject(w.deps, { path: a });
		const torn = readFileSync(w.registryFile, "utf8").slice(0, 40);
		writeFileSync(w.registryFile, torn);
		expect(await rejection(listProjects(w.deps))).toBe("unreadable");
		expect(await rejection(previewImport(w.deps, [{ path: a }], "kv"))).toBe("unreadable");
		expect(await rejection(addProject(w.deps, { path: a }))).toBe("unreadable");
		expect(readFileSync(w.registryFile, "utf8")).toBe(torn);
	});

	test("a registry.json holding literal null is refused like a torn one, while a missing file is an empty registry", async () => {
		const w = world();
		const a = await w.repo("a");
		expect(readRegistry(w.env).revision).toBe(0);
		await addProject(w.deps, { path: a });
		writeFileSync(w.registryFile, "null");
		expect(await rejection(listProjects(w.deps))).toBe("unreadable");
		expect(await rejection(previewImport(w.deps, [{ path: a }], "kv"))).toBe("unreadable");
		expect(await rejection(addProject(w.deps, { path: a }))).toBe("unreadable");
		expect(readFileSync(w.registryFile, "utf8")).toBe("null");
	});

	test("a preview applied after the registry changed is stale and does nothing", async () => {
		const w = world();
		const a = await w.repo("a"), b = await w.repo("b");
		const p = await previewImport(w.deps, [{ path: b }], "kv");
		await addProject(w.deps, { path: a });
		const rev = readRegistry(w.env).revision;
		expect(await rejection(applyImport(w.deps, [{ path: b }], "kv", p.digest))).toBe("stale");
		expect(readRegistry(w.env).revision).toBe(rev);
	});
});

describe("registry operations", () => {
	test("order, display name, slots and host preference; a stale revision is refused", async () => {
		const w = world();
		const a = await w.repo("a"), b = await w.repo("b"), ia = w.idOf(a), ib = w.idOf(b);
		await addProject(w.deps, { path: a });
		const again = await addProject(w.deps, { path: join(a, ".") });
		expect(again.added).toBe(false);
		await addProject(w.deps, { path: b, name: "Bee" });
		expect((await moveProject(w.deps, { id: ib, to: 0 })).order).toEqual([ib, ia]);
		const rev = readRegistry(w.env).revision;
		await setProject(w.deps, { id: ia, name: "Ay", slots: 4, host: "headless", revision: rev });
		expect(await rejection(setProject(w.deps, { id: ia, name: "late", revision: rev }))).toBe("stale");
		await setProject(w.deps, { id: ia, name: null });
		expect((await listProjects(w.deps)).projects.map((p) => [p.shown, p.slots, p.host])).toEqual([["Bee", null, null], ["a", 4, "headless"]]);
	});

	test("a missing checkout stays listed as missing and is relocated only to a checkout holding its identity", async () => {
		const w = world();
		const a = await w.repo("a"), other = await w.repo("other"), id = w.idOf(a), moved = join(w.root, "elsewhere");
		await addProject(w.deps, { path: a });
		renameSync(a, moved);
		expect((await listProjects(w.deps)).projects[0]).toMatchObject({ id, path: a, status: "missing" });
		expect(await rejection(relocateProject(w.deps, { id, path: other }))).toBe("refused");
		expect(await relocateProject(w.deps, { id, path: moved })).toEqual({ id, path: moved });
		expect((await listProjects(w.deps)).projects[0]).toMatchObject({ path: moved, status: "ok" });
	});

	test("removal keeps the state dir and history, and is refused while a loop runs there", async () => {
		const w = world();
		const a = await w.repo("a"), id = w.idOf(a), st = join(projectsDir(w.env), id);
		writeFileSync(join(st, "log.jsonl"), "{}\n");
		await addProject(w.deps, { path: a });
		mkdirSync(join(st, "loop.lock"));
		writeFileSync(join(st, "loop.lock/owner.json"), JSON.stringify({ pid: process.pid, protocol: 2, token: "t", slots: 1 }));
		expect(await rejection(removeProject(w.deps, { id }))).toBe("refused");
		expect(readRegistry(w.env).projects).toHaveLength(1);
		rmSync(join(st, "loop.lock"), { recursive: true });
		await removeProject(w.deps, { id });
		expect(readRegistry(w.env).projects).toEqual([]);
		expect(readFileSync(join(st, "log.jsonl"), "utf8")).toBe("{}\n");
		expect(existsSync(join(a, ".roundhouse/state.json"))).toBe(true);
	});

	test("a blocked attempt with no loop keeps the project listed until it is cleared, giving its clearing steps", async () => {
		const w = world();
		const a = await w.repo("a"), id = w.idOf(a), st = join(projectsDir(w.env), id);
		writeFileSync(join(st, "log.jsonl"), "{}\n");
		await imported(w.deps, [{ path: a, slots: 2, run: true }]); // membership and a run intent
		expect(readRegistry(w.env).intents[id]).toMatchObject({ run: true });
		const rec = { runId: "r1", id: "g1", role: "generator", state: "blocked", session: "g1-r1", tab: 7, token: "tok", wt: "/tmp/wt", reason: "launch state unknown and its tab is gone" };
		const file = join(st, "runs", "r1.json");
		mkdirSync(join(st, "runs"), { recursive: true });
		writeFileSync(file, JSON.stringify(rec));
		const before = readFileSync(w.registryFile, "utf8");
		const e = await removeProject(w.deps, { id }).then(() => null, (x) => x);
		expect(e.kind).toBe("refused");
		expect(e.message).toContain("generator g1 (run r1)");
		expect(e.next).toContain("kata show g1");
		expect(e.next).toContain(`rm '${file}'`);
		expect(readFileSync(w.registryFile, "utf8")).toBe(before); // revision, membership and intent
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(rec);
		expect(readFileSync(join(st, "log.jsonl"), "utf8")).toBe("{}\n");
		rmSync(file); // the clearing steps' last step, once the claim is settled
		await removeProject(w.deps, { id });
		expect(readRegistry(w.env)).toMatchObject({ projects: [], intents: {} });
		expect(readFileSync(join(st, "log.jsonl"), "utf8")).toBe("{}\n");
	});
});

describe("through the daemon and the CLI", () => {
	async function daemon(w) {
		const d = await startDaemon({ env: w.env, methods: registryMethods(w.deps) });
		expect(d.code).toBe(0);
		cleanup.push(() => d.stop());
		return d;
	}
	const client = (w, role) => connect({ env: w.env, role, timeout: 5000 });
	const kind = (p) => p.then(() => null, (e) => (e instanceof DaemonError ? e.kind : e));

	test("writers change the registry, readers can't, bad params and stale revisions answer their own kinds", async () => {
		const w = world();
		await daemon(w);
		const a = await w.repo("a"), id = w.idOf(a);
		const reader = await client(w, "reader"), writer = await client(w, "writer");
		cleanup.push(() => { reader.close(); writer.close(); });
		expect(await kind(reader.call("projects.add", { path: a }))).toBe("refused");
		expect(await writer.call("projects.add", { path: a, name: "A" })).toMatchObject({ added: true, member: { id, name: "A" } });
		expect(await kind(writer.call("projects.add", { path: "relative" }))).toBe("params");
		expect(await kind(writer.call("projects.set", { id, slots: 0 }))).toBe("params");
		expect(await kind(writer.call("projects.set", { id, name: "x", revision: 0 }))).toBe("stale");
		expect(await kind(writer.call("projects.add", { path: join(w.root, "nowhere") }))).toBe("refused");
		const l = await reader.call("projects.list");
		expect(l.projects.map((p) => [p.id, p.shown])).toEqual([[id, "A"]]);
	});

	test("projects.set with a path checks every field and the revision before it relocates: a refused one moves nothing; together they save in one revision", async () => {
		const w = world();
		await daemon(w);
		const a = await w.repo("a"), id = w.idOf(a), moved = join(w.root, "moved");
		const writer = await client(w, "writer");
		cleanup.push(() => writer.close());
		await writer.call("projects.add", { path: a });
		renameSync(a, moved);
		const before = await writer.call("projects.list");
		expect(before.projects[0]).toMatchObject({ path: a, status: "missing" });
		expect(await kind(writer.call("projects.set", { id, path: moved, slots: 0 }))).toBe("params");
		expect(await kind(writer.call("projects.set", { id, path: moved, name: " x" }))).toBe("params");
		expect(await kind(writer.call("projects.set", { id, path: moved, slots: 3, revision: before.revision + 1 }))).toBe("stale");
		expect(await writer.call("projects.list")).toEqual(before); // still missing at its old path, nothing written
		expect(await writer.call("projects.set", { id, path: moved, slots: 3, name: "A", revision: before.revision })).toMatchObject({ path: moved, member: { slots: 3, name: "A" } });
		const after = await writer.call("projects.list");
		expect([after.revision, after.projects[0]]).toEqual([before.revision + 1, expect.objectContaining({ path: moved, status: "ok", slots: 3, shown: "A" })]);
	});

	test("projects import previews without writing, applies through the daemon, leaves kv.json alone, and a torn kv.json imports nothing", async () => {
		const w = world();
		await daemon(w);
		const a = await w.repo("a"), b = await w.repo("b");
		const kv = join(w.root, "kv.json"), text = JSON.stringify({ projects: [{ path: a, name: "A", run: true }, { path: b }], views: {} });
		writeFileSync(kv, text);
		const out = [], err = [];
		const cli = (...argv) => projects({ argv: ["projects", ...argv], env: w.env, run: w.run, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
		expect(await cli("import", "--kv", kv)).toBe(0);
		const shown = out.pop();
		expect(shown).toContain("Nothing was written. To import exactly this preview, run:");
		expect(existsSync(w.registryFile)).toBe(false);
		expect(await cli("import", "--kv", kv, "--apply")).toBe(2);
		expect(err.pop()).toContain("--apply takes the digest of the preview you reviewed");
		const command = await argvOf(shown.split("\n").pop().trim());
		expect(command.slice(0, 5)).toEqual(["roundhouse", "projects", "import", "--kv", kv]);
		expect(await cli(...command.slice(2), "--json")).toBe(0);
		expect(JSON.parse(out.pop())).toMatchObject({ applied: true, changes: 3 });
		expect(readFileSync(kv, "utf8")).toBe(text);
		expect(await cli("list", "--json")).toBe(0);
		expect(JSON.parse(out.pop())).toMatchObject({ source: "daemon", projects: [{ shown: "A", intent: { confirmed: false } }, { shown: "b" }] });
		writeFileSync(kv, text.slice(0, 30));
		const rev = readRegistry(w.env).revision;
		expect(await cli("import", "--kv", kv, "--apply", "0".repeat(64))).toBe(1);
		expect(err.pop()).toContain("Nothing was imported");
		expect(readRegistry(w.env).revision).toBe(rev);
	});

	// The preview the operator reviewed, then a change of one input before the apply: each is stale, writes nothing and
	// starts no daemon (connect throws if reached).
	async function reviewed(w, list) {
		const kv = join(w.root, "kv.json");
		writeFileSync(kv, JSON.stringify({ projects: list }));
		const out = [], err = [], connects = [];
		const cli = (...argv) => projects({ argv: ["projects", ...argv], env: w.env, run: w.run, stdout: (s) => out.push(s), stderr: (s) => err.push(s), connect: (o) => { connects.push(o); throw new Error("no daemon may be reached"); } });
		expect(await cli("import", "--kv", kv, "--json")).toBe(0);
		const preview = JSON.parse(out.pop());
		expect(preview.applyArgv).toEqual(preview.changes ? ["roundhouse", "projects", "import", "--kv", kv, "--apply", preview.digest] : undefined);
		if (preview.changes) expect(await argvOf(preview.apply)).toEqual(preview.applyArgv);
		return { kv, out, err, connects, cli, preview, apply: () => cli("import", "--kv", kv, "--apply", preview.digest) };
	}
	const snapshot = (w) => (existsSync(w.registryFile) ? readFileSync(w.registryFile, "utf8") : null);

	test.each([
		["the list gains an entry the preview didn't show", async (w, r, { b }) => writeFileSync(r.kv, JSON.stringify({ projects: [{ path: r.preview.entries[0].path }, { path: b }] }))],
		["the list is changed to empty", async (w, r) => writeFileSync(r.kv, JSON.stringify({ projects: [] }))],
		["the list is deleted", async (w, r) => rmSync(r.kv)],
		["the checkout at the listed path carries another identity", async (w, r, { a }) => { rmSync(a, { recursive: true, force: true }); await w.repo("a"); }],
		["the registry changed", async (w, r, { b }) => { await addProject(w.deps, { path: b }); }],
	])("an apply after %s is stale: nothing is written and no daemon is started", async (_, change) => {
		const w = world();
		const a = await w.repo("a"), b = await w.repo("b");
		const r = await reviewed(w, [{ path: a, run: true }]);
		expect(r.preview.changes).toBe(2);
		await change(w, r, { a, b });
		const before = snapshot(w);
		expect(await r.apply()).toBe(1);
		expect(r.err.pop()).toContain("changed since the preview you reviewed");
		expect(snapshot(w)).toBe(before);
		expect(r.connects).toEqual([]);
	});

	test("a preview with nothing to import can't be applied to a list that gained an entry since", async () => {
		const w = world();
		const a = await w.repo("a"), b = await w.repo("b");
		await addProject(w.deps, { path: a });
		const r = await reviewed(w, [{ path: a }]);
		expect(r.preview).toMatchObject({ changes: 0 });
		expect(r.preview.apply).toBeUndefined();
		writeFileSync(r.kv, JSON.stringify({ projects: [{ path: a }, { path: b }] }));
		const before = snapshot(w);
		expect(await r.apply()).toBe(1);
		expect(snapshot(w)).toBe(before);
		expect(r.connects).toEqual([]);
	});

	test("the reviewed preview imports exactly once, as an unconfirmed intent with no loop; a retry writes nothing and keeps later changes", async () => {
		const w = world();
		await daemon(w);
		const a = await w.repo("a"), b = await w.repo("b"), id = w.idOf(a);
		const kv = join(w.root, "kv.json");
		writeFileSync(kv, JSON.stringify({ projects: [{ path: a, run: true }] }));
		const out = [], err = [];
		const cli = (...argv) => projects({ argv: ["projects", ...argv], env: w.env, run: w.run, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
		expect(await cli("import", "--kv", kv)).toBe(0);
		const apply = (await argvOf(out.pop().split("\n").pop().trim())).slice(2);
		expect(await cli(...apply)).toBe(0);
		expect(out.pop()).toContain("No loop was started.");
		const reg = readRegistry(w.env);
		expect(reg.projects.map((m) => m.id)).toEqual([id]);
		expect(reg.intents[id]).toMatchObject({ run: true, source: "import", confirmed: false });
		expect(reg.imports).toHaveLength(1);
		expect(existsSync(join(projectsDir(w.env), id, "loop.lock"))).toBe(false);
		await setProject(w.deps, { id, name: "later" });
		writeFileSync(kv, JSON.stringify({ projects: [{ path: a, run: true }, { path: b }] }));
		const before = readFileSync(w.registryFile, "utf8");
		expect(await cli(...apply)).toBe(0);
		expect(out.pop()).toContain("already imported");
		expect(await cli(...apply, "--json")).toBe(0);
		expect(JSON.parse(out.pop())).toMatchObject({ applied: false, already: { added: [id] } });
		expect(readFileSync(w.registryFile, "utf8")).toBe(before);
		expect(err).toEqual([]);
	});

	test("the printed commands keep a kv path with spaces and an apostrophe whole: the apply imports it, and after a change it is stale and its preview-again command previews it", async () => {
		const w = world();
		await daemon(w);
		const a = await w.repo("a"), b = await w.repo("b");
		mkdirSync(join(w.root, "it's a dir"));
		const kv = join(w.root, "it's a dir", "kv.json");
		writeFileSync(kv, JSON.stringify({ projects: [{ path: a }] }));
		const out = [], err = [];
		const cli = (...argv) => projects({ argv: ["projects", ...argv], env: w.env, run: w.run, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
		expect(await cli("import", "--kv", kv)).toBe(0);
		const stale = await argvOf(out.pop().split("\n").pop().trim());
		expect(stale).toEqual(["roundhouse", "projects", "import", "--kv", kv, "--apply", expect.stringMatching(/^[0-9a-f]{64}$/)]);
		writeFileSync(kv, JSON.stringify({ projects: [{ path: a }, { path: b }] }));
		expect(await cli(...stale.slice(2))).toBe(1);
		const refusal = err.pop();
		expect(refusal).toContain("changed since the preview you reviewed");
		expect(existsSync(w.registryFile)).toBe(false);
		const again = await argvOf(refusal.split("Preview again: ").pop());
		expect(again).toEqual(["roundhouse", "projects", "import", "--kv", kv]);
		expect(await cli(...again.slice(2))).toBe(0);
		const apply = await argvOf(out.pop().split("\n").pop().trim());
		expect(await cli(...apply.slice(2))).toBe(0);
		expect(out.pop()).toContain("No loop was started.");
		expect(readRegistry(w.env).projects.map((m) => m.id)).toEqual([w.idOf(a), w.idOf(b)]);
	});

	test.each([
		["win32", String.raw`C:\Users\Alex\AppData\Local\Temp\kv.json`],
		["win32", String.raw`C:\Users\Alex Smith\AppData\Local\Temp\rhr-1\kv.json`],
		["win32", String.raw`C:\Users\O'Brien (x86)\a&b\kv.json`],
		["win32", String.raw`\\server\share\a b\kv.json`],
		...(process.platform === "win32" ? [] : [["linux", "/tmp/it's a dir/kv.json"], ["linux", String.raw`/tmp/a\b "c" $HOME/kv.json`]]),
	])("a %s command line for %s reaches roundhouse as the same words", async (platform, path) => {
		const argv = ["roundhouse", "projects", "import", "--kv", path, "--apply", "a".repeat(64)];
		const line = commandLine(argv, platform);
		expect(await argvOf(line, platform)).toEqual(argv);
	});

	test("projects list reads offline, labelled, when no daemon answers", async () => {
		const w = world();
		const a = await w.repo("a");
		await addProject(w.deps, { path: a });
		const out = [];
		expect(await projects({ argv: ["projects", "list"], env: w.env, run: w.run, stdout: (s) => out.push(s), stderr: () => {} })).toBe(0);
		expect(out[0]).toStartWith("offline: no daemon answers");
		expect(out[0]).toContain(`a  ${w.idOf(a).slice(0, 8)}  ${a}  ok`);
	});
});
