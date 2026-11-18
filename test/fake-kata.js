#!/usr/bin/env bun
// A fake kata for the tower and plugin tests, enough for `roundhouse waiting`, `reply`, `project`, `init`,
// `--dry-run` and a loop with nothing to launch: its state is fake-kata.json in the nearest folder up from
// the working directory holding one (none: no issues), and every call is logged to fake-kata.log beside
// it. `ready` is the open issues with no `blocked` field.
// Control files are plain files whose presence alone turns a behaviour on (only fake-kata-projects.json is also read):
// - fail-kata, beside fake-kata.json: every call fails (exit 1), as kata does when its daemon can't be reached.
// - fail-label-rm, beside fake-kata.json: `label rm` fails (exit 1).
// - $HOME/fake-kata-projects.json: `projects list|show` list its { name: [aliases] }, a path
//   as a local:// alias, anything else (github.com/o/r) a git one; without it there are no projects.
// - $HOME/kata-init-gitignore: `init --project <name>`, which writes .kata.toml, also appends .kata/ to .gitignore.
// - $HOME/fail-kata-init: `init` fails (exit 1) and writes nothing.
// `ui <ref>` prints the web UI address it would open. Its argv, filters, output and not-found failure are
// test/fake-loop-kata.js's (kataArgs): a flag kata refuses exits 2, an unknown issue 4 (`show`, `comment` or
// `label rm` of an id fake-kata.json lacks: kata's not_found), JSON only with --json. A subcommand it doesn't fake exits 2.
// Run as a program (the plugin tests put a symlink to it on PATH: it imports that module beside it), or in-process:
// fakeKata(argv, { cwd, home }) answers one call as runCommand would ({ code, out, err }, out trimmed).
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { kataArgs, kataFilter, kataOut, notFound, ON_ISSUE } from "./fake-loop-kata.js";

export function fakeKata(argv, { cwd = process.cwd(), home = homedir() } = {}) {
	let dir = cwd, stdout = "";
	while (!existsSync(join(dir, "fake-kata.json")) && dirname(dir) !== dir) dir = dirname(dir);
	const file = join(dir, "fake-kata.json"), found = existsSync(file);
	if (found) appendFileSync(join(dir, "fake-kata.log"), `${argv.filter((x) => x !== "--json").join(" ")}\n`);
	const done = (code = 0, err = "") => ({ code, out: stdout.trim(), err, signal: null, timedOut: false });
	if (found && existsSync(join(dir, "fail-kata"))) return done(1, "kata: can't reach the kata daemon");
	const parsed = kataArgs(argv);
	if (parsed.code) return done(parsed.code, parsed.err);
	const { cmd, pos, flags, json } = parsed, opt = (f) => flags[f]?.at(-1);
	const s = found ? JSON.parse(readFileSync(file, "utf8")) : { issues: {} };
	const save = () => { writeFileSync(`${file}.tmp`, JSON.stringify(s)); renameSync(`${file}.tmp`, file); };
	const out = (v) => { stdout += kataOut(v, json); };
	const issue = s.issues[pos[0]], all = Object.values(s.issues);
	if (ON_ISSUE.has(cmd) && !issue) { const nf = notFound(json); return done(nf.code, nf.err); }
	switch (cmd) {
		case "whoami": out({ actor: "human" }); break;
		case "list": out({ issues: kataFilter(all, flags, { limit: 200 }) }); break;
		case "ready": out({ issues: kataFilter(all.filter((i) => !i.blocked), flags) }); break;
		case "show": out({ issue, labels: issue.labels.map((label) => ({ label })), comments: issue.comments }); break;
		case "comment": issue.comments.push({ author: "human", body: opt("-m") ?? opt("--body"), created_at: new Date().toISOString() }); save(); break;
		case "label rm":
			if (existsSync(join(dir, "fail-label-rm"))) return done(1, "kata: label rm failed");
			issue.labels = issue.labels.filter((l) => l !== pos[1]); save(); break;
		case "projects list": case "projects show": {
			const file = join(home, "fake-kata-projects.json");
			const known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
			const project = (name) => ({ uid: `uid-${name}`, name, metadata: {}, active: true });
			if (cmd === "projects list") out({ projects: Object.keys(known).map(project) });
			else out({ project: project(pos[0]), aliases: (known[pos[0]] ?? []).map((p) => p.startsWith("/") ? { alias_identity: `local://${p}`, alias_kind: "local" } : { alias_identity: p, alias_kind: "git" }) });
			break;
		}
		case "init":
			if (existsSync(join(home, "fail-kata-init"))) return done(1, "kata: init refused: no daemon");
			writeFileSync(join(cwd, ".kata.toml"), `[project]\nname = ${JSON.stringify(opt("--project"))}\n`);
			if (existsSync(join(home, "kata-init-gitignore"))) appendFileSync(join(cwd, ".gitignore"), ".kata/\n");
			break;
		case "ui": stdout += `web UI: http://kata.invalid/issues/${pos[0]}\n`; break;
		default: return done(2, `fake kata: ${argv.join(" ")}`);
	}
	return done();
}

if (import.meta.main) {
	let r;
	try { r = fakeKata(process.argv.slice(2)); } catch (e) { console.error(e.stack); process.exit(1); }
	if (r.out) console.log(r.out);
	if (r.err) process.stderr.write(r.err.endsWith("\n") ? r.err : `${r.err}\n`);
	process.exitCode = r.code; // not process.exit: that can cut off what's still going to a pipe
}
