#!/usr/bin/env bun
// The typecheck, a group of test/check.js's (the full check and the precheck both run it): the pinned TypeScript
// (package.json, bun.lock) installed as locked, then `tsc --noEmit -p .` on tsconfig.json (every shipped module, strict).
// Bun runs the .ts files directly, so this is the only place their types are checked. Shipped code is src/, omp/ and
// every Bun workspace package.json names (apps/*: test/support/workspaces.js), TypeScript only: a .js (or .mjs, .cjs,
// .jsx) file there fails it, since tsconfig.json's allowJs is off and tsc would pass over it unchecked. Nor may a shipped
// module opt out of the check: a @ts-ignore, @ts-expect-error or @ts-nocheck comment, or an explicit `any` type, fails
// it too. Nor may an import cross a workspace boundary (the core importing a workspace, or one workspace another), nor
// may a session's lifecycle core reach a concrete host or harness (test/support/workspaces.js's coreImports).
// A failure prints "(fail) <what>" after an "error: <why>" line, as bun test does, so check.js names it in its closing lines.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { coreImports, forbiddenImports, shippedDirs } from "./support/workspaces.js";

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

const shipped = shippedDirs(root);
const unchecked = shipped.flatMap((dir) => [...new Bun.Glob("**/*.{js,mjs,cjs,jsx}").scanSync({ cwd: join(root, dir) })].map((f) => `${dir}/${f}`));
if (unchecked.length) fail("shipped code is TypeScript", `JavaScript tsc doesn't check: ${unchecked.sort().join(", ")}`);
const crossing = forbiddenImports(root);
if (crossing.length) fail("workspace boundaries", `an import across a workspace boundary: ${crossing.join(", ")}`);
const concrete = coreImports(root);
if (concrete.length) fail("core imports no host or harness", `the lifecycle core reaches src/integrations/: ${concrete.join(", ")}`);
// A comment starts at a // at the line's start or after a space; strings are prose; what's left is code, where any in a
// type position counts.
const ANY = /@ts-(ignore|expect-error|nocheck)|[:<,|&(]\s*any\b|\bas\s+any\b|\bany\s*\[\]/;
const optOuts = shipped.flatMap((dir) => [...new Bun.Glob("**/*.ts").scanSync({ cwd: join(root, dir) })].flatMap((f) =>
	readFileSync(join(root, dir, f), "utf8").split("\n").flatMap((line, i) => (ANY.test(line.replace(/(^|\s)\/\/(?!\s*@ts-).*$/, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""')) ? [`${dir}/${f}:${i + 1}`] : []))));
if (optOuts.length) fail("no type check opt-outs", `an explicit any or a @ts- suppression: ${optOuts.sort().join(", ")}`);
const install = await run([process.execPath, "install", "--frozen-lockfile"]);
if (install.code) fail("bun install --frozen-lockfile", "the pinned TypeScript couldn't be installed", install.out);
const tsc = await run([process.execPath, join(root, "node_modules/typescript/bin/tsc"), "--noEmit", "-p", root]);
if (tsc.code) {
	const errors = tsc.out.split("\n").filter((l) => /error TS\d+/.test(l));
	fail("tsc --noEmit", `${errors.length} type error${errors.length === 1 ? "" : "s"}, first: ${errors[0] ?? tsc.out.split("\n")[0]}`, tsc.out);
}
console.error("(pass) tsc --noEmit");
