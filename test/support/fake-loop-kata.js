#!/usr/bin/env bun
// The loop fixture's fake kata (test/support/loop-fixture.js): the fake `kata` command on a fixture's PATH runs it, and
// so does the in-process harness (test/support/loop-harness.js), on the same files. State is in $FAKE_DIR/kata.json and
// every call is logged to kata.log. While hold-claim exists a claim blocks (and writes claim-started), so a test
// can stop the loop mid-claim; while hold-show-<id> exists a show of <id> blocks, and while fail-show-<id> exists it
// fails (exit 4, not found: no in-call retries; its stderr the file's text, if any). hold-comment-<id> blocks a comment on <id> the same way (writing
// comment-started first); fail-comment-<id>, fail-meta-<id> and fail-close-<id> fail a comment, meta write or close of <id> (exit 1), fail-meta-<id>-<key> one of that key; fail-list fails `list` and fail-projects `projects show`;
// docbank-off and fail-docbank make `docbank attachments add` answer as a kata with no Docbank, or whose upload fails (see its case). Calls run one at a time under
// kata.json.lock (taken after the holds): the loop and a test's own `kata` call write concurrently, and an
// unlocked load → save would drop the other's change. While hold-lock exists a call that holds the lock blocks
// between its load and its save (and writes lock-held first), so a test can keep the lock held. The lock is a
// directory holding its holder's pid, taken from that holder only once it is dead (a killed `kata`), never by age:
// a holder starved on a loaded machine outlives any wall-clock window. kataCall(argv, env) → { code, out, err }.
// A hold that stays (a failed test left its file) ends the call after patient(30 s) with an error naming the file.
// withKata(dir, fn) is the same lock and save for a test's own synchronous edit (setKata): fn(state) mutates it.
// Both fakes (kataCall above, fakeKata below) parse their argv with kataArgs, which refuses what the real kata refuses:
// a flag its subcommand doesn't take exits 2, an unknown issue exits 4 (kata's not_found JSON on stderr with --json),
// and output is JSON only with --json (kataOut: text otherwise, which a caller's JSON.parse rejects as kata's would).
// Run as a program, the file is fakeKata's `kata` (the end of the file).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { patient } from "./patience.js";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// kata's own flags (`kata <subcommand> --help`): true takes a value, false is a switch. GLOBAL go with every subcommand.
const GLOBAL = { "--json": false, "--as": true, "--agent": false, "--format": true, "--project": true, "--workspace": true, "--teammate": true, "--daemon": true, "--quiet": false, "-q": false };
const FLAGS = {
	whoami: {},
	list: { "--all": false, "--cursor": true, "--include-total": false, "--label": true, "--limit": true, "--max-priority": true, "--meta": true, "--no-label": true, "--owner": true, "--priority": true, "--priority-unset": false, "--sort": true, "--status": true, "--unowned": false },
	ready: { "--all": false, "--label": true, "--limit": true, "--no-label": true, "--owner": true, "--unowned": false },
	search: { "--cursor": true, "--hybrid": false, "--include-deleted": false, "--label": true, "--lexical": false, "--limit": true, "--no-label": true, "--semantic": false, "--status": true },
	show: { "--inbound": true, "--kind": true, "--planning-dates": false, "--render": false, "--since": true, "--thread": true },
	comment: { "-m": true, "--body": true, "--body-file": true, "--body-stdin": false, "--confirm": true, "--force": false, "--idempotency-key": true, "--refute": true, "--reply": true, "--supersede": true },
	create: { "--blocked-by": true, "--blocks": true, "--body": true, "--body-file": true, "--body-stdin": false, "--force-new": false, "--idempotency-key": true, "--label": true, "--meta": true, "--owner": true, "--parent": true, "--priority": true, "--related": true },
	edit: { "--blocked-by": true, "--blocks": true, "--body": true, "--comment": true, "--owner": true, "--parent": true, "--priority": true, "--related": true, "--remove-blocked-by": true, "--remove-blocks": true, "--remove-parent": true, "--remove-related": true, "--title": true },
	close: { "--audit-no-change": false, "--comment": true, "--commit": true, "--done": false, "--dry": false, "--duplicate-of": true, "--evidence": true, "--idempotency-key": true, "--if-match": true, "-m": true, "--message": true, "--pr": true, "--reason": true, "--reviewed": true, "--superseded-by": true, "--test": true, "--wontfix": false },
	reopen: { "--comment": true },
	claim: { "--comment": true, "--force": false, "--if-unowned": false, "--ttl": true },
	unassign: { "--comment": true, "--expect-owner": true },
	"label add": { "--comment": true },
	"label rm": { "--comment": true },
	"meta set": { "--if-absent": false, "--if-match": true, "--if-value": true, "--json-value": false },
	"meta unset": { "--if-match": true, "--if-value": true, "--json-value": false },
	"projects list": {},
	"projects show": {},
	"projects create": {},
	init: { "--agent-hooks": true, "--contract-only": false, "--reassign": false, "--replace": false, "--with-agent-hooks": true, "--with-agents": false, "--with-codex-hooks": false, "--with-hooks": false },
	"docbank attachments add": { "--reuse-existing": false },
	"docbank attachments link": { "--reuse-existing": false },
	"docbank attachments ls": {},
	ui: {},
};
// The subcommands that act on an issue (their first argument): an unknown one is kata's not_found, exit 4.
export const ON_ISSUE = new Set(["show", "comment", "edit", "close", "reopen", "claim", "unassign", "label add", "label rm", "meta set", "meta unset", "docbank attachments add", "docbank attachments ls"]);

// argv → { cmd ("label add" for a two-word one), pos (its arguments), flags ({ flag: [values] }, a switch's value
// true), json, role (--as) } or, for what the real kata refuses, { code: 2, err }. Flags go anywhere, --flag=value
// too; a value flag takes the next word whatever it is; after `--` everything is an argument.
export function kataArgs(argv) {
	const pos = [], flags = {};
	let cmd = null, rest = false;
	const refuse = (why) => ({ code: 2, err: `kata: ${why}\n` });
	for (let k = 0; k < argv.length; k++) {
		const x = argv[k];
		if (rest || !x.startsWith("-") || x === "-") {
			if (cmd !== null) pos.push(x);
			else if (x in FLAGS) cmd = x;
			else if (["label", "meta", "projects"].includes(x) && `${x} ${argv[k + 1]}` in FLAGS) cmd = `${x} ${argv[++k]}`;
			else if (x === "docbank" && argv[k + 1] === "attachments" && `docbank attachments ${argv[k + 2]}` in FLAGS) { cmd = `docbank attachments ${argv[k + 2]}`; k += 2; }
			else return refuse(`unknown command "${x}"`);
			continue;
		}
		if (x === "--") { rest = true; continue; }
		const eq = x.indexOf("="), name = eq > 0 ? x.slice(0, eq) : x, spec = { ...GLOBAL, ...FLAGS[cmd] };
		if (!(name in spec)) return refuse(`unknown flag: ${name}`);
		let value = true;
		if (spec[name]) {
			if (eq > 0) value = x.slice(eq + 1);
			else if (k + 1 < argv.length) value = argv[++k];
			else return refuse(`flag needs an argument: ${name}`);
		} else if (eq > 0) return refuse(`flag ${name} takes no value`);
		(flags[name] ??= []).push(value);
	}
	if (cmd === null) return refuse("no command");
	if (ON_ISSUE.has(cmd) && !pos.length) return refuse(`${cmd} needs an issue`);
	return { cmd, pos, flags, json: "--json" in flags, role: flags["--as"]?.at(-1) ?? null };
}
// kata's not-found failure for an issue
export const notFound = (json) => ({ code: 4, out: "", err: json ? `${JSON.stringify({ error: { kind: "not_found", code: "issue_not_found", message: "issue not found", exit_code: 4 } })}\n` : "kata: issue not found\n" });
// kata close's refusals (`kata close --help`, v0.24): its message (-m) must be at least 40 characters for done and
// audit-no-change, 20 for duplicate and superseded, 60 for wontfix (no reason: done's), and an issue with an open child
// stays open. → { reason } to close with, or { code, err } the refusal (exit 3, kata's validation JSON with --json).
const CLOSE_MIN = { done: 40, "audit-no-change": 40, duplicate: 20, superseded: 20, wontfix: 60 };
export function closeCheck(flags, children, json) {
	const reason = flags["--reason"]?.at(-1) ?? (["--wontfix", "--duplicate-of", "--superseded-by", "--audit-no-change"].map((f) => f in flags && f.slice(2).replace(/-of$|-by$/, "")).find(Boolean) || "done");
	const why = (code, message) => ({ code: 3, out: "", err: json ? `${JSON.stringify({ error: { kind: "validation", code, message, exit_code: 3 } })}\n` : `kata: ${message}\n` });
	if (!(reason in CLOSE_MIN)) return why("invalid_reason", `unknown close reason ${reason}`);
	const message = (flags["-m"] ?? flags["--message"])?.at(-1) ?? "";
	if (message.trim().length < CLOSE_MIN[reason]) return why("close_message_too_short", `close message must be at least ${CLOSE_MIN[reason]} characters for ${reason} (got ${message.trim().length})`);
	const open = children.filter((c) => c.status !== "closed");
	if (open.length) return why("open_children", `cannot close: ${open.length} open child issue(s): ${open.map((c) => c.short_id).join(", ")}`);
	return { reason };
}
// What a call prints: v as JSON with --json, else a text line per issue, result or project (never JSON).
export function kataOut(v, json) {
	if (json) return `${JSON.stringify(v)}\n`;
	const rows = Array.isArray(v) ? v : v.issues ?? v.results?.map((r) => r.issue) ?? v.projects ?? [v.issue ?? v.project ?? v];
	return rows.map((x) => `○ ${[x.short_id ?? x.name ?? `actor=${x.actor}`, x.title].filter(Boolean).join("  ")}\n`).join("");
}
// list/ready/search's filters: --label (repeatable or comma-separated, all of them), --no-label (none of them),
// --meta (key or key=value, all of them), --owner, --unowned, --status (open|closed|all; `status` when not given) and
// --limit (0: no limit; `limit` when not given).
export function kataFilter(issues, flags, { status = "open", limit = 0 } = {}) {
	const words = (f) => (flags[f] ?? []).flatMap((v) => v.split(","));
	const want = words("--label"), not = words("--no-label"), owner = flags["--owner"]?.at(-1), st = flags["--status"]?.at(-1) ?? status;
	const metas = (flags["--meta"] ?? []).map((m) => (m.includes("=") ? [m.slice(0, m.indexOf("=")), m.slice(m.indexOf("=") + 1)] : [m, null]));
	const n = Number(flags["--limit"]?.at(-1) ?? limit);
	const kept = issues.filter((x) => (st === "all" || x.status === st) && want.every((l) => x.labels.includes(l)) && !not.some((l) => x.labels.includes(l))
		&& metas.every(([k, v]) => x.metadata?.[k] !== undefined && (v === null || String(x.metadata[k]) === v))
		&& (owner === undefined || x.owner === owner) && (!("--unowned" in flags) || !x.owner));
	return n > 0 ? kept.slice(0, n) : kept;
}
// kata meta set's conditions (--if-absent: the key has no value; --if-value v: it has v), on metadata: the conflict
// kata answers when one fails (exit 5, metadata_guard_failed), else null.
export function metaGuard(metadata, key, flags) {
	const cur = metadata?.[key], v = flags["--if-value"]?.at(-1);
	if (("--if-absent" in flags && cur !== undefined) || (v !== undefined && (cur === undefined || String(cur) !== v)))
		return { code: 5, out: "", err: `${JSON.stringify({ error: { kind: "conflict", code: "metadata_guard_failed", message: `metadata_guard_failed: metadata guard failed for key "${key}"`, exit_code: 5 } })}\n` };
	return null;
}
// Through a temp file and a rename, so a reader never sees a truncated kata.json.
const kataSave = (file, s) => {
	const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
	writeFileSync(tmp, JSON.stringify(s));
	renameSync(tmp, file);
};

// One try at the lock: a temp directory holding this process's pid, renamed into place (a rename fails while the
// lock exists and holds its pid), so the lock never exists without its holder's pid. Throws once the fixture is gone.
// ponytail: two waiters that both find the holder dead can both remove the lock, the second removing the first's
// fresh one; holders only die when a test kills a `kata`, so a pid check per steal is all this does.
function tryLock(lock) {
	const tmp = `${lock}.${process.pid}.${Math.random().toString(36).slice(2)}`;
	mkdirSync(tmp);
	writeFileSync(`${tmp}/pid`, String(process.pid));
	try { renameSync(tmp, lock); return true; } catch { rmSync(tmp, { recursive: true, force: true }); }
	try { process.kill(Number(readFileSync(`${lock}/pid`, "utf8")), 0); } catch (e) { if (e.code === "ESRCH") unlock(lock); }
	return false;
}
// Renamed away before it is emptied: a rename replaces an empty directory, so a lock removed in place (its pid
// first, then the directory) could be taken by a waiter in between and then removed with the waiter's pid inside.
function unlock(lock) {
	const gone = `${lock}.${process.pid}.${Math.random().toString(36).slice(2)}`;
	try { renameSync(lock, gone); } catch { return; }
	rmSync(gone, { recursive: true, force: true });
}

export function withKata(dir, fn) {
	const file = `${dir}/kata.json`, lock = `${file}.lock`;
	for (;;) {
		try { if (tryLock(lock)) break; } catch { if (!existsSync(dir)) throw new Error(`${dir} is gone`); } // held, unless cleanup removed the fixture
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
	}
	try { const s = JSON.parse(readFileSync(file, "utf8")); fn(s); kataSave(file, s); } finally { unlock(lock); }
}
// A hold file is a test's way to stop a call; one a failed test left behind must not hang the call until the test's
// timeout with nothing saying why. Waits while `file` exists, up to patient(30 s) (env.FAKE_HOLD_MS for a test of
// this); the error to return once it stays, else null.
const held = async (file, env) => {
	const end = Date.now() + (env.FAKE_HOLD_MS ? Number(env.FAKE_HOLD_MS) : patient(30_000));
	while (existsSync(file)) {
		if (Date.now() > end) return { code: 1, out: "", err: `kata: held on ${file}, which was never removed\n` };
		await Bun.sleep(50);
	}
	return null;
};
export async function kataCall(argv, env) {
	const dir = env.FAKE_DIR, file = `${dir}/kata.json`;
	appendFileSync(`${dir}/kata.log`, `${argv.join(" ")}\n`);
	const parsed = kataArgs(argv);
	if (parsed.code) return { code: parsed.code, out: "", err: parsed.err };
	const { cmd, pos, flags, json, role } = parsed, id = pos[0], opt = (f) => flags[f]?.at(-1);
	const load = () => JSON.parse(readFileSync(file, "utf8"));
	const save = (s) => kataSave(file, s);
	let out = "", err = "";
	const print = (v) => { out += kataOut(v, json); };
	if (cmd === "show") { const e = await held(`${dir}/hold-show-${id}`, env); if (e) return e; }
	if (cmd === "show" && existsSync(`${dir}/fail-show-${id}`)) return { code: 4, out, err: readFileSync(`${dir}/fail-show-${id}`, "utf8") || "show failed\n" };
	if (cmd === "list" && existsSync(`${dir}/fail-list`)) return { code: 1, out, err: "list failed\n" };
	if (cmd === "comment") {
		if (existsSync(`${dir}/hold-comment-${id}`)) appendFileSync(`${dir}/comment-started`, `${id}\n`);
		const e = await held(`${dir}/hold-comment-${id}`, env);
		if (e) return e;
	}
	const verb = cmd.split(" ")[0];
	if ((verb === "comment" || verb === "meta" || verb === "close") && (existsSync(`${dir}/fail-${verb}-${id}`) || (verb === "meta" && existsSync(`${dir}/fail-meta-${id}-${pos[1]}`)))) return { code: 1, out, err: `${verb} failed\n` };
	if (cmd === "claim" && existsSync(`${dir}/hold-claim`)) {
		appendFileSync(`${dir}/claim-started`, `${id}\n`);
		const e = await held(`${dir}/hold-claim`, env);
		if (e) return e;
	}
	const lock = `${file}.lock`;
	for (;;) {
		try { if (tryLock(lock)) break; } catch { if (!existsSync(dir)) return { code: 1, out, err }; } // cleanup removed the fixture: never spin on it
		await Bun.sleep(5);
	}
	try {
		const s = load(), i = s.issues[id], all = Object.values(s.issues);
		if (existsSync(`${dir}/hold-lock`)) {
			appendFileSync(`${dir}/lock-held`, `${argv.join(" ")}\n`);
			const e = await held(`${dir}/hold-lock`, env);
			if (e) return e;
		}
		if (ON_ISSUE.has(cmd) && !i) return notFound(json);
		const author = role ?? env.KATA_AUTHOR ?? "human";
		switch (cmd) {
			// ready: open issues nothing open blocks
			case "ready": print({ issues: kataFilter(all.filter((x) => !all.some((o) => o.status === "open" && o.blocks?.some((b) => b.short_id === x.short_id))), flags) }); break;
			// list: an issue's author defaults to human (whoami), as real kata always names one
			case "list": print({ issues: kataFilter(all, flags, { limit: 200 }).map((x) => ({ author: "human", ...x })) }); break;
			// search: the issues the filters keep, whatever the query (the tests pick the candidates)
			case "search": print({ results: kataFilter(all, flags, { status: "all", limit: 20 }).map((issue) => ({ issue, score: 1 })) }); break;
			// edit: --priority, --related (symmetric), and --title and --body (a landing's check of the issues tied to it; intake's
			// import), which advance content_revision as kata's do
			case "edit":
				if ("--priority" in flags) i.priority = Number(opt("--priority"));
				if ("--title" in flags) i.title = opt("--title");
				if ("--body" in flags) i.body = opt("--body");
				if ("--title" in flags || "--body" in flags) i.content_revision = (i.content_revision ?? 1) + 1;
				if ("--related" in flags) {
					const o = opt("--related");
					i.related = [...new Set([...(i.related ?? []), o])];
					s.issues[o].related = [...new Set([...(s.issues[o].related ?? []), id])];
				}
				save(s);
				break;
			case "whoami": print({ actor: "human" }); break;
			// show: children are the issue's own list if it has one, else the issues whose parent it is; links as real kata
			// gives them (parent: child → parent, blocks: blocker → blocked, related: either way) from parent, blocks and related.
			case "show": {
				const link = (type, from, to) => ({ type, from: { short_id: from }, to: { short_id: to } });
				const links = [
					...(i.parent ? [link("parent", id, i.parent)] : []), ...all.filter((o) => o.parent === id).map((o) => link("parent", o.short_id, id)),
					...(i.blocks ?? []).map((b) => link("blocks", id, b.short_id)), ...all.filter((o) => o.blocks?.some((b) => b.short_id === id)).map((o) => link("blocks", o.short_id, id)),
					...(i.related ?? []).map((r) => link("related", id, r)),
				];
				print({ issue: i, labels: i.labels.map((label) => ({ label, author: i.labelBy?.[label] ?? null })), children: i.children ?? all.filter((o) => o.parent === id), links, comments: i.comments ?? [] }); break;
			}
			case "comment": i.comments = [...(i.comments ?? []), { author: env.KATA_AUTHOR ?? "human", body: opt("-m") ?? opt("--body"), created_at: "2026-01-03T00:00:00Z" }]; save(s); break;
			// create: real kata refuses a title like an existing issue's, closed ones included, unless --force-new; here
			// "like" is the same words but the last (the repair issues' SHA). A source mirror (--label source, roundhouse
			// sync's), a child (--parent, as you plan a mirror) or a task's issue (--meta task.name=…, or task.failure=… for a
			// failed run's) is filed for real, an
			// idempotency key returning the issue it filed; any other create only answers fix1.
			case "create": {
				const stem = (t) => t.split(" ").slice(0, -1).join(" ");
				const dup = !("--force-new" in flags) && all.find((x) => stem(x.title) === stem(id));
				if (dup) return { code: 5, out, err: JSON.stringify({ error: { kind: "conflict", code: "duplicate_candidates", data: { candidates: [{ short_id: dup.short_id, title: dup.title }] } } }) };
				const labels = (flags["--label"] ?? []).flatMap((v) => v.split(","));
				if (!labels.includes("source") && !("--parent" in flags) && !(flags["--meta"] ?? []).some((m) => m.startsWith("task.name=") || m.startsWith("task.failure="))) { print({ issue: { short_id: "fix1" } }); break; }
				const key = opt("--idempotency-key"), had = key && all.find((x) => x.idempotency === key);
				if (had) { print({ issue: had }); break; }
				const issue = { short_id: `s${all.length + 1}`, title: id, author, body: opt("--body") ?? "", status: "open", labels, labelBy: Object.fromEntries(labels.map((l) => [l, author])), owner: null,
					priority: opt("--priority") === "none" ? null : Number(opt("--priority") ?? 2), created_at: "2026-01-03T00:00:00Z", idempotency: key ?? null,
					metadata: Object.fromEntries((flags["--meta"] ?? []).map((m) => [m.slice(0, m.indexOf("=")), m.slice(m.indexOf("=") + 1)])), ...("--parent" in flags ? { parent: opt("--parent") } : {}) };
				s.issues[issue.short_id] = issue;
				save(s);
				print({ issue });
				break;
			}
			case "reopen": i.status = "open"; save(s); break;
			case "close": {
				const c = closeCheck(flags, i.children ?? all.filter((o) => o.parent === id), json);
				if (c.code) return c;
				i.status = "closed"; i.closed_reason = c.reason; save(s); break;
			}
			case "claim": // another's claim always refuses; --if-unowned refuses one's own too
				if (i.owner && ("--if-unowned" in flags || i.owner !== role)) return { code: 5, out, err: "already owned\n" };
				i.owner = role; save(s);
				break;
			case "unassign":
				if (i.owner !== opt("--expect-owner")) return { code: 4, out, err };
				i.owner = null; save(s);
				break;
			case "label add": case "label rm":
				if (cmd === "label rm" && existsSync(`${dir}/fail-label-rm`)) return { code: 1, out, err: "label rm failed\n" };
				if (cmd === "label add") { i.labels = [...new Set([...i.labels, pos[1]])]; i.labelBy = { ...i.labelBy, [pos[1]]: author }; }
				else { i.labels = i.labels.filter((l) => l !== pos[1]); delete i.labelBy?.[pos[1]]; }
				if ("--comment" in flags) i.comments = [...(i.comments ?? []), { author, body: opt("--comment"), created_at: "2026-01-03T00:00:00Z" }];
				save(s);
				break;
			case "meta set": { const g = metaGuard(i.metadata, pos[1], flags); if (g) return g; i.metadata[pos[1]] = pos[2]; save(s); break; }
			case "meta unset": delete i.metadata[pos[1]]; save(s); break;
			// docbank attachments add <issue> <file>... [--reuse-existing], as kata's daemon answers it: each file becomes an
			// attachment.<id> reference on the issue ({name, media_type, size, docbank_version}, a digest of the bytes standing for
			// Docbank's version of them; ids att0001, att0002, …), and prints { results: [{ file, attachment_id }] }.
			// --reuse-existing hands back the smallest id already naming that file's name and version. A file that can't be read
			// ends the call there with its error (exit 3); the ones before it stay attached. docbank-off, in the fake's
			// directory: the daemon has no Docbank (its stdout results carry the error, stderr the docbank_not_configured JSON, exit 1);
			// fail-docbank: the upload fails with nothing attached (exit 1).
			case "docbank attachments add": {
				const files = pos.slice(1), fail = (code, error, results) => ({ code, out: `${JSON.stringify({ kata_api_version: 1, results })}\n`, err: `${JSON.stringify({ error })}\n` });
				if (existsSync(`${dir}/docbank-off`)) return fail(1, { kind: "internal", code: "docbank_not_configured", message: "docbank not configured", exit_code: 1 }, files.map((file) => ({ file, attachment_id: "", error: "docbank not configured" })));
				if (existsSync(`${dir}/fail-docbank`)) return fail(1, { kind: "internal", message: "docbank: connection refused", exit_code: 1 }, files.map((file) => ({ file, attachment_id: "", error: "docbank: connection refused" })));
				const results = [];
				for (const file of files) {
					if (!existsSync(file)) { results.push({ file, attachment_id: "", error: `open ${file}: no such file or directory` }); return fail(3, { kind: "validation", message: results.at(-1).error, exit_code: 3 }, results); }
					const bytes = readFileSync(file), ref = { name: file.split("/").pop(), media_type: "application/octet-stream", size: bytes.length, docbank_version: new Bun.CryptoHasher("sha1").update(bytes).digest("hex") };
					const made = Object.entries(i.metadata).filter(([k]) => k.startsWith("attachment.")).map(([k, v]) => [k.slice("attachment.".length), v]);
					const same = "--reuse-existing" in flags && made.filter(([, v]) => v.name === ref.name && v.docbank_version === ref.docbank_version).map(([k]) => k).sort()[0];
					const att = same || `att${String(made.length + 1).padStart(4, "0")}`;
					if (!same) i.metadata[`attachment.${att}`] = ref;
					results.push({ file, attachment_id: att });
				}
				save(s);
				print({ kata_api_version: 1, results });
				break;
			}
			case "projects show":
				if (existsSync(`${dir}/fail-projects`)) return { code: 1, out, err: "projects show failed\n" };
				print({ project: { name: id, uid: `uid-${id}`, metadata: {} } }); break;
			default: return { code: 2, out, err: `fake kata: ${cmd} is not faked\n` };
		}
		return { code: 0, out, err };
	} finally { unlock(lock); }
}

// ── the plugin-style fake: state in fake-kata.json, run as the `kata` command ─────────────────────────────────────────
// A fake kata for the tower and plugin tests, enough for `roundhouse waiting`, `reply`, `project`, `init`,
// `--dry-run` and a loop with nothing to launch: its state is fake-kata.json in the nearest folder up from
// the working directory holding one (none: no issues), and every call is logged to fake-kata.log beside
// it. `ready` is the open issues with no `blocked` field.
// Control files are plain files whose presence alone turns a behaviour on (only fake-kata-projects.json is also read):
// - fail-kata, beside fake-kata.json: every call fails (exit 1), as kata does when its daemon can't be reached.
// - fail-label-rm, beside fake-kata.json: `label rm` fails (exit 1).
// - $HOME/fake-kata-projects.json: `projects list|show` list its { name: [aliases] }, a path
//   as a local:// alias, anything else (github.com/o/r) a git one; without it there are no projects.
// - $HOME/fake-kata-strict: `projects show` of a name fake-kata-projects.json lacks is kata's not_found (exit 4), and
//   `init --project <name>` and `projects create <name>` add it there (init with the folder as its alias); without it
//   every name is shown, with no aliases. `projects create` of a name it has fails (exit 1).
// - $HOME/kata-init-gitignore: `init --project <name>`, which writes .kata.toml, also appends .kata/ to .gitignore.
// - $HOME/fail-kata-init: `init` fails (exit 1) and writes nothing.
// - $HOME/fake-kata-docbank: the daemon has a Docbank: `docbank attachments link` (doctor's probe, of a path that isn't there)
//   answers docbank_not_found; without it, docbank_not_configured.
// `ui <ref>` prints the web UI address it would open; `edit --blocked-by|--remove-blocked-by` adds or drops one blocked_by ref. An issue given a `revision` keeps it as kata does: meta set, meta
// unset and close move it (a comment doesn't), and their --if-match <N|rev-N> refuses another (exit 6, revision_conflict). Meta set and unset answer { issue, changed } as kata does.
// Its argv, filters, output and not-found failure are kataArgs's
// (above). Run as a program (the plugin tests put a symlink to this file on PATH), or in-process:
// fakeKata(argv, { cwd, home }) answers one call as runCommand would ({ code, out, err }, out trimmed).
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
	if ((cmd === "meta set" || cmd === "meta unset" || cmd === "close") && "--if-match" in flags) {
		if (String(issue.revision ?? 0) !== opt("--if-match").replace(/^rev-/, "")) return done(6, `kata: revision_conflict: revision conflict: issue revision is ${issue.revision ?? 0}`);
	}
	if ((cmd === "meta set" || cmd === "meta unset" || cmd === "close") && issue.revision !== undefined) issue.revision++; // saved by the write below; a refused one returns first
	switch (cmd) {
		case "whoami": out({ actor: "human" }); break;
		case "list": out({ issues: kataFilter(all, flags, { limit: 200 }) }); break;
		case "ready": out({ issues: kataFilter(all.filter((i) => !i.blocked), flags) }); break;
		// links as real kata gives them: its parent, and each child's parent link to it
		case "show": {
			const ref = (i) => ({ short_id: i.short_id, qualified_id: i.qualified_id, status: i.status });
			const kids = all.filter((o) => o.parent?.short_id === pos[0]);
			out({ issue, labels: issue.labels.map((label) => ({ label })), children: kids, comments: issue.comments,
				links: [...(issue.parent ? [{ type: "parent", from: ref(issue), to: issue.parent }] : []), ...kids.map((k) => ({ type: "parent", from: ref(k), to: ref(issue) }))] });
			break;
		}
		case "comment": issue.comments.push({ author: "human", body: opt("-m") ?? opt("--body"), created_at: new Date().toISOString() }); save(); break;
		case "meta set": { const g = metaGuard(issue.metadata, pos[1], flags); if (g) return done(g.code, g.err); issue.metadata = { ...issue.metadata, [pos[1]]: pos[2] }; save(); out({ issue, changed: true }); break; }
		case "meta unset": if (issue.metadata) delete issue.metadata[pos[1]]; save(); out({ issue, changed: true }); break;
		// the Project block's Graph: one blocked-by link added or removed, kept as kata list gives them
		case "edit":
			if ("--blocked-by" in flags) issue.blocked_by = [...(issue.blocked_by ?? []).filter((b) => b.short_id !== opt("--blocked-by")),
				{ short_id: opt("--blocked-by"), status: s.issues[opt("--blocked-by")]?.status ?? "open" }];
			if ("--remove-blocked-by" in flags) issue.blocked_by = (issue.blocked_by ?? []).filter((b) => b.short_id !== opt("--remove-blocked-by"));
			save(); break;
		case "label rm":
			if (existsSync(join(dir, "fail-label-rm"))) return done(1, "kata: label rm failed");
			issue.labels = issue.labels.filter((l) => l !== pos[1]); save(); break;
		case "close": {
			const c = closeCheck(flags, all.filter((o) => o.parent?.short_id === pos[0]), json);
			if (c.code) return done(c.code, c.err);
			issue.status = "closed"; issue.closed_reason = c.reason; save(); break;
		}
		case "projects list": case "projects show": case "projects create": {
			const file = join(home, "fake-kata-projects.json");
			const known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
			const project = (name) => ({ uid: `uid-${name}`, name, metadata: {}, active: true });
			if (cmd === "projects list") out({ projects: Object.keys(known).map(project) });
			else if (cmd === "projects create") {
				if (pos[0] in known) return done(1, `kata: project ${pos[0]} already exists`);
				writeFileSync(file, JSON.stringify({ ...known, [pos[0]]: [] }));
				out({ project: project(pos[0]) });
			} else if (existsSync(join(home, "fake-kata-strict")) && !(pos[0] in known))
				return done(4, `${JSON.stringify({ error: { kind: "not_found", code: "project_not_found", message: `project ${pos[0]} not found`, exit_code: 4 } })}\n`);
			else out({ project: project(pos[0]), aliases: (known[pos[0]] ?? []).map((p) => p.startsWith("/") ? { alias_identity: `local://${p}`, alias_kind: "local" } : { alias_identity: p, alias_kind: "git" }) });
			break;
		}
		case "init": {
			if (existsSync(join(home, "fail-kata-init"))) return done(1, "kata: init refused: no daemon");
			const name = opt("--project");
			writeFileSync(join(cwd, ".kata.toml"), `[project]\nname = ${JSON.stringify(name)}\n`);
			if (existsSync(join(home, "kata-init-gitignore"))) appendFileSync(join(cwd, ".gitignore"), ".kata/\n");
			const file = join(home, "fake-kata-projects.json");
			if (existsSync(join(home, "fake-kata-strict"))) {
				const known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
				writeFileSync(file, JSON.stringify({ ...known, [name]: [...(known[name] ?? []), cwd] }));
			}
			break;
		}
		case "ui": stdout += `web UI: http://kata.invalid/issues/${pos[0]}\n`; break;
		// as kata answers it: the issue's attachment.<id> references, as an object keyed by attachment id
		case "docbank attachments ls": out({ attachments: Object.fromEntries(Object.entries(issue.metadata ?? {}).filter(([k]) => k.startsWith("attachment.")).map(([k, v]) => [k.slice(11), v])) }); break;
		case "docbank attachments link": {
			const configured = existsSync(join(home, "fake-kata-docbank"));
			return done(configured ? 4 : 1, `${JSON.stringify({ error: configured ? { kind: "not_found", code: "docbank_not_found", message: "Docbank file or version not found", exit_code: 4 } : { kind: "internal", code: "docbank_not_configured", message: "docbank not configured", exit_code: 1 } })}\n`);
		}
		default: return done(2, `fake kata: ${argv.join(" ")}`);
	}
	return done();
}

if (import.meta.main) {
	let r;
	try { r = fakeKata(process.argv.slice(2)); } catch (e) { console.error(e.stack); process.exit(1); }
	if (r.out) console.log(r.out);
	// writeSync, not process.stderr.write: under load the fake's refusal came back to its caller as "" (main check 68ea43d1), and a synchronous write can't be cut off by the exit.
	if (r.err) writeSync(2, r.err.endsWith("\n") ? r.err : `${r.err}\n`);
	process.exitCode = r.code; // not process.exit: that can cut off what's still going to a pipe
}
