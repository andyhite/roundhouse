#!/usr/bin/env bun
// A fake kata for the tower and plugin tests, enough for `roundhouse waiting`, `reply`, `project`, `init`,
// `--dry-run` and a loop with nothing to launch: its state is fake-kata.json in the nearest folder up from
// the working directory holding one (none: no issues), and every call is logged to fake-kata.log beside
// it. `ready` is the open issues without needs-human and no `blocked` field. While fail-label-rm exists
// there, `label rm` fails; while fail-kata exists there, every call fails as kata does when its daemon can't be
// reached. `projects list|show` read $HOME/fake-kata-projects.json, { name: [aliases] }:
// a path is a local:// alias, anything else (github.com/o/r) a git one. `init --project <name>` writes .kata.toml
// (and appends to .gitignore while $HOME/kata-init-gitignore exists), and fails while $HOME/fail-kata-init exists.
// `ui <ref>` prints the web UI address it would open.
// Run as a program (the plugin tests put it on PATH), or in-process: fakeKata(argv, { cwd, home }) answers one call
// as runCommand would ({ code, out, err }, out trimmed).
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function fakeKata(argv, { cwd = process.cwd(), home = homedir() } = {}) {
	let dir = cwd, stdout = "";
	while (!existsSync(join(dir, "fake-kata.json")) && dirname(dir) !== dir) dir = dirname(dir);
	const file = join(dir, "fake-kata.json"), found = existsSync(file);
	const a = argv.filter((x) => x !== "--json");
	if (found) appendFileSync(join(dir, "fake-kata.log"), `${a.join(" ")}\n`);
	const s = found ? JSON.parse(readFileSync(file, "utf8")) : { issues: {} };
	const save = () => { writeFileSync(`${file}.tmp`, JSON.stringify(s)); renameSync(`${file}.tmp`, file); };
	const out = (v) => { stdout += `${JSON.stringify(v)}\n`; };
	const done = (code = 0, err = "") => ({ code, out: stdout.trim(), err, signal: null, timedOut: false });
	if (found && existsSync(join(dir, "fail-kata"))) return done(1, "kata: can't reach the kata daemon");
	const issue = s.issues[a[0] === "label" ? a[2] : a[1]];
	switch (a[0]) {
		case "whoami": out({ actor: "human" }); break;
		case "list": out({ issues: Object.values(s.issues).filter((i) => i.status === "open" && (!a.includes("--label") || i.labels.includes(a[a.indexOf("--label") + 1]))) }); break;
		case "ready": out({ issues: Object.values(s.issues).filter((i) => i.status === "open" && !i.labels.includes("needs-human") && !i.blocked) }); break;
		case "show": out({ issue, labels: issue.labels.map((label) => ({ label })), comments: issue.comments }); break;
		case "comment": issue.comments.push({ author: "human", body: a[a.indexOf("-m") + 1], created_at: new Date().toISOString() }); save(); break;
		case "label":
			if (existsSync(join(dir, "fail-label-rm"))) return done(1, "kata: label rm failed");
			issue.labels = issue.labels.filter((l) => l !== a[3]); save(); break;
		case "projects": {
			const file = join(home, "fake-kata-projects.json");
			const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
			const project = (name) => ({ uid: `uid-${name}`, name, metadata: {}, active: true });
			if (a[1] === "list") out({ projects: Object.keys(all).map(project) });
			else out({ project: project(a[2]), aliases: (all[a[2]] ?? []).map((p) => p.startsWith("/") ? { alias_identity: `local://${p}`, alias_kind: "local" } : { alias_identity: p, alias_kind: "git" }) });
			break;
		}
		case "init":
			if (existsSync(join(home, "fail-kata-init"))) return done(1, "kata: init refused: no daemon");
			writeFileSync(join(cwd, ".kata.toml"), `[project]\nname = ${JSON.stringify(a[a.indexOf("--project") + 1])}\n`);
			if (existsSync(join(home, "kata-init-gitignore"))) appendFileSync(join(cwd, ".gitignore"), ".kata/\n");
			break;
		case "ui": stdout += `web UI: http://kata.invalid/issues/${a[1]}\n`; break;
		default: return done(2, `fake kata: ${a.join(" ")}`);
	}
	return done();
}

if (import.meta.main) {
	let r;
	try { r = fakeKata(process.argv.slice(2)); } catch (e) { console.error(e.stack); process.exit(1); }
	if (r.out) console.log(r.out);
	if (r.err) console.error(r.err);
	process.exitCode = r.code; // not process.exit: that can cut off what's still going to a pipe
}
