// roundhouse project candidates|resolve|setup: what the Tern block roundhouse.loops runs to add and set
// up the projects it lists. The list itself is the plugin's (tern.kv); this keeps no state.
// - candidates [--listed DIR]... [DIR...]: JSON { items: [{ path, name, group, detail }], error } for the
//   Add project picker: each kata project's checkouts on this machine (the `aliases` of `kata projects
//   show <name> --json` that exist and are a repo's main checkout, so no worktrees, missing or temp
//   folders), then the DIRs, repos where a loop was found running. kata knows a repo with a remote by
//   that remote (a git alias such as github.com/owner/repo), not its folder: those are the main
//   checkouts beside any folder it or the block knows (one level under their parents) with a remote of
//   that name. Listed repos are left out, each repo is offered once. `error` says why kata's projects
//   couldn't be read (the DIRs are still offered).
// - resolve PATH: JSON { path, name } for the main checkout of the repo PATH sits in (~ expands);
//   exit 1 with why not.
// - setup DIR --check CMD: runs `roundhouse init --check CMD` in DIR and prints JSON { ok, wrote, output,
//   error }: wrote lists the files init added or changed in the checkout (git status before and after),
//   output is init's report, error its failure (exit 1).
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { runCommand } from "./command.js";
import { homePath } from "./core.js";

const bin = join(import.meta.dir, "../bin/roundhouse");
const [sub, ...args] = process.argv.slice(3);
const out = (v, code = 0) => { console.log(JSON.stringify(v)); process.exit(code); };
const real = (p) => { try { return realpathSync(p); } catch { return null; } };

// The kata and git commands' deadlines; tests stretch them (ROUNDHOUSE_DEADLINE_SCALE, as for the tower's reads) so a
// loaded machine, slow to start even the fake kata, can't turn a healthy read into a failure (roundhouse#n56t).
const ms = (n) => n * (Number(process.env.ROUNDHOUSE_DEADLINE_SCALE) || 1);

// The main checkout of the repo `dir` sits in, and whether `dir` is that checkout itself; null if none.
async function checkout(dir) {
	const r = await runCommand(["git", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: dir, timeout: ms(3_000) });
	if (r.code) return null;
	const [top, common] = r.out.split("\n");
	const main = basename(common) === ".git" ? dirname(common) : null; // a bare repo has no main checkout
	return main && { main, isMain: real(top) === real(main) };
}

// A remote URL as kata names a repo: github.com/owner/repo for git@github.com:owner/repo.git, https://… or ssh://….
const remoteId = (url) => url.trim().toLowerCase().replace(/^[a-z+]+:\/\//, "").replace(/^[^@/]+@/, "").replace(/^([^/:]+):/, "$1/").replace(/\.git$/, "").replace(/\/+$/, "");

// The main checkouts one level under `parents`, by the remoteId of each of their remotes.
// ponytail: one level only; a checkout nested deeper is added with Other folder….
async function byRemote(parents) {
	const found = new Map();
	const dirs = [...parents].flatMap((parent) => {
		try { return readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => join(parent, e.name)); } catch { return []; }
	});
	await Promise.all(dirs.map(async (dir) => {
		const c = await checkout(dir);
		if (!c?.isMain) return;
		const r = await runCommand(["git", "config", "--get-regexp", "^remote\\..*\\.url$"], { cwd: dir, timeout: ms(3_000) });
		for (const url of r.out.split("\n").map((l) => l.split(" ")[1]).filter(Boolean)) {
			const id = remoteId(url);
			found.set(id, [...(found.get(id) ?? []), real(c.main)]);
		}
	}));
	return found;
}

if (sub === "candidates") {
	const listed = new Set(), running = [];
	for (let i = 0; i < args.length; i++) args[i] === "--listed" ? listed.add(real(args[++i]) ?? args[i]) : running.push(args[i]);
	const temp = [tmpdir(), "/tmp"].map(real).filter(Boolean);
	const inTemp = (dir) => temp.some((t) => dir === t || dir.startsWith(`${t}/`));
	const seen = new Set(listed), items = [];
	const offer = (path, item) => { if (!seen.has(path)) { seen.add(path); items.push({ path, name: basename(path), ...item }); } };
	let error = null;
	const list = await runCommand(["kata", "projects", "list", "--json"], { timeout: ms(5_000) });
	let projects = [];
	try { projects = JSON.parse(list.out).projects.filter((p) => p.active !== false); } catch { error = list.err || `kata projects list exited ${list.code}`; }
	const shown = await Promise.all(projects.map(async (p) => {
		const r = await runCommand(["kata", "projects", "show", p.name, "--json"], { timeout: ms(5_000) });
		try { return { name: p.name, aliases: JSON.parse(r.out).aliases ?? [] }; } catch { return { name: p.name, aliases: [] }; }
	}));
	const local = (a) => /^local:\/\/(\/.*)$/.exec(a.alias_identity ?? "")?.[1];
	const found = await Promise.all(shown.map(async ({ name, aliases }) => {
		const dirs = await Promise.all(aliases.map(local).filter(Boolean).map(async (p) => {
			const dir = real(p);
			if (!dir || inTemp(dir)) return null;
			const c = await checkout(dir);
			return c?.isMain ? real(c.main) : null;
		}));
		return dirs.filter(Boolean).map((path) => ({ path, project: name }));
	}));
	// Parents of folders that are gone count too: a repo kata knew by folder before it moved is often beside it.
	const remotes = shown.flatMap(({ name, aliases }) => aliases.filter((a) => a.alias_kind === "git").map((a) => ({ name, id: remoteId(a.alias_identity ?? "") })));
	if (remotes.length) {
		const known = [...shown.flatMap(({ aliases }) => aliases.map(local).filter(Boolean)), ...listed, ...running];
		const checkouts = await byRemote(new Set(known.map((d) => real(dirname(d))).filter((d) => d && !inTemp(d))));
		found.push(remotes.flatMap(({ name, id }) => (checkouts.get(id) ?? []).map((path) => ({ path, project: name }))));
	}
	for (const { path, project } of found.flat().sort((a, b) => basename(a.path).localeCompare(basename(b.path)) || a.path.localeCompare(b.path)))
		offer(path, { group: "kata projects", detail: `${project} · ${homePath(path)}` });
	for (const dir of running) {
		const c = await checkout(dir);
		if (c) offer(real(c.main), { group: "Loops running", detail: homePath(real(c.main)) });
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
	// Each changed path's status and content, so a file init changes again while already dirty still counts.
	// -z keeps the first entry's leading space (a trimmed ` M .gitignore` read as `gitignore`) and leaves paths unquoted.
	// Not Bun.spawnSync: under load it can return exit 0 with no output, which reads as a clean checkout
	// (roundhouse#3rn5). Not runCommand either: it trims, and the first entry's leading space is its status.
	const status = async () => {
		let p, text;
		try {
			p = Bun.spawn(["git", "status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: dir, timeout: 10_000, stdout: "pipe", stderr: "ignore" });
			text = await new Response(p.stdout).text();
		} catch { return null; } // a missing dir
		if ((await p.exited) !== 0) return null; // a timeout's kill too
		const files = new Map(), entries = text.split("\0");
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			if (!e) continue;
			let body = null;
			try { body = Bun.hash(readFileSync(join(dir, e.slice(3)))); } catch {} // deleted, or a submodule's folder
			files.set(e.slice(3), `${e.slice(0, 2)} ${body}`);
			if (e[0] === "R" || e[0] === "C") i++; // the rename's source path follows
		}
		return files;
	};
	const before = await status();
	if (!before) out({ ok: false, wrote: [], output: "", error: `${dir} isn't a git checkout.` }, 1);
	const r = await runCommand([process.execPath, bin, "init", "--check", check.trim()], { cwd: dir, timeout: 60_000 });
	const after = (await status()) ?? new Map();
	const wrote = [...after.keys()].filter((f) => before.get(f) !== after.get(f)).sort();
	out({ ok: !r.code, wrote, output: r.out, error: r.code ? r.err || r.out || `roundhouse init exited ${r.code}` : null }, r.code ? 1 : 0);
} else {
	console.error("usage: roundhouse project candidates [--listed DIR]... [DIR...] | resolve <path> | setup <dir> --check <command>");
	process.exit(2);
}
