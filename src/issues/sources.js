// roundhouse sync [--json]: one reconcile of kata's mirrors with the tickets .roundhouse.json's source command lists
// (docs/sources.md). The tracker owns a ticket's text and whether it is yours; kata owns the breakdown and the build state,
// so a mirror (label source, meta source.key, source.url, source.hash) is rewritten from the ticket and never written
// back. The command runs with sh -c at the main checkout root (runCommand, 60 s) and must print one JSON array of
// { key, url, title, body }; any failure of it fails the pass before the first kata write: a failure is never an empty list.
// Then, as actor roundhouse: a listed ticket with no mirror gets one (waiting on you: work.attention needs-human, a comment to plan it); a changed one is
// rewritten (its children never), with a comment when it has children; a closed or source.gone mirror whose ticket is
// back is reopened; an open mirror whose ticket left is closed when nothing of it is open (done with a closed child,
// wontfix with none), else marked source.gone and each unowned open child not in flight asked once whether to keep
// building it; a mirror whose children are all closed is closed done. Issues without the source label are never touched.
// main(deps) returns the exit code (0 done, 1 failed, 2 usage or no source configured); fetchTickets and reconcile are
// what a running loop calls too (src/loop/loop.js). A loop and `roundhouse sync` never reconcile at once: each takes sync.lock
// (in .git/roundhouse) first; sync waits for a loop's pass, a loop skips its pass while sync runs. Both record the pass's
// outcome in source.json there (recordPass), which `status`, `tower` and `--dry-run` read (sourceState).
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCommand, commands } from "../runtime/command.js";
import { CONFIG, readConfig } from "../config/load.js";
import { questionWrites } from "./questions.js";
import { statusUnderHold } from "./status.js";
import { atomicWrite, readJson } from "../runtime/files.js";
import { ago } from "../runtime/time.js";
import { fileLock } from "../runtime/file-lock.js";

export const usage = "usage: roundhouse sync [--json]";
const DEADLINE = 60_000;
// a child in flight: being built or reviewed, waiting for review, or approved (its pull request followed); a held one by what it returns to
const IN_FLIGHT = ["building", "reviewing", "review", "approved"];
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const sha = (s) => createHash("sha256").update(s).digest("hex");
export const ticketHash = (t) => sha(JSON.stringify([t.key, t.url, t.title, t.body]));
export const mirrorTitle = (t) => `${t.key}: ${t.title}`;
export const mirrorBody = (t) => `This issue mirrors ${t.url || t.key}; every roundhouse sync rewrites it, so edit the ticket in the tracker, not here.\n\n${t.body}`;
// The question an unowned open child gets once its mirror's ticket left the filter (questionWrites in src/issues/questions.js' shape).
export const goneQuestion = (key) => ({
	decision: `${key} left your tracker filter. Keep building this?`,
	options: [{ answer: "Keep building", consequence: "the issue stays in the queue and is built as planned" }, { answer: "Drop it", consequence: "close the issue as wontfix" }],
	recommended: "Drop it",
	why: "The ticket is no longer yours in the tracker, so its work likely isn't wanted.",
});
// Whether a reply of text to issue answers goneQuestion with Drop it: its work.question (a string or an object) is
// roundhouse sync's, and text is "Drop it" (any case, a final full stop allowed). roundhouse reply closes it then.
export function dropsChild(issue, text) {
	let q = issue?.metadata?.["work.question"];
	if (typeof q === "string") try { q = JSON.parse(q); } catch { return false; }
	return q?.by === "roundhouse" && typeof q.decision === "string" && q.decision.endsWith(goneQuestion("").decision) && /^drop it\.?$/i.test(text.trim());
}

// The last pass, in the loop's state dir (.git/roundhouse): { at (ms, when it ended), ok, error (null when ok), mirrors
// (open mirrors after the last pass that succeeded), since (ms: when the run of failures began; null when ok) }.
export const sourceFile = (dir) => join(dir, "source.json");
export const lockFile = (dir) => join(dir, "sync.lock");
const NEVER = { at: null, ok: null, error: null, mirrors: null, since: null };
export function sourceState(dir) { try { return readJson(sourceFile(dir), null) ?? NEVER; } catch { return NEVER; } }
// The last pass in a line (status's Source line, doctor's source finding): when it ran and how many open mirrors
// (tickets) it left, or since when it fails.
export const sourceLine = (s, now) => s.ok === null ? "not synced yet"
	: s.ok ? `synced ${ago(now, s.at, { secs: true }) || "just now"}, ${s.mirrors} ticket${s.mirrors === 1 ? "" : "s"}`
	: `failing since ${new Date(s.since ?? s.at).toTimeString().slice(0, 5)}: ${s.error}`;
export function recordPass(dir, { ok, error = null, mirrors = null }, at) {
	const last = sourceState(dir);
	const rec = { at, ok, error: ok ? null : error, mirrors: ok ? mirrors : last.mirrors, since: ok ? null : last.ok === false ? last.since : at };
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	atomicWrite(sourceFile(dir), JSON.stringify(rec));
	return rec;
}

// The command's stdout → its tickets, or throws why it isn't one JSON array of { key, url, title, body } with unique keys.
export function parseTickets(out) {
	let v;
	try { v = JSON.parse(out); } catch (e) { throw new Error(`output isn't JSON (${e.message})`); }
	if (!Array.isArray(v)) throw new Error("output isn't a JSON array of tickets");
	const seen = new Set();
	for (const [n, t] of v.entries()) {
		const bad = !isObject(t) ? "isn't an object"
			: typeof t.key !== "string" || !t.key.trim() ? "has no key (a non-blank string)"
			: typeof t.title !== "string" || !t.title.trim() ? "has no title (a non-blank string)"
			: typeof t.url !== "string" ? "has no url (a string)"
			: typeof t.body !== "string" ? "has no body (a string)"
			: seen.has(t.key) ? `repeats key ${JSON.stringify(t.key)}` : null;
		if (bad) throw new Error(`ticket ${n} ${bad}`);
		seen.add(t.key);
	}
	return v.map(({ key, url, title, body }) => ({ key, url, title, body }));
}

// Runs source.command at root and returns its tickets, or throws why the pass failed.
export async function fetchTickets(source, { root, env, run = runCommand }) {
	const r = await run(["sh", "-c", source.command], { cwd: root, env, timeout: DEADLINE });
	const said = (r.err || "").trim().slice(-2000);
	if (r.timedOut) throw new Error(`the source command timed out after ${DEADLINE / 1000} s`);
	if (r.code) throw new Error(`the source command exited ${r.code}${said ? `: ${said}` : ""}`);
	try { return parseTickets(r.out); } catch (e) { throw new Error(`the source command's ${e.message}`); }
}

// One reconcile of the source mirrors with tickets. kata(args) runs one kata call as roundhouse and returns its stdout
// (throws on failure); now() is an ISO time. Returns { report: { created, updated, closed, reopened, held, unchanged }
// (issue ids), lines: one per change, changes: [{ kind, id, key }] one per change, open: the open mirrors after it }.
export async function reconcile(tickets, { kata, now = () => new Date().toISOString() }) {
	const report = { created: [], updated: [], closed: [], reopened: [], held: [], unchanged: [] }, lines = [], changes = [];
	let openAfter = 0;
	const json = async (...a) => JSON.parse(await kata([...a, "--json"]));
	const listed = new Map(tickets.map((t) => [t.key, t]));
	const list = await json("list", "--label", "source", "--status", "all", "--limit", "0");
	// Found by label and source.key, never by title; for a key two issues claim, the open one, then the oldest.
	const mirrors = new Map();
	for (const m of (list.issues ?? list).sort((a, b) => (a.status === "closed") - (b.status === "closed") || String(a.created_at).localeCompare(String(b.created_at)))) {
		const key = m.metadata?.["source.key"];
		if ((m.labels ?? []).includes("source") && typeof key === "string" && !mirrors.has(key)) mirrors.set(key, m);
	}
	for (const [key, m] of mirrors) {
		const t = listed.get(key), id = m.short_id;
		let isOpen = m.status !== "closed";
		if (m.status === "closed" && !t) continue; // withdrawn and done with
		const shown = await json("show", id);
		const meta = shown.issue?.metadata ?? m.metadata ?? {}, children = shown.children ?? [];
		const open = children.filter((c) => c.status !== "closed"), allClosed = children.length > 0 && !open.length;
		const gone = meta["source.gone"] != null;
		let wrote = false;
		const did = (kind, line) => { report[kind].push(id); lines.push(`${kind} ${id}  ${line}`); changes.push({ kind, id, key }); wrote = true; };
		const close = (how, m) => { isOpen = false; return kata(["close", id, how, "-m", m]); };
		if (t) {
			// A closed mirror whose children are all closed stays closed: reopening it would only be closed again below.
			const reopen = m.status === "closed" && !allClosed;
			if (reopen) { await kata(["reopen", id]); isOpen = true; }
			if (gone && (reopen || m.status !== "closed")) await kata(["meta", "unset", id, "source.gone"]);
			if (reopen || (gone && m.status !== "closed")) did("reopened", `${key} is in the source's list again`);
			const hash = ticketHash(t);
			if (meta["source.hash"] !== hash) {
				await kata(["edit", id, `--title=${mirrorTitle(t)}`, `--body=${mirrorBody(t)}`]);
				await kata(["meta", "set", id, "source.url", "--", t.url]);
				await kata(["meta", "set", id, "source.hash", hash]);
				if (children.length) await kata(["comment", id, "-m", `roundhouse sync: ${key} changed in the tracker after it was planned.`]);
				did("updated", `${key} changed in the tracker`);
			}
			if (allClosed && (reopen || m.status !== "closed")) {
				await close("--done", `roundhouse sync: every child issue planned from ${key} is closed, so its mirror is done.`);
				did("closed", `${key}: all its work is closed`);
			}
		} else if (allClosed) {
			await close("--done", `roundhouse sync: ${key} left the source's filter and every child issue planned from it is closed.`);
			did("closed", `${key} left the source's filter; all its work is closed`);
		} else if (!children.length) {
			await close("--wontfix", `roundhouse sync: ${key} left the source's filter (reassigned, done or cancelled in the tracker) before any work was planned from it.`);
			did("closed", `${key} left the source's filter before it was planned`);
		} else {
			let asked = 0;
			if (!gone) {
				await kata(["meta", "set", id, "source.gone", "true"]);
				await kata(["comment", id, "-m", `roundhouse sync: ${key} left the source's filter (reassigned, done or cancelled in the tracker) while work planned from it is open. Children in flight finish; each other open child asks whether to keep building it.`]);
			}
			const q = goneQuestion(key);
			for (const c of open) {
				if (c.owner || IN_FLIGHT.includes(statusUnderHold(c)) || askedAlready(c, q)) continue;
				for (const w of questionWrites("roundhouse", c.short_id, q, c, now(), { attention: "needs-human", reason: q.decision })) await kata(w);
				asked++;
			}
			if (!gone || asked) did("held", `${key} left the source's filter; ${asked} open child issue${asked === 1 ? "" : "s"} asked whether to keep building`);
		}
		if (!wrote) report.unchanged.push(id);
		if (isOpen) openAfter++;
	}
	for (const t of tickets) {
		if (mirrors.has(t.key)) continue;
		const hash = ticketHash(t);
		const created = JSON.parse(await kata(["create", `--body=${mirrorBody(t)}`, "--label", "source", "--priority", "none",
			"--meta", `source.key=${t.key}`, "--meta", `source.url=${t.url}`, "--meta", `source.hash=${hash}`, "--meta", "work.attention=needs-human",
			"--idempotency-key", `roundhouse-source-${sha(t.key).slice(0, 32)}`, "--force-new", "--json", "--", mirrorTitle(t)]));
		const id = created.issue.short_id;
		// ponytail: a pass that fails between the create and this comment leaves the mirror without it; the next finds the mirror and writes nothing
		await kata(["comment", id, "-m", `roundhouse sync: ${t.key} is yours. Plan it into issues: roundhouse plan ${id}`]);
		report.created.push(id);
		lines.push(`created ${id}  ${mirrorTitle(t)}`);
		changes.push({ kind: "created", id, key: t.key });
	}
	return { report, lines, changes, open: openAfter + report.created.length };
}
// Whether child c already holds this question (work.question, a string or an object): asked once, not every pass.
function askedAlready(c, q) {
	let s = c.metadata?.["work.question"];
	if (typeof s === "string") try { s = JSON.parse(s); } catch { return false; }
	return s?.by === "roundhouse" && s.decision === q.decision;
}

// The running loop's pass (src/loop/loop.js calls makeSourcePass once, with source configured, and runs pass() at startup and
// every source.every seconds, never awaited by admission): skipped while one runs, while draining, or while a hand-run
// sync holds sync.lock. Each change is one feed line; a new mirror goes to announceMirror (shared with waiting on you, so
// it is announced once). A failed pass is recorded and warned once, not again until a pass succeeds; it writes nothing
// to kata (fetchTickets fails before the first write) and never stops the loop.
//   source: config.source; root: the main checkout; env: the loop's; statusDir: .git/roundhouse; run: the loop's run;
//   kata(args): one kata call as roundhouse, its stdout; flock: fileLock (src/runtime/file-lock.js); now(): ms; cleanups: the loop's exit
//   cleanups (a held lock is released there); say, clock, yellow, red: the feed; draining(), gone(); round(name).
const CHANGED = { updated: "updated", held: "left the filter", closed: "closed", reopened: "reopened" };
export function makeSourcePass({ source, root, env, statusDir, run, kata, flock, now, cleanups, announceMirror, say, clock, yellow, red, draining, gone, round }) {
	let busy = false, failing = false, release = null;
	cleanups.push(() => release?.());
	const warn = (line) => { if (!failing) say(line); failing = true; };
	async function pass() {
		if (busy || draining() || gone()) return;
		busy = true;
		round("source");
		try {
			const lock = await flock(lockFile(statusDir));
			if (lock.code === 75) return; // a hand-run roundhouse sync is reconciling now
			if (lock.code !== 0) throw new Error(`couldn't take ${lockFile(statusDir)}: ${lock.error ?? `exit ${lock.code}`}`);
			release = () => { release = null; lock.release(); }; // once: its fd number may be reused after
			let tickets;
			try { tickets = await fetchTickets(source, { root, env, run }); } catch (e) {
				recordPass(statusDir, { ok: false, error: e.message }, now());
				return warn(yellow(`${clock()}  The source command failed (${e.message}); tickets wait until it answers.`));
			}
			let result;
			try { result = await reconcile(tickets, { kata, now: () => new Date(now()).toISOString() }); } catch (e) {
				recordPass(statusDir, { ok: false, error: `sync stopped: ${e.message}` }, now());
				return warn(red(`${clock()}  sync stopped: ${e.message}; the next pass carries on from the kata writes before it.`));
			}
			recordPass(statusDir, { ok: true, mirrors: result.open }, now());
			failing = false;
			for (const c of result.changes) {
				say(`${clock()}  sync ${c.key}: ${c.kind === "created" ? `mirrored as ${c.id}` : CHANGED[c.kind]}`);
				if (c.kind === "created") announceMirror(c.id, c.key);
			}
		} catch (e) {
			say(red(`${clock()}  sync: ${e.message}`));
		} finally { release?.(); busy = false; round("source done"); }
	}
	return { pass };
}

// flock(file): fileLock (src/runtime/file-lock.js) (asked once: { code: 0, release } or 75 while another holds it); sleep(ms) between asks;
// clock(): ms, the time recorded for the pass.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, now, flock = fileLock, sleep = Bun.sleep, clock = Date.now }) {
	const args = argv.slice(1);
	if (args.some((a) => a !== "--json")) { stderr(usage); return 2; }
	let root, dir, source;
	try {
		const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
		if (r.code) throw new Error("not in a git repository: run it inside the project's repository");
		root = dirname(r.out.trim());
		dir = join(r.out.trim(), "roundhouse");
		({ source } = readConfig(root, env).config);
	} catch (e) {
		stderr(`roundhouse sync: ${e.message}. Nothing in kata changed.`);
		return 1;
	}
	if (!source) { stderr(`roundhouse sync: no source is configured in ${join(root, CONFIG)}: set source to { "command": "<sh>" } (docs/sources.md).`); return 2; }
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	let lock = await flock(lockFile(dir));
	if (lock.code === 75) stderr("roundhouse sync: the running loop's sync pass holds the lock; waiting for it to end.");
	while (lock.code === 75) { await sleep(200); lock = await flock(lockFile(dir)); }
	if (lock.code !== 0) { stderr(`roundhouse sync: couldn't take ${lockFile(dir)}: ${lock.error ?? `exit ${lock.code}`}. Nothing in kata changed.`); return 1; }
	const failed = (error) => { try { recordPass(dir, { ok: false, error }, clock()); } catch {} };
	try {
		let tickets;
		try { tickets = await fetchTickets(source, { root, env, run }); } catch (e) {
			failed(e.message);
			stderr(`roundhouse sync: ${e.message}. Nothing in kata changed.`);
			return 1;
		}
		const kenv = { ...env, KATA_AUTHOR: "roundhouse" };
		delete kenv.KATA_TEAMMATE;
		const { must } = commands(run, { cwd: root, env: kenv });
		try {
			const { report, lines, open } = await reconcile(tickets, { kata: (a) => must(["kata", ...a]), ...(now && { now }) });
			try { recordPass(dir, { ok: true, mirrors: open }, clock()); } catch {}
			if (args.includes("--json")) stdout(JSON.stringify(report));
			else stdout([...lines, Object.entries(report).map(([k, ids]) => `${ids.length} ${k}`).join(", ")].join("\n"));
			return 0;
		} catch (e) {
			failed(e.message);
			stderr(`roundhouse sync stopped: ${e.message}. The kata writes before it stand; the next sync carries on from them.`);
			return 1;
		}
	} finally { lock.release(); }
}
