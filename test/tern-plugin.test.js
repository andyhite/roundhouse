// The Tern plugin in tern/, exercised in a Tern of its own: config dir, daemon socket, logs and blobs
// under a temp dir, and every inherited TERN_* variable dropped, so nothing reaches the user's Tern
// (its daemon would reload every plugin its sessions run on a link). Needs `tern` on PATH.
//
// - A `tern daemon` on the temp socket takes `tern plugin link`, and `tern plugin list` asks it.
// - `tern serve` (the headless window) always runs an ephemeral in-process session: it attaches to no
//   daemon and loads no linked plugin. It loads the same tern/ dir through the `plugins fixtures`
//   dev command instead, from a fixture root whose crates/plugins/fixtures/build-loop links to it.
//
// TERN_SHOTS=<dir> keeps the shot there (else it goes with the temp dir).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const plugin = resolve(import.meta.dir, "../tern");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "build-loop-tern-")));
const ws = join(tmp, "ws/crates/tern"); // the fixture root: `plugins fixtures` reads ../plugins/fixtures
const shots = process.env.TERN_SHOTS ? resolve(process.env.TERN_SHOTS) : join(tmp, "shots");
const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TERN_"))),
	TERN_CONFIG_DIR: join(tmp, "config"),
	TERN_DAEMON_SOCKET: join(tmp, "daemon.sock"),
	TERN_BLOB_DIR: join(tmp, "blobs"),
	STENCIL_LOG_DIR: join(tmp, "logs"),
	STENCIL_FIXTURE_ROOT: ws,
	SHELL: "/bin/sh",
};
const control = join(tmp, "ctl.sock");
let daemon, serve;

const run = (argv) => {
	const p = Bun.spawnSync(argv, { env, cwd: ws });
	return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
};
const ctl = (...args) => {
	const r = run(["tern", "ctl", "--control", control, ...args]);
	const reply = JSON.parse(r.out || "{}");
	if (!reply.ok) throw new Error(`tern ctl ${args.join(" ")}: ${r.out}${r.err}`);
	return reply;
};
const until = async (what, ok, ms = 30_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(200)) if (ok()) return;
	throw new Error(`timed out waiting for ${what}`);
};
// Every text node the window shows.
const texts = () => {
	const out = [];
	const walk = (n) => {
		if (Array.isArray(n)) n.forEach(walk);
		else if (n && typeof n === "object") { if (n.text) out.push(n.text); walk(n.children); }
	};
	walk(ctl("tree").tree);
	return out;
};

beforeAll(async () => {
	mkdirSync(join(tmp, "ws/crates/plugins/fixtures"), { recursive: true });
	mkdirSync(ws, { recursive: true });
	symlinkSync(plugin, join(tmp, "ws/crates/plugins/fixtures/build-loop"));
	daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { env, cwd: ws, stdout: "ignore", stderr: "ignore" });
	serve = Bun.spawn(["tern", "serve", "--control", control, "--out", shots], { env, cwd: ws, stdout: "ignore", stderr: "ignore" });
	await until("tern serve's control socket", () => run(["tern", "ctl", "--control", control, "state"]).code === 0);
	await until("the temp daemon's socket", () => run(["test", "-S", env.TERN_DAEMON_SOCKET]).code === 0);
});

afterAll(async () => {
	try { ctl("quit"); } catch {}
	for (const p of [serve, daemon]) if (p) { p.kill(); await p.exited; }
	rmSync(tmp, { recursive: true, force: true });
});

test("tern plugin link loads build-loop ready, with its block and no problems", () => {
	const link = run(["tern", "plugin", "link", plugin]);
	expect(link.code).toBe(0);
	const r = run(["tern", "plugin", "list", "--json"]);
	expect(r.code).toBe(0);
	const list = JSON.parse(r.out);
	expect(list.problems).toEqual([]);
	expect(list.plugins.map((p) => p.id)).toEqual(["build-loop"]);
	const [p] = list.plugins;
	expect(p.status).toBe("ready");
	expect(p.window).toBe(true);
	expect(p.blocks.map((b) => b.id)).toEqual(["loops"]);
	expect(run(["tern", "plugin", "list"]).out).toContain("build-loop 0.1.0 Build loops — 1 blocks, 0 lenses, window  ready");
}, 30_000);

test("the Build loops command opens the block, which says no loop is running and how to start one", () => {
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.build-loop.loops");
	// Waits until the focused pane (the block just opened) shows the text.
	ctl("plugins", "expect", '"No build loop is running"');
	expect(ctl("state").focused.label).toBe("Build loops");
	const shown = texts();
	expect(shown).toContain("build-loop"); // the code span, inside "Start one with … in a Tern pane …"
	expect(shown.some((t) => t.startsWith("Start one with") && t.includes("in a Tern pane in the project's main checkout."))).toBe(true);
	expect(ctl("shot", "loops").png).toBe(join(shots, "serve/loops.png"));
}, 60_000);
