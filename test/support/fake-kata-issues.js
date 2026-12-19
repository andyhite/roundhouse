// A fake `kata` for the issue commands `roundhouse issue …` runs (src/issues/issue.ts), over issues as `kata list` gives
// them (test/support/graph-fixture.js's): show, list, labels, comment, label, edit --blocked-by, meta set|unset with
// --if-match, whoami (you), and no Docbank. Its state is a JSON file beside it, so a test can read what was written or
// change an issue under a running view (a stale publication edit). Every write is appended to its `writes`. hold() keeps
// every `kata comment` waiting, before it reads the state, until release(): an answer that arrives late.
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SCRIPT = String.raw`#!${process.execPath}
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const file = process.env.FAKE_KATA_STATE;
if (process.argv[2] === "comment") while (existsSync(file + ".hold")) Bun.sleepSync(20);
const s = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(s));
const args = process.argv.slice(2).filter((a) => a !== "--json");
const out = (v) => { process.stdout.write(JSON.stringify(v)); process.exit(0); };
const fail = (code, msg) => { process.stderr.write(msg + "\n"); process.exit(code); };
const find = (id) => s.issues.find((i) => i.short_id === id) ?? fail(4, "issue " + id + " not found");
const flag = (name) => { const k = args.indexOf(name); return k < 0 ? null : args[k + 1]; };
const bump = (i) => { i.revision = (i.revision ?? 1) + 1; i.updated_at = new Date(Date.parse(i.updated_at ?? 0) + 60000).toISOString(); };
const [cmd, ...rest] = args;
if (cmd === "list") out(s.issues);
if (cmd === "labels") out({ labels: [...new Set(s.issues.flatMap((i) => i.labels ?? []))].map((label) => ({ label })) });
if (cmd === "docbank") fail(1, "docbank_not_configured");
if (cmd === "whoami") out({ actor: "you" });
if (cmd === "show") {
	const i = find(rest[0]);
	out({ issue: i, children: s.issues.filter((c) => c.parent?.short_id === i.short_id), labels: (i.labels ?? []).map((label) => ({ label })),
		comments: s.comments[i.short_id] ?? [],
		links: (i.blocked_by ?? []).map((b) => ({ type: "blocks", from: b, to: { short_id: i.short_id, project: i.project, qualified_id: i.qualified_id } })) });
}
if (cmd === "comment") {
	const i = find(rest[0]), reply = flag("--reply"), list = (s.comments[i.short_id] ??= []);
	const n = Object.values(s.comments).flat().length + 1;
	list.push({ uid: "u" + n, handle: "c:" + n, author: "you", created_at: new Date(1_800_000_000_000 + n * 1000).toISOString(), body: flag("-m"), ...(reply ? { reply_to_uid: reply, reply: list.find((c) => c.handle === reply) ?? null } : {}) });
	s.writes.push(["comment", i.short_id, flag("-m"), reply]); bump(i); save(); out({});
}
if (cmd === "label") {
	const [op, id, name] = rest, i = find(id);
	i.labels = op === "add" ? [...new Set([...(i.labels ?? []), name])] : (i.labels ?? []).filter((l) => l !== name);
	s.writes.push(["label", op, id, name]); bump(i); save(); out({});
}
if (cmd === "edit") {
	const i = find(rest[0]), add = flag("--blocked-by"), rm = flag("--remove-blocked-by");
	if (add) { const b = find(add); i.blocked_by = [...(i.blocked_by ?? []), { short_id: b.short_id, project: b.project, qualified_id: b.qualified_id, status: b.status }]; }
	if (rm) i.blocked_by = (i.blocked_by ?? []).filter((b) => b.short_id !== rm && b.qualified_id !== rm);
	s.writes.push(["edit", i.short_id, add ? "add" : "rm", add ?? rm]); bump(i); save(); out({});
}
if (cmd === "meta") {
	const [op, id, key, value] = rest, i = find(id), at = Number(flag("--if-match"));
	if (Number.isInteger(at) && at !== (i.revision ?? 1)) fail(6, "revision mismatch");
	i.metadata = { ...(i.metadata ?? {}) };
	if (op === "set") i.metadata[key] = value; else delete i.metadata[key];
	s.writes.push(["meta", op, id, key, op === "set" ? value : null]); bump(i); save(); out({ issue: i });
}
fail(2, "fake kata: no answer for " + args.join(" "));
`;

// Writes the fake as `kata` in bin (put it first on PATH) and its state; returns { env, read, change, hold, release }.
export function fakeKataIssues(bin, { open, closed }) {
	const state = join(bin, "kata-state.json");
	writeFileSync(state, JSON.stringify({ issues: [...open, ...closed].map((i) => ({ revision: 1, ...i })), comments: {}, writes: [] }));
	writeFileSync(join(bin, "kata"), SCRIPT);
	chmodSync(join(bin, "kata"), 0o755);
	const read = () => JSON.parse(readFileSync(state, "utf8"));
	return { env: { FAKE_KATA_STATE: state }, read, change: (fn) => { const s = read(); fn(s); writeFileSync(state, JSON.stringify(s)); },
		hold: () => writeFileSync(`${state}.hold`, ""), release: () => rmSync(`${state}.hold`) };
}
