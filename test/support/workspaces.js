// The shipped-source layout test/typecheck.js enforces: the Bun workspaces package.json names (its `workspaces` globs,
// each a folder with a package.json), the folders whose modules ship (src/, omp/ and every workspace) and the imports
// that cross a boundary they mustn't. A module's imports are read the way Bun reads them (Bun.Transpiler's
// scanImports: static, dynamic with a literal, re-exports) and resolved to the file they reach, so what counts is
// where an import lands, not what a file is called.
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const slash = (p) => p.replaceAll(sep, "/");

// [{ dir, name }], dir from root with forward slashes, sorted by dir.
export function workspaces(root) {
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	return (pkg.workspaces ?? []).flatMap((pattern) => [...new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root })])
		.map((f) => ({ dir: slash(dirname(f)), name: JSON.parse(readFileSync(join(root, f), "utf8")).name }))
		.sort((a, b) => a.dir.localeCompare(b.dir));
}

export const shippedDirs = (root) => ["src", "omp", ...workspaces(root).map((w) => w.dir)];

// Every import that crosses into a workspace from outside it: the core (src/, omp/) never imports a workspace, and no
// workspace imports another; a workspace may import the core. Each as "<file> imports <specifier>", sorted.
export function forbiddenImports(root) {
	const ws = workspaces(root);
	const owner = (path) => ws.find((w) => path === w.dir || path.startsWith(`${w.dir}/`))?.dir ?? null;
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const bad = [];
	for (const dir of shippedDirs(root)) {
		for (const f of new Bun.Glob("**/*.ts").scanSync({ cwd: join(root, dir) })) {
			const file = `${dir}/${slash(f)}`, from = owner(file);
			for (const { path } of transpiler.scanImports(readFileSync(join(root, file), "utf8"))) {
				const named = ws.find((w) => path === w.name || path.startsWith(`${w.name}/`));
				const target = path.startsWith(".") ? slash(relative(root, resolve(root, dirname(file), path))) : named ? `${named.dir}${path.slice(named.name.length)}` : null;
				const to = target && owner(target);
				if (to && to !== from) bad.push(`${file} imports ${path}`);
			}
		}
	}
	return bad.sort();
}

// The core of a session's lifecycle (src/loop/host.ts): the runs and finalize that decide through the host and harness
// contracts, those contracts and records, and the normalized session events and interaction rule every harness maps
// into. None of them, nor anything they import however deep (as Bun loads it: a type-only import loads nothing), may
// reach a concrete host or harness: a module under src/integrations/ (Tern, omp and the other outside tools). Each as
// "<file> imports <specifier>", for the import that crosses, sorted.
export const CORE = ["src/loop/runs.ts", "src/loop/finalize.ts", "src/loop/host.ts", "src/loop/records.ts", "src/loop/session-events.ts", "src/loop/interaction.ts", "src/loop/inbox.ts"];
export function coreImports(root, core = CORE) {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const seen = new Set(), bad = [];
	const walk = (file) => {
		if (seen.has(file)) return;
		seen.add(file);
		for (const { path } of transpiler.scanImports(readFileSync(join(root, file), "utf8"))) {
			if (!path.startsWith(".")) continue;
			const target = slash(relative(root, resolve(root, dirname(file), path)));
			if (target.startsWith("src/integrations/")) bad.push(`${file} imports ${path}`);
			else walk(target);
		}
	};
	for (const f of core) walk(f);
	return bad.sort();
}
