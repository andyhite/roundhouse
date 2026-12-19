// The standalone installation end to end, as only real processes show it (src/release/): three signed releases built from
// copies of this checkout (versions 9.0.1–9.0.3, the copies deleted once built), installed into a temp HOME whose path
// has spaces, and run through the stable launcher (and a symlink to it) from outside any checkout, with PATH=/usr/bin:/bin:
// no Bun, mise or Tern. Its daemon's socket sits in a short temp XDG_STATE_HOME. What the index, launcher text and switch
// decide is test/src/release/release.test.js; a release's pinned session prompt is test/src/integrations/omp-harness.test.js.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { runCommand } from "../../src/runtime/command.ts";
import { SHIPPED } from "../../src/release/build.ts";
import { artifactName, platformId } from "../../src/release/release.ts";
import { pty } from "../support/pty.js";

const CHECKOUT = resolve(import.meta.dir, "../..");
const VERSIONS = ["9.0.1", "9.0.2", "9.0.3"];
let T, STATE, H, env, root, launcher, key, daemonPid;
const dist = (v) => join(T, `dist ${v}`);
const rh = (args, opts = {}) => runCommand([launcher, ...args], { env, cwd: T, timeout: 60_000, ...opts });

beforeAll(async () => {
	T = mkdtempSync(join(tmpdir(), "rh release "));
	STATE = mkdtempSync("/tmp/rh s "); // the daemon's socket path must fit sun_path
	H = join(T, "home dir");
	mkdirSync(H);
	env = { PATH: "/usr/bin:/bin", HOME: H, XDG_STATE_HOME: STATE };
	root = join(H, ".local/share/roundhouse");
	launcher = join(H, ".local/bin/roundhouse");
	const keygen = await runCommand([process.execPath, join(CHECKOUT, "bin/roundhouse"), "release", "keygen", "--out", join(T, "keys")]);
	expect(keygen.code).toBe(0);
	key = join(T, "keys/release.pub");
	await Promise.all(VERSIONS.map(async (v) => {
		const src = join(T, `src ${v}`);
		for (const p of SHIPPED) cpSync(join(CHECKOUT, p), join(src, p), { recursive: true, filter: (s) => basename(s) !== "node_modules" });
		const pkg = JSON.parse(readFileSync(join(src, "package.json"), "utf8"));
		writeFileSync(join(src, "package.json"), JSON.stringify({ ...pkg, version: v }));
		const built = await runCommand([process.execPath, join(src, "bin/roundhouse"), "release", "build", "--out", dist(v), "--key", join(T, "keys/release.key")], { timeout: 300_000 });
		expect([built.code, built.err]).toEqual([0, ""]);
		rmSync(src, { recursive: true, force: true }); // nothing below may need a checkout
	}));
}, 300_000);

afterAll(() => {
	if (daemonPid) try { process.kill(daemonPid, "SIGKILL"); } catch {}
	for (const d of [T, STATE]) if (d) rmSync(d, { recursive: true, force: true });
});

describe("a standalone installation", () => {
	test("is installed by a release's own unpacked CLI, only from an index signed by a key it trusts and a tarball matching it", async () => {
		const unpacked = join(T, "unpacked");
		mkdirSync(unpacked);
		expect((await runCommand(["tar", "-xzf", join(dist("9.0.1"), artifactName("9.0.1", platformId())), "-C", unpacked, "--strip-components", "1"])).code).toBe(0);
		const installer = (args) => runCommand([join(unpacked, "runtime/bun"), join(unpacked, "bin/roundhouse"), "install", ...args], { env, cwd: T, timeout: 60_000 });
		expect(await installer([dist("9.0.1")])).toMatchObject({ code: 1, err: expect.stringContaining("no trusted key") });
		await runCommand([process.execPath, join(CHECKOUT, "bin/roundhouse"), "release", "keygen", "--out", join(T, "other")]);
		expect(await installer([dist("9.0.1"), "--trust-key", join(T, "other/release.pub")])).toMatchObject({ code: 1, err: expect.stringContaining("matches no trusted key") });
		const bad = join(T, "dist bad");
		cpSync(dist("9.0.1"), bad, { recursive: true });
		appendFileSync(join(bad, artifactName("9.0.1", platformId())), "x");
		expect(await installer([bad, "--trust-key", key])).toMatchObject({ code: 1, err: expect.stringContaining("the signed index says") });
		expect(existsSync(join(root, "current"))).toBe(false); // every refusal left nothing installed
		mkdirSync(dirname(launcher), { recursive: true });
		symlinkSync(join(T, "gone checkout/bin/roundhouse"), launcher); // a developer's link, dangling: never replaced
		expect(await installer([dist("9.0.1"), "--trust-key", key])).toMatchObject({ code: 1, err: expect.stringContaining("is a symlink") });
		expect([existsSync(join(root, "current")), readlinkSync(launcher)]).toEqual([false, join(T, "gone checkout/bin/roundhouse")]);
		rmSync(launcher);
		const ok = await installer([dist("9.0.1"), "--trust-key", key]);
		expect([ok.code, ok.err]).toEqual([0, ""]);
		expect(ok.out).toContain("installed roundhouse 9.0.1");
		expect(readlinkSync(join(root, "current"))).toBe("releases/9.0.1");
		expect(await installer([dist("9.0.1"), "--trust-key", key])).toMatchObject({ code: 0, out: expect.stringContaining("already installed") });
		expect(readdirSync(join(root, "releases"))).toEqual(["9.0.1"]); // no staging folder left
	}, 60_000);

	test("runs from outside any checkout with no Bun or Tern on PATH, through the launcher or a symlink to it", async () => {
		expect([Bun.which("bun", { PATH: env.PATH }), Bun.which("tern", { PATH: env.PATH })]).toEqual([null, null]);
		expect(await rh(["--version"])).toMatchObject({ code: 0, out: "9.0.1" });
		const links = join(T, "my links");
		mkdirSync(links);
		symlinkSync(launcher, join(links, "rh"));
		expect(await runCommand([join(links, "rh"), "--version"], { env, cwd: "/" })).toMatchObject({ code: 0, out: "9.0.1" });
		expect(await rh(["--help"])).toMatchObject({ code: 0, out: expect.stringContaining("roundhouse 9.0.1") });
		const status = JSON.parse((await rh(["install", "status", "--json"])).out);
		expect(status.running).toEqual({ version: "9.0.1", path: realpathSync(join(root, "releases/9.0.1")), release: true });
		expect(status.installed).toMatchObject({ current: "9.0.1", previous: null, releases: ["9.0.1"], launcher, launcherWritten: true });
	}, 60_000);

	test("the CLI and daemon run without the OpenTUI native library; the terminal views refuse, leaving the terminal as it was", async () => {
		const store = join(root, "releases/9.0.1/node_modules/.bun");
		const native = readdirSync(store).filter((n) => n.startsWith(`@opentui+core-${platformId()}@`));
		expect(native.length).toBe(1);
		for (const n of native) rmSync(join(store, n), { recursive: true });
		expect((await rh(["daemon", "start"])).code).toBe(0);
		daemonPid = JSON.parse(readFileSync(join(STATE, "roundhouse/daemon/daemon.json"), "utf8")).pid;
		expect((await rh(["daemon", "status", "--json"])).code).toBe(0);
		expect(await rh(["projects", "status", "--json"])).toMatchObject({ code: 0 });
		const t = await pty([launcher, "dashboard"], { env, cwd: T });
		try {
			expect(await t.exited).toBe(2);
			await t.settle();
			expect(t.screen()).toContain(`the terminal UI is unavailable on ${platformId()}`);
			expect(t.raw()).not.toContain("\x1b[?1049h"); // never left the main screen
		} finally { await t.close(); }
	}, 60_000);

	test("a switch leaves running processes on their release, and gc keeps what current, previous and live processes use", async () => {
		const v1 = realpathSync(join(root, "releases/9.0.1"));
		expect((await runCommand(["ps", "-o", "args=", "-p", String(daemonPid)])).out).toContain(`${v1}/`);
		for (const v of ["9.0.2", "9.0.3"]) expect(await rh(["install", dist(v), "--trust-key", key])).toMatchObject({ code: 0, out: expect.stringContaining(`installed roundhouse ${v}`) });
		expect(await rh(["--version"])).toMatchObject({ code: 0, out: "9.0.3" });
		const status = JSON.parse((await rh(["install", "status", "--json"])).out);
		expect(status.installed).toMatchObject({ current: "9.0.3", previous: "9.0.2", releases: VERSIONS });
		expect(status.inUse["9.0.1"]).toContain(daemonPid);
		// What a 9.0.1 loop hands its sessions (sessionPath, the -e extension) still runs 9.0.1 after the switch.
		const session = { ...env, PATH: `${v1}/bin:${v1}/runtime:/usr/bin:/bin` };
		expect(await runCommand(["roundhouse", "--version"], { env: session, cwd: T })).toMatchObject({ code: 0, out: "9.0.1" });
		expect(existsSync(join(v1, "omp/extensions/roundhouse.ts"))).toBe(true);
		const kept = await rh(["install", "gc"]);
		expect(kept.out.split("\n")).toEqual([`kept 9.0.1 (running: pid ${daemonPid})`, "kept 9.0.2 (previous)", "kept 9.0.3 (current)"]);
		process.kill(daemonPid, "SIGTERM");
		for (let i = 0; i < 100 && (await runCommand(["ps", "-p", String(daemonPid)])).code === 0; i++) await Bun.sleep(100);
		daemonPid = undefined;
		expect((await rh(["install", "gc"])).out.split("\n")).toEqual(["removed 9.0.1", "kept 9.0.2 (previous)", "kept 9.0.3 (current)"]);
		expect(readdirSync(join(root, "releases")).sort()).toEqual(["9.0.2", "9.0.3"]);
		expect(await rh(["--version"])).toMatchObject({ code: 0, out: "9.0.3" });
	}, 120_000);
});
