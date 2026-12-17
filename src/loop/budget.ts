// Spend: the run log's cost records, each issue's own budget and the budget refusals and summaries built from them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BOUNDS, isObject, within } from "../config/load.ts";
import { runUsage } from "../integrations/omp-usage.ts";
import { atomicWrite, readJsonSafe } from "../runtime/files.ts";
import type { LogRecord, RunRecord } from "./records.ts";
import { isEnoent } from "./types.ts";

// budget in .roundhouse/config.json: USD per run and per issue, null (or absent) for none.
export interface BudgetLimits { run?: number | null; issue?: number | null }
// Spend a set of sessions added up: usd is null while every cost is unknown.
export interface Tally { usd: number | null; unknown: number; sessions: number }
export interface BudgetScope { id?: string; since?: number }

// USD the sessions in log.jsonl spent (their omp.cost): one issue's (id), or those that ended at or
// after since (ms). A session whose cost is unknown adds nothing; torn lines are skipped.
// ponytail: rereads the whole log per call; index it if the log grows past a few MB.
export function loggedSpend(logFile: string, scope: BudgetScope = {}): number {
	return tally(logRecords(logFile).filter((r) => inScope(r, scope))).usd ?? 0;
}

// An issue's own limit, set by roundhouse reply --budget: <dir>/budgets.json, { "<id>": usd }. It stands in for budget.issue
// for that issue alone. Torn or malformed content reads as none, so an issue falls back to budget.issue.
// ponytail: the reply's write and the loop's prune are each read-then-write with no lock; a prune racing a reply's write in
// the same few microseconds could drop the new entry (the reply is then repeated); lock it if that is ever seen.
const budgetsFile = (dir: string) => join(dir, "budgets.json");

export function readBudgets(dir: string): Record<string, number> {
	const b = readJsonSafe(budgetsFile(dir), {});
	return Object.fromEntries(Object.entries(isObject(b) ? b : {}).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]) && within(e[1], BOUNDS.budget)));
}

export function setBudget(dir: string, id: string, usd: number): void {
	atomicWrite(budgetsFile(dir), JSON.stringify({ ...readBudgets(dir), [id]: usd }, null, 2));
}

// Drops the entries of issues that aren't in open (the ids of the open issues): a closed issue's limit ends with it.
export function pruneBudgets(dir: string, open: string[]): void {
	const all = readBudgets(dir), keep = Object.entries(all).filter(([id]) => open.includes(id));
	if (keep.length !== Object.keys(all).length) atomicWrite(budgetsFile(dir), JSON.stringify(Object.fromEntries(keep), null, 2));
}

// Why an issue isn't launched again for its budget (its own limit, else budget.issue, against what its logged sessions
// spent), or null: the loop's admission and --dry-run say it in the same words. own: the issue's entry in readBudgets.
export function budgetReason(budget: BudgetLimits | null | undefined, logFile: string, id: string, own?: number | null): string | null {
	const cap = own ?? budget?.issue;
	if (cap == null) return null;
	const spent = loggedSpend(logFile, { id });
	return spent >= cap ? `${id}'s sessions spent $${spent.toFixed(2)} of its $${cap.toFixed(2)} budget (${own == null ? "budget.issue" : "its own limit, set with roundhouse reply --budget"})` : null;
}

export function logRecords(logFile: string): LogRecord[] {
	let text: string;
	try { text = readFileSync(logFile, "utf8"); } catch (e) { if (isEnoent(e)) return []; throw e; }
	// Every LogRecord field is optional, so any JSON object is one: a reader checks what it uses.
	return text.split("\n").flatMap((line): LogRecord[] => { try { const r: unknown = JSON.parse(line); return isObject(r) ? [r] : []; } catch { return []; } });
}

const inScope = (r: LogRecord, { id, since }: BudgetScope) => (id === undefined || r.id === id) && (since === undefined || Date.parse(r.end ?? "") >= since);

// Sessions' omp usage: known USD (null when every session's cost is unknown) and how many have no cost.
export function tally(rs: Pick<LogRecord, "omp">[]): Tally {
	let sum = 0, unknown = 0;
	for (const r of rs) if (typeof r.omp?.cost === "number") sum += r.omp.cost; else unknown++;
	return { usd: rs.length && unknown === rs.length ? null : Math.round(sum * 100) / 100, unknown, sessions: rs.length };
}

// What the budget has counted and what is still running, from the same log loggedSpend reads plus the
// saved run records (each with omp: its runUsage, computed here when the record has none). completed: logged sessions; active: records not in the
// log yet (finalize logs a session before it drops its record, so it moves across exactly once). run: the
// running loop's run start (owner.json run), else null for no run summary.
// ids: the issues to summarize. Limits are a launch gate and a drain, not a cap: running sessions keep spending.
// sessions: omp's session directory, for a record whose cost isn't read yet (ompUsage).
export interface BudgetSide { limit: number | null; completed: Tally; active: Tally; incomplete: boolean; headroom: number | null; state: "no limit" | "over" | "reached" | "running past" | "ok"; spentText: string; limitText: string; text: string }
export interface BudgetSummary { limits: { run: number | null; issue: number | null }; run: (BudgetSide & { start: number }) | null; issues: Record<string, BudgetSide> }
export interface BudgetSummaryOptions { run?: number | null; records?: RunRecord[]; ids?: string[]; sessions?: string; own?: Record<string, number> }
export function budgetSummary(logFile: string, budget: BudgetLimits | null | undefined, { run = null, records = [], ids = [], sessions, own = {} }: BudgetSummaryOptions = {}): BudgetSummary {
	const logged = logRecords(logFile), done = new Set(logged.map((r) => r.runId));
	const live = records.filter((r) => !done.has(r.runId)).map((r) => ("omp" in r ? r : { ...r, omp: runUsage(r, sessions) }));
	const summary = (kind: "run" | "issue", limit: number | null, completed: Tally, active: Tally, isOwn = false): BudgetSide => {
		const spent = Math.round(((completed.usd ?? 0) + (active.usd ?? 0)) * 100) / 100;
		const state: BudgetSide["state"] = limit == null ? "no limit" : (completed.usd ?? 0) > limit ? "over" : (completed.usd ?? 0) >= limit ? "reached" : spent >= limit ? "running past" : "ok";
		const s = { limit, completed, active, incomplete: completed.unknown + active.unknown > 0, headroom: limit == null ? null : Math.round((limit - spent) * 100) / 100, state };
		return { ...s, ...budgetText(kind, s, isOwn) };
	};
	return {
		limits: { run: budget?.run ?? null, issue: budget?.issue ?? null },
		run: run == null ? null : { start: run, ...summary("run", budget?.run ?? null, tally(logged.filter((r) => inScope(r, { since: run }))), tally(live)) },
		issues: Object.fromEntries([...new Set(ids)].map((id) => [id, summary("issue", own[id] ?? budget?.issue ?? null, tally(logged.filter((r) => r.id === id)), tally(live.filter((r) => r.id === id)), own[id] != null)])),
	};
}

export const usd = (n: number): string => `$${n.toFixed(2)}`;

// "$1.20", "$1.20+ (1 cost unknown)", "unknown (2 costs unknown)": an unknown cost never reads as $0.
const amount = (t: Tally) => `${t.usd === null ? "unknown" : `${usd(t.usd)}${t.unknown ? "+" : ""}`}${t.unknown ? ` (${t.unknown} cost${t.unknown === 1 ? "" : "s"} unknown)` : ""}`;

// text: the whole summary; spentText and limitText: its two halves, for a narrow card's two rows.
type BudgetCore = Omit<BudgetSide, "spentText" | "limitText" | "text">;
function budgetText(kind: string, s: BudgetCore, isOwn: boolean) {
	const spentText = `${amount(s.completed)} completed, ${amount(s.active)} active`;
	const limitText = budgetLimit(kind, s, isOwn);
	return { spentText, limitText, text: s.limit == null ? `${spentText}; ${limitText}` : `${spentText} of the ${limitText}` };
}

function budgetLimit(kind: string, s: BudgetCore, isOwn: boolean): string {
	if (s.limit == null) return `no ${kind} limit configured`;
	const of = `${usd(s.limit)} ${kind} limit${isOwn ? " for this issue alone (roundhouse reply --budget)" : ""}`;
	// state "ok" means spent < limit, so headroom rounds to $0.00 only when less than a cent is left
	const left = `${s.incomplete ? "at most " : ""}${(s.headroom ?? 0) > 0 ? `${usd(s.headroom ?? 0)} left` : "less than $0.01 left"}${s.incomplete ? " (incomplete: unknown costs not counted)" : ""}`;
	const keeps = kind === "run" ? "running sessions continue and can spend more" : "a running session continues and can spend more";
	if (s.state === "ok") return `${of}; ${left}`;
	if (s.state === "running past") return `${of}; active sessions are past it: ${kind === "run" ? "the loop drains once a finished session's cost is logged" : "the issue isn't launched again once its cost is logged"}; ${keeps}`;
	const where = s.state === "over" ? `over by ${usd(Math.round(((s.completed.usd ?? 0) - s.limit) * 100) / 100)}` : "reached";
	return `${of}; limit ${where}: ${kind === "run" ? "the loop drains, starting no new sessions" : "it isn't launched again and asks you (blocked)"}; ${keeps}`;
}
