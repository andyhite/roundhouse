// roundhouse sync [--json] [--checkout <uuid>]: one reconcile of kata's mirrors with the tickets .roundhouse/config.json's source command lists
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
// what a running loop calls too (src/loop/loop.ts). A loop and `roundhouse sync` never reconcile at once: each takes sync.lock
// (in the state dir) first; sync waits for a loop's pass, a loop skips its pass while sync runs. Both record the pass's
// outcome in source.json there (recordPass), which `status`, `tower` and `--dry-run` read (sourceState). --checkout <uuid>
// (the Dashboard's Sync now passes its project's id): refused (exit 1) before the config is read or kata is asked anything
// unless the checkout cwd is in holds that identity now.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isUuid, requireState } from "../runtime/project-state.ts";
import { runCommand, commands } from "../runtime/command.ts";
import type { RunCommand } from "../runtime/command.ts";
import { CONFIG, isObject, readConfig } from "../config/load.ts";
import type { SourceConfig } from "../config/load.ts";
import { messageOf } from "./failure.ts";
import { questionWrites } from "./questions.ts";
import type { Question } from "./questions.ts";
import { issueOf, issuesOf, statusUnderHold } from "./status.ts";
import type { KataIssue } from "./status.ts";
import { atomicWrite, readJson } from "../runtime/files.ts";
import { ago } from "../runtime/time.ts";
import { fileLock } from "../runtime/file-lock.ts";
import type { FileLockResult } from "../runtime/file-lock.ts";

export const usage = "usage: roundhouse sync [--json] [--checkout <uuid>]";
const DEADLINE = 60_000;
// a child in flight: being built or reviewed, waiting for review, or approved (its pull request followed); a held one by what it returns to
const IN_FLIGHT: string[] = ["building", "reviewing", "review", "approved"];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
// one ticket of the source command's list
export interface Ticket { key: string; url: string; title: string; body: string }
export const ticketHash = (t: Ticket) => sha(JSON.stringify([t.key, t.url, t.title, t.body]));
export const mirrorTitle = (t: Ticket) => `${t.key}: ${t.title}`;
export const mirrorBody = (t: Ticket) => `This issue mirrors ${t.url || t.key}; every roundhouse sync rewrites it, so edit the ticket in the tracker, not here.\n\n${t.body}`;
// The question an unowned open child gets once its mirror's ticket left the filter (questionWrites in src/issues/questions.ts' shape).
export const goneQuestion = (key: string): Question => ({
	decision: `${key} left your tracker filter. Keep building this?`,
	options: [{ answer: "Keep building", consequence: "the issue stays in the queue and is built as planned" }, { answer: "Drop it", consequence: "close the issue as wontfix" }],
	recommended: "Drop it",
	why: "The ticket is no longer yours in the tracker, so its work likely isn't wanted.",
});
// Whether a reply of text to issue answers goneQuestion with Drop it: its work.question (a string or an object) is
// roundhouse sync's, and text is "Drop it" (any case, a final full stop allowed). roundhouse reply closes it then.
export function dropsChild(issue: KataIssue | undefined, text: string): boolean {
	let q: unknown = issue?.metadata?.["work.question"];
	if (typeof q === "string") try { q = JSON.parse(q); } catch { return false; }
	return isObject(q) && q.by === "roundhouse" && typeof q.decision === "string" && q.decision.endsWith(goneQuestion("").decision) && /^drop it\.?$/i.test(text.trim());
}

// The last pass, in the project's state dir: { at (ms, when it ended), ok, error (null when ok), mirrors
// (open mirrors after the last pass that succeeded), since (ms: when the run of failures began; null when ok) }.
export const sourceFile = (dir: string) => join(dir, "source.json");
export const lockFile = (dir: string) => join(dir, "sync.lock");
export interface SourceState { at: number | null; ok: boolean | null; error: string | null; mirrors: number | null; since: number | null }
const NEVER: SourceState = { at: null, ok: null, error: null, mirrors: null, since: null };
const num = (v: unknown) => (typeof v === "number" ? v : null);
export function sourceState(dir: string): SourceState {
	try {
		const s = readJson(sourceFile(dir), null);
		return isObject(s) ? { at: num(s.at), ok: typeof s.ok === "boolean" ? s.ok : null, error: typeof s.error === "string" ? s.error : null, mirrors: num(s.mirrors), since: num(s.since) } : NEVER;
	} catch { return NEVER; }
}
// The last pass in a line (status's Source line, doctor's source finding): when it ran and how many open mirrors
// (tickets) it left, or since when it fails.
export const sourceLine = (s: SourceState, now: number): string => s.ok === null ? "not synced yet"
	: s.ok ? `synced ${ago(now, s.at ?? NaN, { secs: true }) || "just now"}, ${s.mirrors} ticket${s.mirrors === 1 ? "" : "s"}`
	: `failing since ${new Date(s.since ?? s.at ?? 0).toTimeString().slice(0, 5)}: ${s.error}`;
export function recordPass(dir: string, { ok, error = null, mirrors = null }: { ok: boolean; error?: string | null; mirrors?: number | null }, at: number): SourceState {
	const last = sourceState(dir);
	const rec: SourceState = { at, ok, error: ok ? null : error, mirrors: ok ? mirrors : last.mirrors, since: ok ? null : last.ok === false ? last.since : at };
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	atomicWrite(sourceFile(dir), JSON.stringify(rec));
	return rec;
}

// The command's stdout → its tickets, or throws why it isn't one JSON array of { key, url, title, body } with unique keys.
export function parseTickets(out: string): Ticket[] {
	let v: unknown;
	try { v = JSON.parse(out); } catch (e) { throw new Error(`output isn't JSON (${messageOf(e)})`); }
	if (!Array.isArray(v)) throw new Error("output isn't a JSON array of tickets");
	const seen = new Set<string>(), tickets: Ticket[] = [];
	for (const [n, t] of v.entries()) {
		const bad = !isObject(t) ? "isn't an object"
			: typeof t.key !== "string" || !t.key.trim() ? "has no key (a non-blank string)"
			: typeof t.title !== "string" || !t.title.trim() ? "has no title (a non-blank string)"
			: typeof t.url !== "string" ? "has no url (a string)"
			: typeof t.body !== "string" ? "has no body (a string)"
			: seen.has(t.key) ? `repeats key ${JSON.stringify(t.key)}` : null;
		if (bad || !isObject(t) || typeof t.key !== "string" || typeof t.title !== "string" || typeof t.url !== "string" || typeof t.body !== "string") throw new Error(`ticket ${n} ${bad}`);
		seen.add(t.key);
		tickets.push({ key: t.key, url: t.url, title: t.title, body: t.body });
	}
	return tickets;
}

// Runs source.command at root and returns its tickets, or throws why the pass failed.
export async function fetchTickets(source: Pick<SourceConfig, "command">, { root, env, run = runCommand }: { root: string; env?: NodeJS.ProcessEnv; run?: RunCommand }): Promise<Ticket[]> {
	const r = await run(["sh", "-c", source.command], { cwd: root, env, timeout: DEADLINE });
	const said = (r.err || "").trim().slice(-2000);
	if (r.timedOut) throw new Error(`the source command timed out after ${DEADLINE / 1000} s`);
	if (r.code) throw new Error(`the source command exited ${r.code}${said ? `: ${said}` : ""}`);
	try { return parseTickets(r.out); } catch (e) { throw new Error(`the source command's ${messageOf(e)}`); }
}

// One reconcile of the source mirrors with tickets. kata(args) runs one kata call as roundhouse and returns its stdout
// (throws on failure); now() is an ISO time. Returns { report: { created, updated, closed, reopened, held, unchanged }
// (issue ids), lines: one per change, changes: [{ kind, id, key }] one per change, open: the open mirrors after it }.
export type Kind = "created" | "updated" | "closed" | "reopened" | "held" | "unchanged";
export interface Change { kind: Kind; id: string; key: string }
export async function reconcile(tickets: Ticket[], { kata, now = () => new Date().toISOString() }: { kata: (args: string[]) => Promise<string>; now?: () => string }): Promise<{ report: Record<Kind, string[]>; lines: string[]; changes: Change[]; open: number }> {
	const report: Record<Kind, string[]> = { created: [], updated: [], closed: [], reopened: [], held: [], unchanged: [] }, lines: string[] = [], changes: Change[] = [];
	let openAfter = 0;
	const json = async (...a: string[]): Promise<unknown> => JSON.parse(await kata([...a, "--json"]));
	const listed = new Map(tickets.map((t): [string, Ticket] => [t.key, t]));
	const list = issuesOf(await json("list", "--label", "source", "--status", "all", "--limit", "0"));
	// Found by label and source.key, never by title; for a key two issues claim, the open one, then the oldest.
	const mirrors = new Map<string, KataIssue>();
	for (const m of list.sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || String(a.created_at).localeCompare(String(b.created_at)))) {
		const key = m.metadata?.["source.key"];
		if ((m.labels ?? []).includes("source") && typeof key === "string" && !mirrors.has(key)) mirrors.set(key, m);
	}
	for (const [key, m] of mirrors) {
		const t = listed.get(key), id = m.short_id;
		if (id === undefined) continue;
		let isOpen = m.status !== "closed";
		if (m.status === "closed" && !t) continue; // withdrawn and done with
		const shown = await json("show", id), body = isObject(shown) ? shown : {};
		const meta = (isObject(body.issue) ? issueOf(body.issue).metadata : undefined) ?? m.metadata ?? {}, children = Array.isArray(body.children) ? body.children.map(issueOf) : [];
		const open = children.filter((c) => c.status !== "closed"), allClosed = children.length > 0 && !open.length;
		const gone = meta["source.gone"] != null;
		let wrote = false;
		const did = (kind: Kind, line: string) => { report[kind].push(id); lines.push(`${kind} ${id}  ${line}`); changes.push({ kind, id, key }); wrote = true; };
		const close = (how: string, text: string) => { isOpen = false; return kata(["close", id, how, "-m", text]); };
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
				const held = statusUnderHold(c);
				if (c.short_id === undefined || c.owner || (held !== null && IN_FLIGHT.includes(held)) || askedAlready(c, q)) continue;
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
		const made: unknown = JSON.parse(await kata(["create", `--body=${mirrorBody(t)}`, "--label", "source", "--priority", "none",
			"--meta", `source.key=${t.key}`, "--meta", `source.url=${t.url}`, "--meta", `source.hash=${hash}`, "--meta", "work.attention=needs-human",
			"--idempotency-key", `roundhouse-source-${sha(t.key).slice(0, 32)}`, "--force-new", "--json", "--", mirrorTitle(t)]));
		const id = isObject(made) ? issueOf(made.issue).short_id : undefined;
		if (id === undefined) throw new Error(`kata create made no issue for ${t.key}`);
		// ponytail: a pass that fails between the create and this comment leaves the mirror without it; the next finds the mirror and writes nothing
		await kata(["comment", id, "-m", `roundhouse sync: ${t.key} is yours. Plan it into issues: roundhouse plan ${id}`]);
		report.created.push(id);
		lines.push(`created ${id}  ${mirrorTitle(t)}`);
		changes.push({ kind: "created", id, key: t.key });
	}
	return { report, lines, changes, open: openAfter + report.created.length };
}
// Whether child c already holds this question (work.question, a string or an object): asked once, not every pass.
function askedAlready(c: KataIssue, q: Question): boolean {
	let s: unknown = c.metadata?.["work.question"];
	if (typeof s === "string") try { s = JSON.parse(s); } catch { return false; }
	return isObject(s) && s.by === "roundhouse" && s.decision === q.decision;
}

// The running loop's pass (src/loop/loop.ts calls makeSourcePass once, with source configured, and runs pass() at startup and
// every source.every seconds, never awaited by admission): skipped while one runs, while draining, or while a hand-run
// sync holds sync.lock. Each change is one feed line; a new mirror goes to announceMirror (shared with waiting on you, so
// it is announced once). A failed pass is recorded and warned once, not again until a pass succeeds; it writes nothing
// to kata (fetchTickets fails before the first write) and never stops the loop.
//   source: config.source; root: the main checkout; env: the loop's; statusDir: the project state dir; run: the loop's run;
//   kata(args): one kata call as roundhouse, its stdout; flock: fileLock (src/runtime/file-lock.ts); now(): ms; cleanups: the loop's exit
//   cleanups (a held lock is released there); say, clock, yellow, red: the feed; draining(), gone(); round(name).
const CHANGED: Readonly<Record<string, string>> = { updated: "updated", held: "left the filter", closed: "closed", reopened: "reopened" };
// why fileLock's answer isn't a held lock: its error, else its exit code
const whyNot = (l: FileLockResult) => ("error" in l ? l.error : undefined) ?? `exit ${l.code}`;
export interface SourcePassDeps {
	source: Pick<SourceConfig, "command">; root: string; env: NodeJS.ProcessEnv; statusDir: string; run: RunCommand; kata: (args: string[]) => Promise<string>;
	flock: (file: string) => Promise<FileLockResult>; now: () => number; cleanups: (() => void)[]; announceMirror: (id: string, key: string) => void;
	say: (line: string) => void; clock: () => string; yellow: (text: string) => string; red: (text: string) => string; draining: () => boolean; gone: () => boolean; round: (name: string) => void;
}
export function makeSourcePass({ source, root, env, statusDir, run, kata, flock, now, cleanups, announceMirror, say, clock, yellow, red, draining, gone, round }: SourcePassDeps): { pass: () => Promise<void> } {
	let busy = false, failing = false, release: (() => void) | null = null;
	cleanups.push(() => release?.());
	const warn = (line: string) => { if (!failing) say(line); failing = true; };
	async function pass(): Promise<void> {
		if (busy || draining() || gone()) return;
		busy = true;
		round("source");
		try {
			const lock = await flock(lockFile(statusDir));
			if (lock.code === 75) return; // a hand-run roundhouse sync is reconciling now
			if (!("release" in lock)) throw new Error(`couldn't take ${lockFile(statusDir)}: ${whyNot(lock)}`);
			release = () => { release = null; lock.release(); }; // once: its fd number may be reused after
			let tickets: Ticket[];
			try { tickets = await fetchTickets(source, { root, env, run }); } catch (e) {
				recordPass(statusDir, { ok: false, error: messageOf(e) }, now());
				return warn(yellow(`${clock()}  The source command failed (${messageOf(e)}); tickets wait until it answers.`));
			}
			let result;
			try { result = await reconcile(tickets, { kata, now: () => new Date(now()).toISOString() }); } catch (e) {
				recordPass(statusDir, { ok: false, error: `sync stopped: ${messageOf(e)}` }, now());
				return warn(red(`${clock()}  sync stopped: ${messageOf(e)}; the next pass carries on from the kata writes before it.`));
			}
			recordPass(statusDir, { ok: true, mirrors: result.open }, now());
			failing = false;
			for (const c of result.changes) {
				say(`${clock()}  sync ${c.key}: ${c.kind === "created" ? `mirrored as ${c.id}` : CHANGED[c.kind]}`);
				if (c.kind === "created") announceMirror(c.id, c.key);
			}
		} catch (e) {
			say(red(`${clock()}  sync: ${messageOf(e)}`));
		} finally { release?.(); busy = false; round("source done"); }
	}
	return { pass };
}

// flock(file): fileLock (src/runtime/file-lock.ts) (asked once: { code: 0, release } or 75 while another holds it); sleep(ms) between asks;
// clock(): ms, the time recorded for the pass.
export interface SyncDeps {
	argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdout?: (text: string) => void; stderr?: (text: string) => void;
	now?: () => string; flock?: (file: string) => Promise<FileLockResult>; sleep?: (ms: number) => Promise<unknown>; clock?: () => number;
}
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, now, flock = fileLock, sleep = Bun.sleep, clock = Date.now }: SyncDeps): Promise<number> {
	const args = argv.slice(1), at = args.indexOf("--checkout"), checkout = at < 0 ? undefined : args[at + 1];
	if (at >= 0 && !isUuid(checkout)) { stderr(usage); return 2; }
	if (args.some((a, i) => a !== "--json" && (at < 0 || (i !== at && i !== at + 1)))) { stderr(usage); return 2; }
	let root: string, dir: string, source: SourceConfig | null | undefined;
	try {
		({ root, dir } = await requireState(run, cwd, { env, ...(checkout !== undefined && { expect: checkout }) }));
		({ source } = readConfig(root, env).config);
	} catch (e) {
		stderr(`roundhouse sync: ${messageOf(e)}. Nothing in kata changed.`);
		return 1;
	}
	if (!source) { stderr(`roundhouse sync: no source is configured in ${join(root, CONFIG)}: set source to { "command": "<sh>" } (docs/sources.md).`); return 2; }
	let lock = await flock(lockFile(dir));
	if (lock.code === 75) stderr("roundhouse sync: the running loop's sync pass holds the lock; waiting for it to end.");
	while (lock.code === 75) { await sleep(200); lock = await flock(lockFile(dir)); }
	if (!("release" in lock)) { stderr(`roundhouse sync: couldn't take ${lockFile(dir)}: ${whyNot(lock)}. Nothing in kata changed.`); return 1; }
	const failed = (error: string) => { try { recordPass(dir, { ok: false, error }, clock()); } catch {} };
	try {
		let tickets: Ticket[];
		try { tickets = await fetchTickets(source, { root, env, run }); } catch (e) {
			failed(messageOf(e));
			stderr(`roundhouse sync: ${messageOf(e)}. Nothing in kata changed.`);
			return 1;
		}
		const kenv: NodeJS.ProcessEnv = { ...env, KATA_AUTHOR: "roundhouse" };
		delete kenv.KATA_TEAMMATE;
		const { must } = commands(run, { cwd: root, env: kenv });
		try {
			const { report, lines, open } = await reconcile(tickets, { kata: (a) => must(["kata", ...a]), ...(now && { now }) });
			try { recordPass(dir, { ok: true, mirrors: open }, clock()); } catch {}
			if (args.includes("--json")) stdout(JSON.stringify(report));
			else stdout([...lines, Object.entries(report).map(([k, ids]) => `${ids.length} ${k}`).join(", ")].join("\n"));
			return 0;
		} catch (e) {
			failed(messageOf(e));
			stderr(`roundhouse sync stopped: ${messageOf(e)}. The kata writes before it stand; the next sync carries on from them.`);
			return 1;
		}
	} finally { lock.release(); }
}
