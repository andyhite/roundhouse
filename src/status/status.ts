// roundhouse status [--json | --watch [--interval SECONDS]], roundhouse history and roundhouse checks: read-only views of a
// project's loop state under the project's state dir (roundhouse state-dir), never writing it. status reports the loop (owner, paused, slots),
// its runs, budget, verification slots, main check and check times; history prints the log's newest records (history()
// below); checks prints the check times (times.jsonl, src/publish/check-times.ts checkTimes) per kind. The Tern block's polls reuse status and
// history. main(deps) (argv as after `roundhouse`) returns the exit code, so tests run it in-process.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, CHECKS, committedChecks, isObject, loadConfig, readConfig, settingsDigest } from "../config/load.ts";
import type { ChecksConfig } from "../config/load.ts";
import { modelShown } from "../config/models.ts";
import type { ModelRecord } from "../config/models.ts";
import { ompReaders } from "../integrations/omp-harness.ts";
import { budgetSummary, logRecords, readBudgets, tally } from "../loop/budget.ts";
import { clearSteps, landedOf, loadRecords, outcomeOf, stepLines } from "../loop/records.ts";
import type { LogRecord } from "../loop/records.ts";
import { isEnoent, messageOf } from "../loop/types.ts";
import type { ChecksState } from "../loop/main-check.ts";
import { endedScopes, readScopes } from "../loop/scopes.ts";
import { checkTimes, readTimes, SLOWER, timesFile } from "../publish/check-times.ts";
import { inLine, precheckDir, repoName, verifyDir, verifyHeld, verifyHolder, verifyState, verifyTime } from "../publish/checks.ts";
import { PUSH_RETRY } from "../publish/published.ts";
import { readJson } from "../runtime/files.ts";
import { ownerAlive } from "../runtime/owner-lock.ts";
import { pidAlive } from "../runtime/process.ts";
import { checkoutOf, projectState, projectsDir } from "../runtime/project-state.ts";
import { dur } from "../runtime/time.ts";
import { readReported, retryLabel, usageLimitOf, usageLimitText } from "./reported.ts";
import type { Reported } from "./reported.ts";
import { sourceLine, sourceState } from "../issues/sources.ts";
import { taskLine, taskRows } from "../loop/tasks.ts";
import { runCommand } from "../runtime/command.ts";
import type { CommandResult, RunCommand } from "../runtime/command.ts";

// A slim row of one session of an issue, what the block's issue history reads.
export interface IssueRow {
	runId?: string; role?: LogRecord["role"]; cause: string | null; start?: string; end?: string; exit?: number; interrupted?: boolean; status?: string;
	work: unknown; labels?: string[]; omp: { cost: number | null | undefined } | null; handoff: { reported: unknown; acceptance: unknown } | null;
}
export interface History { records: LogRecord[]; unreadable: string[]; issues?: Record<string, IssueRow[]> }

// A publish record (published/<sha>.json, an epic issue's integrated/<sha>.json) or, for work whose record is missing, push "unknown".
export interface Publish {
	sha: string | null; push?: string; at?: string; remote?: string; branch?: string; error?: string; target?: string; epic?: string; resolvedBy?: string;
	[key: string]: unknown;
}
export type Logged = LogRecord & { publish: Publish | null };

// The loop wrote these files itself: a line or file is a record when it is an object, and each field is read defensively.
const isLogRecord = (v: unknown): v is LogRecord => isObject(v);
const isPublish = (v: unknown): v is Publish & { sha: string } => isObject(v) && typeof v.sha === "string" && v.sha !== "" && (v.push === undefined || typeof v.push === "string");
const isChecks = (v: unknown): v is Partial<ChecksState> => isObject(v);

// loop.lock/board.json as the loop saves it (saveBoard in src/loop/loop.ts): the fields the text report reads are typed, the rest ride along into --json.
interface Board {
	draining?: unknown; paused?: unknown; idle?: unknown; waitingForWindow?: unknown; held?: string | null; waits?: unknown; queue?: unknown; checking?: unknown; waitingOnYou?: unknown;
	lock?: { holder?: string | null } | null; infra?: number; done?: unknown; boost?: unknown; alerts?: Record<string, unknown>;
	merging?: { id: string; pr?: { number?: number; url?: string } | null; state?: string; approvers?: string[] }[];
	runs?: { id: string; sessions?: { id: string; role: string; state: string }[] | null }[];
}
const isBoard = (v: unknown): v is Board => isObject(v);

type Exec = (cmd: string[]) => Promise<CommandResult>;


// The last count records of the log, newest first; with ids, also issues: { [id]: that issue's records, oldest
// first, slimmed to what the block's issue history reads }. A torn line is unreadable only within the last count.
// Status runs this on every poll, so the issues pass parses only lines that contain a wanted id as a JSON string
// (want.has still decides); a wanted id that isn't a string (none the loop writes) makes it parse every line.
export function history(dir: string, count: number, ids: Iterable<string> | null = null): History {
	const file = join(dir, "log.jsonl"), records: LogRecord[] = [], unreadable: string[] = [];
	let text: string;
	try { text = readFileSync(file, "utf8"); } catch (e) {
		if (!isEnoent(e)) unreadable.push(file);
		return { records, unreadable };
	}
	// ponytail: read the whole log; reverse chunk reads if long histories become slow.
	const lines = text.split("\n");
	for (let i = lines.length - 1; i >= 0 && records.length < count; i--) {
		if (!lines[i].trim()) continue;
		try {
			const record: unknown = JSON.parse(lines[i]);
			if (!isLogRecord(record)) throw new Error("not a session record");
			records.push(record);
		} catch { unreadable.push(`${file}:${i + 1}`); }
	}
	if (!ids) return { records, unreadable };
	const want = new Set<string | undefined>([...ids, ...records.map((r) => r.id)]), issues: Record<string, IssueRow[]> = {};
	const needles = [...want].map((id) => typeof id === "string" ? JSON.stringify(id) : "");
	for (const line of lines) {
		if (!needles.some((n) => line.includes(n))) continue;
		let r: unknown;
		try { r = JSON.parse(line); } catch { continue; }
		if (!isLogRecord(r) || typeof r.id !== "string" || !want.has(r.id)) continue;
		const h = r.handoff;
		(issues[r.id] ??= []).push({ runId: r.runId, role: r.role, cause: r.cause ?? null, start: r.start, end: r.end, exit: r.exit, interrupted: r.interrupted, status: r.status, work: r.work ?? null, labels: r.labels, omp: r.omp ? { cost: r.omp.cost } : null,
			handoff: h ? { reported: h.reported ?? null, acceptance: h.acceptance ?? null } : null });
	}
	return { records, unreadable, issues };
}
// The evaluations (evaluator sessions) among records, newest first, and the ones that sent their issue back, as the
// slim rows `history --sent-back` lists. message: the evaluator's handoff message (work.attention_msg), or for a record
// logged before the log kept it the last comment's text; null when neither is there.
export function sentBack(records: LogRecord[], limit: number) {
	const evals = records.filter((r) => r.role === "evaluator");
	const back = evals.filter((r) => outcomeOf(r) === "sent back");
	const text = (r: LogRecord) => { const u = r.handoff?.unverified; return String(r.handoff?.message ?? (isObject(u) && isObject(u.lastComment) ? u.lastComment.body : undefined) ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null; };
	return { sentBack: back.length, evaluations: evals.length, rate: evals.length ? back.length / evals.length : null,
		sessions: back.slice(0, limit).map((r) => ({ id: r.id, title: r.title ?? null, end: r.end ?? null, model: modelShown(r, { bare: false }) ?? null, message: text(r) })) };
}
const cost = (omp: LogRecord["omp"]) => typeof omp?.cost === "number" ? `$${omp.cost.toFixed(2)}` : "cost unknown";
// model: the resolved model:effort an omp role ran as, else @role (modelShown), and the omp preset it was started on when
// one was configured; absent: recorded before roundhouse logged models. The routing tier stays in the run record,
// log.jsonl and --json, not in what a person reads here. A session omp switched to a fallback model on a provider
// failure shows both (modelShown).
const model = (r: ModelRecord & { preset?: string | null }) => { const s = modelShown(r, { bare: false }); return s ? `  model ${s}${r.preset ? ` (preset ${r.preset})` : ""}` : ""; };
// A running session omp is retrying: its provider is failing, not the agent. One held at its provider's usage limit says
// when it resumes.
const retrying = (r: { reported?: Reported | null }) => {
	if (r.reported?.state === "retrying") return `  retrying ${retryLabel(r.reported.retry)} since ${r.reported.since}`;
	const limit = usageLimitOf(r.reported);
	return limit !== null ? `  ${usageLimitText(limit)}` : "";
};
const retryOf = (_p: Publish) => PUSH_RETRY; // records from before roundhouse push name `git push`: the one command is the retry
const pushText = (p: Publish | null | undefined) => {
	if (!p) return "";
	if (p.push === "integrated") return `  integrated into ${p.target} (epic ${p.epic}), not yet on main`;
	const how: Record<string, string> = {
		pushed: `pushed to ${p.remote}`, disabled: "push disabled", already: "already published",
		failed: `push to ${p.remote} failed: ${p.error}. Retry: ${retryOf(p)}`,
		pending: `push to ${p.remote} unknown (interrupted or still running). Retry: ${retryOf(p)}`,
	};
	return `  on main, ${how[p.push ?? ""] ?? "push unknown (no push recorded)"}`;
};
const recentLine = (r: LogRecord & { publish?: Publish | null }) => `  ${r.end ?? ""}  ${r.role} ${r.id}  ${r.interrupted ? "interrupted" : r.exit ? `exit ${r.exit}` : r.status}${pushText(r.publish)}${model(r)}  ${cost(r.omp)}${r.omp?.session ? `  omp ${r.omp.session}` : ""}`;

// A publish record that put its commit on main (push "submitted" is a pull request still open, "returned" one that came
// back, "already" a no-op whose `at` is when it was noticed): its `at` is when the issue reached main.
const LANDED_PUSH = new Set(["pushed", "failed", "pending", "disabled", "merged"]);
const landedAt = (p: Publish) => LANDED_PUSH.has(p.push ?? "") && typeof p.at === "string" && Number.isFinite(Date.parse(p.at));

// roundhouse merge's outcome per published SHA (published/<sha>.json, and an epic's issue's integrated/<sha>.json, which a
// publication of the same SHA overrides; see src/publish/merge.ts), by SHA.
// A failed or pending push counts as pushed once that remote's tracking ref contains the SHA: a
// `git push` by hand updates it (roundhouse push records it itself), and a ref without the SHA never clears it.
// git runs only for a remote that has the ref, all at once: the block polls status on a short deadline.
async function publications(dir: string, common: string, unreadable: string[], exec: Exec): Promise<Map<string, Publish>> {
	const names: string[] = [];
	// Sorted: the file system's listing order varies (sorted on APFS, hashed on ext4), and records whose `at` ties keep it.
	for (const sub of ["integrated", "published"]) {
		const d = join(dir, sub);
		try { names.push(...readdirSync(d).filter((n) => n.endsWith(".json")).sort().map((n) => join(d, n))); } catch (e) { if (!isEnoent(e)) unreadable.push(d); }
	}
	let packed: string | null = null;
	const hasRef = (ref: string) => existsSync(join(common, ref)) || (packed ??= (() => { try { return readFileSync(join(common, "packed-refs"), "utf8"); } catch { return ""; } })()).includes(` ${ref}\n`);
	const found = await Promise.all(names.map(async (f): Promise<(Publish & { sha: string }) | undefined> => {
		let p: unknown;
		try { p = readJson(f, false); } catch { p = null; }
		if (p === false) return; // a merge pruned it since the listing
		if (!isPublish(p) || (LANDED_PUSH.has(p.push ?? "") && !landedAt(p))) return void unreadable.push(f);
		const tracking = `refs/remotes/${p.remote}/main`;
		if ((p.push === "failed" || p.push === "pending") && p.remote && hasRef(tracking)
			&& (await exec(["git", "merge-base", "--is-ancestor", p.sha, tracking])).code === 0) return { ...p, push: "pushed", resolvedBy: tracking };
		return p;
	}));
	const pubs = new Map<string, Publish>();
	for (const p of found) if (p) pubs.set(p.sha, p);
	return pubs;
}
// A finished session's publish: null unless its work landed; then the record for its commit, or push unknown.
const withPublish = (records: LogRecord[], pubs: Map<string, Publish>): Logged[] => records.map((r) => ({ ...r, publish: landedOf(r) ? (r.handoff?.commit ? pubs.get(r.handoff.commit) : undefined) ?? { sha: r.handoff?.commit ?? null, push: "unknown" } : null }));
const unpushedOf = (pubs: Map<string, Publish>) => [...pubs.values()].filter((p) => p.push === "failed" || p.push === "pending").sort((a, b) => String(a.at).localeCompare(String(b.at)));
// The configured limits; a missing or broken config (no loop can run on it) reads as none configured.
const configBudget = (root: string, env: NodeJS.ProcessEnv) => { try { return loadConfig(root, env).budget; } catch { return null; } };
// roundhouse checks' text: each kind with entries, its three windows and how the last 20 runs compare with the 20 before.
const KIND_NAMES: Record<string, string> = { full: "full check (session, main and merge checks)", precheck: "precheck", check: "session check", main: "main check", merge: "merge check" };
// What timesText reads of checkTimes' report (src/publish/check-times.ts).
interface TimesWindow { runs: number; average: number | null; median: number | null; wait: number | null; passRate: number | null; reused: number; interrupted: number; gaveUp: number }
interface KindTimes { week: TimesWindow; last20: TimesWindow; before20: TimesWindow; slower: boolean }
function timesText(times: Record<string, KindTimes>) {
	const win = (label: string, t: TimesWindow) => `  ${label.padEnd(14)}${t.runs ? `${t.runs} run${t.runs === 1 ? "" : "s"}  ${dur(t.average ?? 0)} / ${dur(t.median ?? 0)}  ${Math.round((t.passRate ?? 0) * 100)}% pass` : "no runs"}${t.wait === null ? "" : `  wait ${dur(t.wait)}`}${[t.reused && `${t.reused} reused`, t.interrupted && `${t.interrupted} interrupted`, t.gaveUp && `${t.gaveUp} gave up`].filter(Boolean).map((s) => `  ${s}`).join("")}`;
	const kinds = Object.entries(times).filter(([, k]) => k.week.runs || k.last20.runs || k.week.reused || k.week.interrupted || k.week.gaveUp);
	if (!kinds.length) return "No check times recorded.";
	return [`Check times (runs: average / median run time, pass rate; wait: average in line; slower: last 20's median ${SLOWER}x the 20 before's or more):`,
		...kinds.flatMap(([kind, k]) => [KIND_NAMES[kind] ?? kind, win("last 7 days", k.week), win("last 20 runs", k.last20), win("20 before", k.before20),
			...(k.last20.runs && (k.before20.median ?? 0) > 0 ? [`  last 20 vs 20 before: median ${(k.last20.median ?? 0) >= (k.before20.median ?? 0) ? "+" : ""}${Math.round(((k.last20.median ?? 0) / (k.before20.median ?? 0) - 1) * 100)}%${k.slower ? "  slower" : ""}`] : [])])].join("\n");
}

// The checkout's state dir, for a read. With no usable state, dir names a path no state dir has (it reads as nothing recorded,
// and nothing is made there) and problem says why and the next step.
async function located(exec: Exec, cwd: string, env: NodeJS.ProcessEnv) {
	const checkout = await checkoutOf(exec, cwd, env);
	if (!checkout) throw new Error("Run roundhouse inside a git repository.");
	const s = await projectState(checkout, { env, run: exec });
	return { common: checkout.common, root: checkout.root, dir: s.ok ? s.dir : join(projectsDir(env), "-"), problem: s.ok ? null : { why: s.why, next: s.next } };
}

// Reads saved state only; returns the text report (or JSON) and whether every state file was readable.
async function status(exec: Exec, cwd: string, json: boolean, env: NodeJS.ProcessEnv, alive: (pid: unknown) => boolean): Promise<{ text: string; ok: boolean }> {
	const { common, root, dir, problem } = await located(exec, cwd, env);
	const { records, unreadable } = loadRecords(join(dir, "runs"));
	const stateJson = (file: string, fallback: unknown = null): unknown => {
		try { return readJson(file, fallback); } catch { unreadable.push(file); return fallback; }
	};
	const ownerFile = join(dir, "loop.lock/owner.json"), ownerRaw = stateJson(ownerFile), owner = isObject(ownerRaw) ? ownerRaw : null;
	const running = unreadable.includes(ownerFile) ? null : ownerAlive(owner);
	const omp = ompReaders(env);
	const sessions = records.sort((a, b) => a.start - b.start).map((r) => { const steps = omp.steps(r); return { ...r, omp: omp.spent(r), reported: readReported(r.stateFile), ...(steps && { steps }) }; });
	const ref = await exec(["git", "rev-parse", "--verify", "--quiet", "refs/heads/main"]);
	if (ref.code && ref.code !== 1) throw new Error(ref.err || "Cannot read main.");
	const checksRaw = stateJson(join(dir, "checks.json"), {});
	const checks: Partial<ChecksState> = isChecks(checksRaw) ? checksRaw : {};
	const result = checks.results?.[ref.out];
	const main = { sha: ref.out || null, status: result?.status ?? "unknown", checkedAt: result?.at ?? null, repair: checks.repair ?? null };
	// the block's Recent section keeps up to 100 finished sessions (towerView's DOCK); the text report lists 5
	const recent = history(dir, 100, records.map((r) => r.id));
	unreadable.push(...recent.unreadable);
	const pubs = await publications(dir, common, unreadable, exec);
	// What the running loop saved (owner.json, board.json); null unless it's running, never a stopped loop's leftovers.
	const boardRaw = running ? stateJson(join(dir, "loop.lock/board.json")) : null, board = isBoard(boardRaw) ? boardRaw : null;
	const live = <T>(v: T) => (running ? v ?? null : null);
	// a bad checks reads as the default here: the loop refuses to start on it and roundhouse verify runs nothing on it
	let checkConfig: ChecksConfig = CHECKS;
	try { const committed = readJson(join(root, CONFIG), {}), found = committedChecks(isObject(committed) ? committed.checks : undefined, env); if ("checks" in found) checkConfig = found.checks; } catch {}
	const own = readBudgets(dir); // limits set with roundhouse reply --budget
	const config = (() => { try { const { config, sources } = readConfig(root, env); return { effective: config, sources, error: undefined }; } catch (e) { return { effective: undefined, sources: undefined, error: messageOf(e) }; } })();
	const logged = logRecords(join(dir, "log.jsonl")); // each Run's spend
	const startRaw = running === false ? stateJson(join(dir, "start-error.json")) : null, startError = isObject(startRaw) ? startRaw : null;
	const state = {
		running, pid: owner?.pid ?? null, slots: live(owner?.slots), session: live(owner?.session),
		// the running loop's run (its start, owner.json run): what roundhouse --run … --owner takes, so a control decided under one
		// loop is refused under another
		run: live(owner?.run),
		// the hash of the code the running loop started with (toolHash): roundhouse tower compares it with its own install's
		hash: live(owner?.hash),
		// whether the settings now (the user config and the main checkout's .roundhouse/config.json, as the loop reads them) differ
		// from the ones the running loop started with (owner.json settings: settingsDigest): it reads them only at start, so a
		// restart applies the change; null with no loop running, an owner from before, or settings that don't load now
		settingsChanged: running && typeof owner?.settings === "string" && config.effective ? settingsDigest(config.effective) !== owner.settings : null,
		// whether the running loop schedules work across the project (false: it runs only Runs, run --issue); an owner from before says nothing
		continuous: live(owner?.continuous ?? true),
		// the active Runs (src/loop/scopes.ts), loop or not: { id, kind, issue, models, plan, at, revision, paused, stopping (and
		// an epic Run's workers and members) }, with owner (the running loop's run, null without one), spend (its logged
		// sessions: { usd, unknown, sessions }) and sessions (role, state) while a loop runs
		runs: readScopes(dir).scopes.map((s) => ({ ...s, owner: live(owner?.run), spend: tally(logged.filter((r) => r.scope === s.id)), sessions: board?.runs?.find((r) => r.id === s.id)?.sessions ?? null })),
		// the ended Runs, newest first (at most 20), as scopes/ended keeps them: the Run as it ended, with ended, outcome, spend
		// and publication ({ state, target })
		endedRuns: endedScopes(dir),
		draining: live(board?.draining), paused: live(board?.paused), idle: live(board?.idle), waitingForWindow: live(board?.waitingForWindow), held: live(board?.held), waits: live(board?.waits), queue: live(board?.queue), checking: live(board?.checking), waitingOnYou: live(board?.waitingOnYou),
		lock: live(board?.lock), infra: live(board?.infra), done: live(board?.done),
		// the capacity boost on offer (the loop's projection: what more workers would start now, while only its slots hold
		// them back): { slots, busy, starts: [{ role, id, title }], waits: [{ id, title, why, with? }] }, else null
		boost: live(board?.boost),
		// issues whose submitted pull request (publish "merge-request") the loop follows: [{ id, title, pr: { number, url }, state, wait ("approval", "merge" or null), approvers, since }]
		merging: live(board?.merging),
		// the verification slots (roundhouse verify): who runs a check and who waits for one, loop or not, in the scope
		// the main checkout's .roundhouse/config.json gives (another repo's too, in machine scope)
		verify: verifyState(verifyDir(dir, checkConfig, env), { ...checkConfig, repo: repoName(common), common: common, alive }),
		// the precheck's own line (roundhouse verify --pre: this repo's, one at a time): a session that runs it is verifying too
		precheck: verifyState(precheckDir(dir), { concurrent: 1, scope: "repo", repo: repoName(common), common: common, alive }),
		// why the last start failed ({at, error}), saved by the loop until one gets through startup; null while one runs
		startError: running === false ? startError : null,
		main,
		// a record's own alerted is whatever it was when last saved; alert is the board's, now
		active: sessions.filter((r) => !["blocked", "recovery"].includes(r.state)).map(({ alerted, ...r }) => ({ ...r, alert: live(board?.alerts?.[r.runId]) })),
		// a blocked run carries the steps that clear it, as the loop's feed gives them
		pending: sessions.filter((r) => ["blocked", "recovery"].includes(r.state)).map((r) => (r.state === "blocked" ? { ...r, clear: clearSteps(r, join(dir, "runs", `${r.runId}.json`)) } : r)),
		// why there is no state to read (and the next step), else null: roundhouse init or upgrade
		stateProblem: problem,
		unreadable, recent: withPublish(recent.records, pubs),
		// when each issue the publish records say reached main did (their `at`); towerView counts them per day
		landings: [...pubs.values()].filter(landedAt).map((p) => p.at),
		// every log record of the issues above (active, pending, recent), oldest first: the block's issue history
		issues: recent.issues,
		// publications on main whose push failed or never finished, oldest first, until a push carries them
		unpushed: unpushedOf(pubs),
		// completed (logged) vs active (saved records) spend, limits and headroom; run while a loop runs. Limits as the config says now.
		budget: budgetSummary(join(dir, "log.jsonl"), configBudget(root, env), { run: running && typeof owner?.run === "number" ? owner.run : null, records: sessions, ids: [...sessions, ...recent.records].flatMap((r) => r.id ?? []).concat(Object.keys(own)), own }),
		// the effective config (the user config under .roundhouse/config.json) and each top-level key's source, or why it can't be read
		config,
		// the source's last sync pass, the loop's or a hand-run roundhouse sync's (src/issues/sources.ts): { at, ok, error, mirrors,
		// since }; null without a configured source
		source: config.effective?.source ? sourceState(dir) : null,
		// each configured task (src/loop/tasks.ts): { name, every, at, last (its last run's record, null if none), next (ms) }
		tasks: taskRows(config.effective?.tasks, dir, Number(env.ROUNDHOUSE_NOW) || Date.now()),
		// roundhouse verify's recorded check times, per kind (src/publish/check-times.ts checkTimes): the block's Check column reads `full`
		times: checkTimes(readTimes(timesFile(dir)), Number(env.ROUNDHOUSE_NOW) || Date.now()),
	};
	if (json) return { text: JSON.stringify(state, null, 2), ok: !unreadable.length };
	const now = Date.now(), v = state.verify, here = v.common ?? "";
	const held = verifyHeld(v, (h) => `${verifyHolder(h, here)} (${verifyTime(h, now)})`);
	const lines = [
		`Loop: ${running === null ? "unknown (unreadable lock)" : running ? `running (pid ${owner?.pid}${state.continuous === false ? ", scheduling off: Runs only" : state.slots ? `, ${state.slots} slots` : ""}${state.session ? `, tabs in Tern session ${state.session}` : ""}${state.draining ? ", draining" : ""}${state.paused ? ", paused" : ""}${state.waitingForWindow ? ", waiting for a Tern window" : ""}${state.lock ? `, lock ${state.lock.holder ?? "free"}` : ""}${state.infra ? `, ${state.infra} infra failures` : ""})` : "stopped; saved sessions may still be running"}`,
		...state.runs.map((r) => `Run: ${r.kind === "epic" ? `epic ${r.issue} (${r.members?.length ?? 0} issues, ${r.workers} worker${r.workers === 1 ? "" : "s"})` : r.issue}  ${r.id}${r.stopping ? "  stopping" : r.paused ? "  paused" : ""}  generator ${r.models?.generator ?? "project model"}, evaluator ${r.models?.evaluator ?? "project model"}  ${r.plan.integration}/${r.plan.publish} into ${r.plan.root ? `main as ${r.plan.branch}` : r.plan.base}${r.sessions?.length ? `  ${r.sessions.map((s: { id: string; role: string; state: string }) => `${s.id} ${s.role} ${s.state}`).join(", ")}` : running ? "  waiting" : ""}`),
		...(problem ? [`No state: ${problem.why}. ${problem.next}`] : []),
		...(state.startError ? [`Last start failed: ${state.startError.error}`] : []),
		...(state.held ? [`Held: ${state.held}`] : []),
		`Main: ${main.sha?.slice(0, 12) ?? "missing"}  ${main.status}${main.repair ? `  repair ${main.repair.issue}` : ""}`,
		...(state.source ? [`Source: ${sourceLine(state.source, now)}`] : []),
		// mcpServers as the next loop start reads it (a running loop keeps what it started with)
		...(config.effective ? [`MCP servers: ${config.effective.mcpServers ? `sessions load only ${config.effective.mcpServers.join(", ")} (this limits MCP discovery, not what a session's shell can reach)` : "sessions load every server omp discovers (mcpServers not set)"}`] : []),
		...state.tasks.map((t) => taskLine(t, now)),
		`Verification: ${v.holders.length ? v.holders.map((h) => `${verifyHolder(h, here)} runs the check · ${verifyTime(h, now)}`).join("; ") : "free"}${v.waiting.map((w) => `; ${verifyHolder(w, here)} waits for the check, ${inLine(w.position)} · ${verifyTime(w, now)} · ${held}`).join("")}`,
		...state.unpushed.map((p) => `Unpushed: ${p.sha?.slice(0, 12)} (${p.branch}) is on main; ${p.push === "failed" ? `its push to ${p.remote} failed: ${p.error}` : `its push to ${p.remote} was interrupted or is still running`}. Retry: ${retryOf(p)}`),
		...(state.merging ?? []).map((m) => `Merging: ${m.id}  ${m.pr ? `pull request #${m.pr.number}${m.pr.url ? ` ${m.pr.url}` : ""}` : "no pull request"}  ${m.state}${m.approvers?.length ? ` (${m.approvers.join(", ")} can approve)` : ""}`),
		`Saved sessions: ${state.active.length} active, ${state.pending.length} pending`,
		...sessions.flatMap((r) => [`  ${r.state}  ${r.role} ${r.id}  ${r.title ?? r.id}${r.reason || r.lockPending ? ` — ${r.reason ?? r.lockPending}` : ""}${model(r)}${retrying(r)}${r.omp?.session ? `  omp ${r.omp.session} (${cost(r.omp)})` : ""}`,
			...(r.state === "blocked" ? stepLines(clearSteps(r, join(dir, "runs", `${r.runId}.json`))).map((l) => `      ${l}`) : [])]),
		...unreadable.map((file) => `  Unreadable state: ${file}`),
		"Recent sessions:",
		state.recent.length ? state.recent.slice(0, 5).map(recentLine).join("\n") : "  None recorded.",
		"Budget (limits gate launches and drain the loop; running sessions are never stopped):",
		`  run: ${state.budget.run ? state.budget.run.text : "no loop running"}`,
		...Object.entries(state.budget.issues).map(([id, b]) => `  ${id}: ${b.text}`),
	];
	return { text: lines.join("\n"), ok: !unreadable.length };
}

// roundhouse status | history | checks (argv as after `roundhouse`): returns the exit code; prints through stdout/stderr and runs
// its commands in cwd with env through run, so tests run it in-process (test/support/loop-harness.js). alive(pid) is the
// liveness verifyState counts holders and waiters by (test/support/verify-harness.js's verifies have no process of their own).
export interface StatusDeps {
	argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; alive?: (pid: unknown) => boolean;
	sleep?: (ms: number) => Promise<unknown>; stdout?: (text: string) => void; stderr?: (text: string) => void;
}

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, alive = pidAlive, sleep = Bun.sleep, stdout = console.log, stderr = console.error }: StatusDeps): Promise<number> {
	const exec = (cmd: string[]) => run(cmd, { cwd, env });
	const command = argv[0];
	const usage = command === "history" ? "usage: roundhouse history [--sent-back] [--limit N] [--json]" : command === "checks" ? "usage: roundhouse checks [--json]" : "usage: roundhouse status [--json | --watch [--interval SECONDS]]";
	let json = false, limit = 10, watch = false, interval: number | null = null, back = false;
	try {
		for (let i = 1; i < argv.length; i++) {
			const arg = argv[i];
			if (arg === "--help" || arg === "-h") { stdout(usage); return 0; }
			if (arg === "--json") json = true;
			else if (arg === "--watch" && command === "status") watch = true;
			else if (arg === "--interval" && command === "status") {
				const value = Number(argv[++i]);
				if (!(value >= 0.5) || !Number.isFinite(value)) throw new Error(usage); // under 0.5 s a redraw is a hot loop
				interval = value;
			} else if (arg === "--sent-back" && command === "history") back = true;
			else if (arg === "--limit" && command === "history") {
				const value = argv[++i];
				if (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error(usage);
				limit = Number(value);
			} else throw new Error(usage);
		}
		// A redrawing screen isn't a JSON stream; poll `status --json` instead.
		if (watch && json) throw new Error("status --watch can't be combined with --json; poll `roundhouse status --json` instead.");
		if (interval !== null && !watch) throw new Error(usage);
	} catch (e) { stderr(messageOf(e)); return 2; }
	try {
		if (command === "history" || command === "checks") {
			const { common, dir } = await located(exec, cwd, env);
			if (command === "checks") {
				const times = checkTimes(readTimes(timesFile(dir)), Number(env.ROUNDHOUSE_NOW) || Date.now());
				stdout(json ? JSON.stringify(times, null, 2) : timesText(times));
				return 0;
			}
			if (back) {
				// the rate is over every evaluation in the log; --limit only caps the listed sessions
				const { records, unreadable } = history(dir, Infinity);
				const r = sentBack(records, limit);
				stdout(json ? JSON.stringify(r, null, 2) : [!r.evaluations ? "no evaluations" : `${r.sentBack} of ${r.evaluations} evaluations sent back (${Math.round((r.rate ?? 0) * 100)}%)`,
					...r.sessions.map((s) => `  ${s.end ?? ""}  ${s.id}  ${s.title ?? s.id}${s.model ? `  model ${s.model}` : ""}\n      ${s.message ?? "no message recorded"}`)].join("\n"));
				for (const file of unreadable) stderr(`Unreadable history: ${file}`);
				return unreadable.length ? 1 : 0;
			}
			const { records, unreadable } = history(dir, limit);
			const recent = withPublish(records, await publications(dir, common, unreadable, exec));
			stdout(json ? JSON.stringify(recent, null, 2) : recent.length ? recent.map(recentLine).join("\n") : "No finished sessions recorded.");
			for (const file of unreadable) stderr(`Unreadable history: ${file}`);
			return unreadable.length ? 1 : 0;
		} else if (watch) {
			// Redraws until Ctrl-C (default SIGINT exit). A failed read is shown in place and retried next tick.
			for (;;) {
				let text: string;
				try { text = (await status(exec, cwd, json, env, alive)).text; } catch (e) { text = messageOf(e); }
				stdout(`\x1b[H\x1b[2J${text}\n\nEvery ${interval ?? 2}s, ${new Date().toLocaleTimeString()}. Ctrl-C to stop.`);
				await sleep((interval ?? 2) * 1000);
			}
		} else {
			const { text, ok } = await status(exec, cwd, json, env, alive);
			stdout(text);
			return ok ? 0 : 1;
		}
	} catch (e) {
		if (json) stdout(JSON.stringify({ error: messageOf(e) })); else stderr(messageOf(e));
		return 1;
	}
}
