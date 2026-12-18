// CLI-only with the native binding unavailable: a copy of the spike whose @opentui/core-<platform> package is removed.
// Shows (1) a static import of @opentui/core fails at load, so no CLI path may import it statically; (2) the lazy entry
// keeps `status` working and refuses `dashboard` cleanly in a PTY; (3) the real roundhouse CLI never loads OpenTUI.
import { session } from "./pty.ts";
import { cpSync, rmSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";

const tmp = mkdtempSync(`${tmpdir()}/rh-cli-only-`);
for (const f of ["package.json", "lazy-cli.ts", "node_modules"]) cpSync(f, `${tmp}/${f}`, { recursive: true, verbatimSymlinks: true });
const native = `${tmp}/node_modules/@opentui/core-${process.platform}-${process.arch}`;
rmSync(native, { recursive: true, force: true });
writeFileSync(`${tmp}/static.ts`, `import "@opentui/core";\nconsole.log("loaded");\n`);
const lines: string[] = [`native package present: ${existsSync(native)} (${native.replace(tmp, "<tmp>")})`];
const sh = (argv: string[], cwd = tmp) => { const p = Bun.spawnSync(argv, { cwd, env: { ...process.env, NO_COLOR: "1" } }); return { code: p.exitCode, out: (p.stdout.toString() + p.stderr.toString()).trim() }; };

const st = sh(["bun", "static.ts"]);
lines.push(`$ bun static.ts   # import "@opentui/core" statically, no renderer\nexit ${st.code}\n${st.out}`);
const s1 = sh(["bun", "lazy-cli.ts", "status"]);
lines.push(`$ bun lazy-cli.ts status\nexit ${s1.code}\n${s1.out}`);
// What a static import would cost every CLI command (binding present): median of 7 runs each.
const med = (argv: string[]) => { const t: number[] = []; for (let i = 0; i < 7; i++) { const a = performance.now(); Bun.spawnSync(argv, { cwd: process.cwd() }); t.push(performance.now() - a); } return t.sort((x, y) => x - y)[3]!.toFixed(0); };
lines.push(`startup, median of 7: bun -e '' ${med(["bun", "-e", ""])} ms; bun -e 'await import("@opentui/core")' ${med(["bun", "-e", "await import('@opentui/core')"])} ms`);

const p = await session(["sh", "-c", `cd ${tmp} && exec bun lazy-cli.ts dashboard`], { cols: 80, rows: 24, out: "out/cli-only" });
const end = Date.now() + 5000; while (p.exit === null && Date.now() < end) await p.settle(100);
await p.settle(200);
const m = p.modes();
lines.push(`$ bun lazy-cli.ts dashboard   # in a PTY\nexit ${p.exit}; terminal after: ${JSON.stringify(m)}\n${p.screen().split("\n").filter((l) => l.trim()).join("\n")}`);
p.capture("01-dashboard-refused");
await p.close();

const repo = new URL("../../../", import.meta.url).pathname;
const home = mkdtempSync(`${tmpdir()}/rh-home-`);
for (const argv of [["bin/roundhouse", "--version"], ["bin/roundhouse", "--help"]]) {
	const r = Bun.spawnSync(argv, { cwd: repo, env: { PATH: "/usr/bin:/bin:" + process.env.PATH!.split(":").filter((d) => !/tern/i.test(d)).join(":"), HOME: home } });
	lines.push(`$ ${argv.join(" ")}   # HOME=<tmp>, no OpenTUI anywhere in the repo\nexit ${r.exitCode}\n${r.stdout.toString().split("\n").slice(0, 3).join("\n")}`);
}
const lock = Bun.file(`${repo}/bun.lock`); lines.push(`roundhouse bun.lock mentions @opentui: ${(await lock.text()).includes("@opentui")}`);
writeFileSync("out/cli-only/transcript.txt", lines.join("\n\n") + "\n");
console.log(lines.join("\n\n"));
rmSync(tmp, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
