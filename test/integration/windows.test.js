// What only a real Windows shows, run for real in the CI Windows job and skipped elsewhere (each name says so):
// bin\roundhouse.cmd reached from cmd and PowerShell, the printed `projects import` command's words through both, doctor on a lock file Windows can't mark executable, and the
// system's own symlinks, junctions and git, none faked. Its own temp folder, not test/support/loop-fixture.js's /tmp one. What the
// code decides for Windows is tested everywhere with the platform passed in (test/src/runtime/platform.test.js, test/src/projects/doctor.test.js,
// test/src/projects/supervise.test.js, test/src/projects/project.test.js, test/src/publish/approve.test.js, test/src/projects/init.test.js, test/src/loop/loop-config.test.js).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runCommand } from "../../src/runtime/command.ts";
import { toolVersion } from "../../src/runtime/tool-root.ts";
import { main as doctorMain } from "../../src/projects/doctor.ts";
import { main as initMain } from "../../src/projects/init.ts";
import { commandLine } from "../../src/projects/projects.ts";

const tool = join(import.meta.dir, "../..");
const bin = join(tool, "bin");
const dir = mkdtempSync(join(tmpdir(), "roundhouse-windows-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
// The parent's env with PATH (whatever its spelling: Path on Windows) starting at the tool's bin.
const withBin = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH")), PATH: `${bin};${process.env.PATH}` });
const run = async (cmd, opts = {}) => {
	const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", ...opts });
	const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
	return { code, out: out.trim(), err: err.trim() };
};

test.skipIf(process.platform !== "win32")("bin\\roundhouse.cmd --version prints the version, by its path and as roundhouse from cmd and PowerShell with bin on PATH (Windows only, skipped elsewhere: needs cmd and PowerShell)", async () => {
	const version = toolVersion(tool);
	expect(version).toMatch(/^\d+\.\d+\.\d+/);
	for (const cmd of [["cmd", "/d", "/c", join(bin, "roundhouse.cmd"), "--version"], ["cmd", "/d", "/c", "roundhouse", "--version"], ["powershell", "-NoProfile", "-NonInteractive", "-Command", "roundhouse --version"]]) {
		expect([cmd.join(" "), await run(cmd, { env: withBin(), cwd: dir })]).toEqual([cmd.join(" "), { code: 0, out: version, err: "" }]);
	}
}, 60_000);

test.skipIf(process.platform !== "win32")("roundhouse doctor in a repo whose config names a lock file has no \"isn't executable\" finding (Windows only, skipped elsewhere: needs a file system with no execute bits)", async () => {
	const repo = join(dir, "repo");
	expect((await run(["git", "init", "-q", "-b", "main", repo])).code).toBe(0);
	mkdirSync(join(repo, ".roundhouse"), { recursive: true });
	writeFileSync(join(repo, ".roundhouse/config.json"), JSON.stringify({ check: "true", lock: "lock.cmd" }));
	writeFileSync(join(repo, "lock.cmd"), "@echo off\r\n");
	const r = await run(["cmd", "/d", "/c", join(bin, "roundhouse.cmd"), "doctor", "--json"], { env: withBin(), cwd: repo });
	const findings = JSON.parse(r.out).findings;
	expect(findings.filter((f) => /isn't executable/.test(f.text))).toEqual([]);
	expect(findings.filter((f) => f.area === "lock").map((f) => f.status)).toEqual(["ok"]);
}, 60_000);

test.skipIf(process.platform !== "win32")("Windows only, for real: init in a temp repo with a temp home exits 0, and doctor reports the prompts ok", async () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-win-")), repo = join(dir, "repo"), home = join(dir, "home"), bin = join(dir, "bin");
	try {
		for (const d of [repo, home, bin]) mkdirSync(d, { recursive: true });
		// Only looked for on PATH: kata is answered in-process below.
		writeFileSync(join(bin, "kata.cmd"), "@exit /b 1\r\n");
		const env = {
			...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, ".state"), XDG_CONFIG_HOME: join(home, ".config"), APPDATA: join(home, "AppData"),
			PATH: `${bin};${process.env.PATH}`, GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
		};
		for (const a of [["init", "-q", "-b", "main"], ["commit", "-q", "--allow-empty", "-m", "first"]]) expect((await runCommand(["git", ...a], { cwd: repo, env })).code).toBe(0);
		const run = async (cmd, opts) => {
			if (cmd[0] !== "kata") return runCommand(cmd, opts);
			if (cmd[1] === "init") { writeFileSync(join(repo, ".kata.toml"), `[project]\nname = "${cmd[3]}"\n`); return { code: 0, out: "", err: "" }; }
			if (cmd[1] === "projects") return { code: 0, out: JSON.stringify({ project: { uid: "UID1", name: cmd[3], metadata: {} } }), err: "" };
			return { code: 1, out: "", err: `no kata ${cmd[1]} here` };
		};
		const out = [];
		const deps = { cwd: repo, env, run, stdout: (t) => out.push(t), stderr: (t) => out.push(t) };
		const code = await initMain({ ...deps, argv: ["init", "--check", "exit 0"] });
		expect({ code, out }).toMatchObject({ code: 0 });
		out.length = 0;
		await doctorMain({ ...deps, argv: ["doctor", "--json"] });
		const links = JSON.parse(out.join("\n")).findings.filter((f) => f.area === "links").map((f) => [basename(f.data?.path ?? ""), f.status, f.text]);
		const prompts = readdirSync(join(import.meta.dir, "../../omp/prompts")).filter((n) => n.endsWith(".md")).sort();
		expect(links.map(([name, status]) => [name, status])).toEqual(prompts.map((name) => [name, "ok"]));
	} finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test.skipIf(process.platform !== "win32")("the projects import command printed for Windows reaches roundhouse as the same words from cmd and PowerShell, through bin\\roundhouse.cmd (Windows only, skipped elsewhere: needs cmd and PowerShell)", async () => {
	// The real launcher beside a roundhouse that prints the words it gets.
	const stub = join(dir, "stub");
	mkdirSync(stub, { recursive: true });
	writeFileSync(join(stub, "roundhouse.cmd"), readFileSync(join(bin, "roundhouse.cmd")));
	writeFileSync(join(stub, "roundhouse"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
	const env = { ...withBin(), PATH: `${stub};${process.env.PATH}` };
	for (const path of [join(dir, "kv.json"), join(dir, "Alex Smith", "kv.json"), join(dir, "O'Brien (x86)", "a&b", "kv.json")]) {
		const argv = ["roundhouse", "projects", "import", "--kv", path, "--apply", "a".repeat(64)];
		const line = commandLine(argv, "win32");
		writeFileSync(join(stub, "line.cmd"), `@echo off\r\n${line}\r\n`);
		writeFileSync(join(stub, "line.ps1"), `${line}\r\n`);
		for (const cmd of [["cmd", "/d", "/c", join(stub, "line.cmd")], ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(stub, "line.ps1")]]) {
			const r = await run(cmd, { env, cwd: dir });
			expect([cmd[0], line, r.code, r.err, r.code === 0 ? JSON.parse(r.out) : r.out]).toEqual([cmd[0], line, 0, "", argv.slice(1)]);
		}
	}
}, 60_000);
