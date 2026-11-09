// roundhouse project candidates|resolve|setup: what the Tern block roundhouse.loops runs to add and set
// up the projects it lists. The list itself is the plugin's (tern.kv); this keeps no state.
// - candidates [--listed DIR]... [DIR...]: JSON { items: [{ path, name, group, detail }], error } for the
//   Add project picker: each kata project's checkouts on this machine (the `aliases` of `kata projects
//   show <name> --json` that exist and are a repo's main checkout, so no worktrees, missing or temp
//   folders), then the DIRs, repos where a loop was found running. Listed repos are left out, each repo
//   is offered once. `error` says why kata's projects couldn't be read (the DIRs are still offered).
// - resolve PATH: JSON { path, name } for the main checkout of the repo PATH sits in (~ expands);
//   exit 1 with why not.
// - setup DIR --check CMD: runs `roundhouse init --check CMD` in DIR and prints JSON { ok, wrote, output,
//   error }: wrote lists the files init added or changed in the checkout (git status before and after),
//   output is init's report, error its failure (exit 1).
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { runCommand } from "./command.js";

const bin = join(import.meta.dir, "../bin/roundhouse");
const [sub, ...args] = process.argv.slice(3);
const out = (v, code = 0) => { console.log(JSON.stringify(v)); process.exit(code); };
const real = (p) => { try { return realpathSync(p); } catch { return null; } };

// The main checkout of the repo `dir` sits in, and whether `dir` is that checkout itself; null if none.
async function checkout(dir) {
	const r = await runCommand(["git", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: dir, timeout: 3_000 });
	if (r.code) return null;
	const [top, common] = r.out.split("\n");
	const main = basename(common) === ".git" ? dirname(common) : null; // a bare repo has no main checkout
	return main && { main, isMain: real(top) === real(main) };
}

if (sub === "candidates") {
	const listed = new Set(), running = [];
	for (let i = 0; i < args.length; i++) args[i] === "--listed" ? listed.add(real(args[++i]) ?? args[i]) : running.push(args[i]);
	const temp = [tmpdir(), "/tmp"].map(real).filter(Boolean);
	const seen = new Set(listed), items = [];
	const offer = (path, item) => { if (!seen.has(path)) { seen.add(path); items.push({ path, name: basename(path), ...item }); } };
	let error = null;
	const list = await runCommand(["kata", "projects", "list", "--json"], { timeout: 5_000 });
	let projects = [];
	try { projects = JSON.parse(list.out).projects.filter((p) => p.active !== false); } catch { error = list.err || `kata projects list exited ${list.code}`; }
	const found = await Promise.all(projects.map(async (p) => {
		const r = await runCommand(["kata", "projects", "show", p.name, "--json"], { timeout: 5_000 });
		let aliases = [];
		try { aliases = JSON.parse(r.out).aliases ?? []; } catch { return []; }
		const dirs = await Promise.all(aliases.map(async (a) => {
			const m = /^local:\/\/(\/.*)$/.exec(a.alias_identity ?? "");
			const dir = m && real(m[1]);
			if (!dir || temp.some((t) => dir === t || dir.startsWith(`${t}/`))) return null;
			const c = await checkout(dir);
			return c?.isMain ? real(c.main) : null;
		}));
		return dirs.filter(Boolean).map((path) => ({ path, project: p.name }));
	}));
	for (const { path, project } of found.flat().sort((a, b) => basename(a.path).localeCompare(basename(b.path)) || a.path.localeCompare(b.path)))
		offer(path, { group: "kata projects", detail: `${project} · ${path}` });
	for (const dir of running) {
		const c = await checkout(dir);
		if (c) offer(real(c.main), { group: "Loops running", detail: real(c.main) });
	}
	out({ items, error });
} else if (sub === "resolve") {
	const typed = (args[0] ?? "").trim().replace(/^~(?=\/|$)/, homedir());
	if (!isAbsolute(typed)) out({ error: `Type the full path of the project's checkout, not "${args[0] ?? ""}".` }, 1);
	if (!existsSync(typed)) out({ error: `${typed} doesn't exist.` }, 1);
	const c = await checkout(typed);
	if (!c) out({ error: `${typed} isn't in a git repository with a checkout.` }, 1);
	const path = real(c.main);
	out({ path, name: basename(path) });
} else if (sub === "setup") {
	const [dir, flag, check] = args;
	if (!dir || flag !== "--check" || !check?.trim()) out({ ok: false, error: "usage: roundhouse project setup <dir> --check <command>" }, 2);
	const status = async () => {
		const r = await runCommand(["git", "status", "--porcelain=v1", "--untracked-files=all"], { cwd: dir, timeout: 10_000 });
		return r.code ? null : new Set(r.out.split("\n").filter(Boolean).map((l) => l.slice(3)));
	};
	const before = await status();
	if (!before) out({ ok: false, wrote: [], output: "", error: `${dir} isn't a git checkout.` }, 1);
	const r = await runCommand([process.execPath, bin, "init", "--check", check.trim()], { cwd: dir, timeout: 60_000 });
	const after = (await status()) ?? new Set();
	const wrote = [...after].filter((f) => !before.has(f)).sort();
	out({ ok: !r.code, wrote, output: r.out, error: r.code ? r.err || r.out || `roundhouse init exited ${r.code}` : null }, r.code ? 1 : 0);
} else {
	console.error("usage: roundhouse project candidates [--listed DIR]... [DIR...] | resolve <path> | setup <dir> --check <command>");
	process.exit(2);
}
