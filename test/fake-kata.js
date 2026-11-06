#!/usr/bin/env bun
// A fake kata for the tower and plugin tests, enough for `build-loop waiting` and `reply`: its state is
// fake-kata.json in the nearest folder up from the working directory holding one (none: no issues), and
// every call is logged to fake-kata.log beside it. While fail-label-rm exists there, `label rm` fails.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

let dir = process.cwd();
while (!existsSync(join(dir, "fake-kata.json")) && dirname(dir) !== dir) dir = dirname(dir);
const file = join(dir, "fake-kata.json"), found = existsSync(file);
const a = process.argv.slice(2).filter((x) => x !== "--json");
if (found) appendFileSync(join(dir, "fake-kata.log"), `${a.join(" ")}\n`);
const s = found ? JSON.parse(readFileSync(file, "utf8")) : { issues: {} };
const save = () => { writeFileSync(`${file}.tmp`, JSON.stringify(s)); renameSync(`${file}.tmp`, file); };
const out = (v) => console.log(JSON.stringify(v));
const issue = s.issues[a[0] === "label" ? a[2] : a[1]];
switch (a[0]) {
	case "whoami": out({ actor: "human" }); break;
	case "list": out({ issues: Object.values(s.issues).filter((i) => i.status === "open" && i.labels.includes(a[a.indexOf("--label") + 1])) }); break;
	case "show": out({ issue, labels: issue.labels.map((label) => ({ label })), comments: issue.comments }); break;
	case "comment": issue.comments.push({ author: "human", body: a[a.indexOf("-m") + 1], created_at: new Date().toISOString() }); save(); break;
	case "label":
		if (existsSync(join(dir, "fail-label-rm"))) { console.error("kata: label rm failed"); process.exit(1); }
		issue.labels = issue.labels.filter((l) => l !== a[3]); save(); break;
	default: console.error(`fake kata: ${a.join(" ")}`); process.exit(2);
}
