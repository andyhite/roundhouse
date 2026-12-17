#!/usr/bin/env bun
// The typecheck, a group of test/check.js's (the full check and the precheck both run it): the pinned TypeScript
// (package.json, bun.lock) installed as locked, then `tsc --noEmit -p .` on tsconfig.json (every shipped module, strict).
// Bun runs the .ts files directly, so this is the only place their types are checked. Shipped code is TypeScript only: a
// .js (or .mjs, .cjs, .jsx) file under src/ or omp/extensions/ fails it, since tsconfig.json's allowJs is off and tsc
// would pass over it unchecked. A failure prints "(fail) <what>" after an "error: <why>" line, as bun test does, so
// check.js names it in its closing lines.
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const run = async (cmd) => {
	const p = Bun.spawn(cmd, { cwd: root, stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
	return { code, out: `${out}${err}`.trim() };
};
const fail = (what, why, detail = "") => {
	if (detail) console.error(detail);
	console.error(`error: ${why}`);
	console.error(`(fail) ${what}`);
	process.exit(1);
};

const unchecked = ["src", "omp/extensions"].flatMap((dir) => [...new Bun.Glob("**/*.{js,mjs,cjs,jsx}").scanSync({ cwd: join(root, dir) })].map((f) => `${dir}/${f}`));
if (unchecked.length) fail("shipped code is TypeScript", `JavaScript tsc doesn't check: ${unchecked.sort().join(", ")}`);
const install = await run([process.execPath, "install", "--frozen-lockfile"]);
if (install.code) fail("bun install --frozen-lockfile", "the pinned TypeScript couldn't be installed", install.out);
const tsc = await run([process.execPath, join(root, "node_modules/typescript/bin/tsc"), "--noEmit", "-p", root]);
if (tsc.code) {
	const errors = tsc.out.split("\n").filter((l) => /error TS\d+/.test(l));
	fail("tsc --noEmit", `${errors.length} type error${errors.length === 1 ? "" : "s"}, first: ${errors[0] ?? tsc.out.split("\n")[0]}`, tsc.out);
}
console.error("(pass) tsc --noEmit");
