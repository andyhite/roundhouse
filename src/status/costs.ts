// roundhouse costs [--since <N>d | <YYYY-MM-DD>] [--by day|role|tier|model|issue] [--json | --csv]: read-only; adds up the
// sessions in .git/roundhouse/log.jsonl (omp.cost) per day, role, tier, model or issue. A session whose cost omp never
// reported counts in `unknown`, never as $0, and the average is over the sessions whose cost is known. main(deps) (argv as
// after `roundhouse`, so argv[0] is "costs") returns the exit code, so tests run it in-process.
import { join } from "node:path";
import { modelShown } from "../config/models.ts";
import { landedOf } from "../loop/records.ts";
import type { LogRecord } from "../loop/records.ts";
import { runCommand } from "../runtime/command.ts";
import type { RunCommand } from "../runtime/command.ts";
import { history } from "./status.ts";

const usage = "usage: roundhouse costs [--since <N>d | <YYYY-MM-DD>] [--by day|role|tier|model|issue] [--json | --csv]";
type By = "day" | "role" | "tier" | "model" | "issue";
const BY: readonly By[] = ["day", "role", "tier", "model", "issue"];
const isBy = (v: string | undefined): v is By => BY.some((b) => b === v);
const DAY = 86400000;
const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (t: number | Date) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const round = (n: number) => Math.round(n * 1e6) / 1e6; // 0.1 + 0.2 stays 0.3
const usd = (n: number | null) => n === null ? "n/a" : `$${n.toFixed(2)}`;
const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

// What a group of sessions adds up to; an issue's group also carries its title and whether it landed ("" in the total row).
interface Tally { sessions: number; cost: number; unknown: number }
interface Group extends Tally { key: string; title?: string | null; landed?: boolean | "" }
interface Row extends Group { average: number | null }
type Cell = string | number | boolean | null;
// --since N d: the last N days from now; a date: that local midnight on. null: not a window.
function parseSince(value: string, now: number): number | null {
	const days = /^(\d+)d$/.exec(value);
	if (days) return Number(days[1]) >= 1 ? now - Number(days[1]) * DAY : null;
	const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!date) return null;
	const t = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
	return localDay(t) === value ? t.getTime() : null; // 2026-02-30 rolls over to March: not a date
}

const keyOf: Record<By, (r: LogRecord, t: number) => string> = {
	day: (_r, t) => localDay(t),
	role: (r) => r.role ?? "unknown",
	tier: (r) => r.tier || "unrouted",
	model: (r) => modelShown(r, { bare: false }) || `@${r.role}`,
	issue: (r) => String(r.id),
};

function summarize(records: LogRecord[], by: By, since: number): { rows: Row[]; total: Row } {
	const groups = new Map<string, Group>();
	const total: Tally = { sessions: 0, cost: 0, unknown: 0 };
	for (const r of records.slice().reverse()) { // oldest first: an issue's title is its latest record's
		const t = Date.parse(r.end ?? r.start ?? "");
		if (!(t >= since)) continue;
		const key = keyOf[by](r, t);
		const g: Group = groups.get(key) ?? { key, ...(by === "issue" ? { title: null, landed: false } : {}), sessions: 0, cost: 0, unknown: 0 };
		groups.set(key, g);
		const cost = r.omp?.cost, spent = typeof cost === "number" && Number.isFinite(cost) ? cost : null;
		for (const x of [g, total]) { x.sessions++; if (spent !== null) x.cost += spent; else x.unknown++; }
		if (by === "issue") { g.title = r.title ?? g.title; g.landed ||= landedOf(r); }
	}
	const finish = <T extends Tally>(x: T) => ({ ...x, cost: round(x.cost), average: x.sessions > x.unknown ? round(x.cost / (x.sessions - x.unknown)) : null });
	const rows = [...groups.values()].map(finish);
	rows.sort(by === "issue" ? (a, b) => b.cost - a.cost || (a.key < b.key ? -1 : 1) : (a, b) => (a.key < b.key ? -1 : 1));
	return { rows, total: { ...finish(total), key: "total" } };
}

const COLUMNS = (by: By) => [by, ...(by === "issue" ? ["title", "landed"] : []), "sessions", "cost", "average", "unknown"];
const cells = (row: Row, by: By): Cell[] => [row.key, ...(by === "issue" ? [row.title ?? "", row.landed ?? ""] : []), row.sessions, row.cost, row.average ?? "", row.unknown];

function table(by: By, rows: Row[], total: Row): string {
	const head = COLUMNS(by).map((c) => c === "average" ? "avg" : c === "unknown" ? "cost unknown" : c);
	const body = [...rows, { ...total, key: "total", ...(by === "issue" ? { title: "", landed: "" as const } : {}) }].map((row) => {
		const c = cells(row, by);
		return c.map((v, i) => head[i] === "cost" || head[i] === "avg" ? usd(typeof v === "number" ? v : null) : head[i] === "landed" ? (v === "" ? "" : v ? "landed" : "open") : String(v));
	});
	const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
	const line = (r: string[]) => r.map((v, i) => /^(sessions|cost|avg|cost unknown)$/.test(head[i]) ? v.padStart(widths[i]) : v.padEnd(widths[i])).join("  ").trimEnd();
	return [line(head), ...body.map(line)].join("\n");
}

export interface CostsDeps { argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdout?: (text: string) => void; stderr?: (text: string) => void }

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error }: CostsDeps): Promise<number> {
	let by: By = "day", sinceArg = "7d", json = false, csv = false;
	const now = Number(env.ROUNDHOUSE_NOW) || Date.now();
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i], next = argv[i + 1];
		if (arg === "--help" || arg === "-h") { stdout(usage); return 0; }
		if (arg === "--json") json = true;
		else if (arg === "--csv") csv = true;
		else if (arg === "--by" && isBy(next)) { by = next; i++; }
		else if (arg === "--since" && next !== undefined) { sinceArg = next; i++; }
		else { stderr(usage); return 2; }
	}
	const since = parseSince(sinceArg, now);
	if (since === null || (json && csv)) { stderr(usage); return 2; }
	try {
		const common = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
		if (common.code) throw new Error(common.err || "Run roundhouse inside a git repository.");
		const { records, unreadable } = history(join(common.out, "roundhouse"), Infinity);
		const { rows, total } = summarize(records, by, since);
		const sinceText = new Date(since).toISOString();
		if (json) stdout(JSON.stringify({ since: sinceText, by, rows, total }, null, 2));
		else if (csv) stdout([COLUMNS(by), ...rows.map((r) => cells(r, by)), cells({ ...total, key: "total", title: "", landed: "" }, by)].map((r) => r.map(csvCell).join(",")).join("\n"));
		else stdout(rows.length ? table(by, rows, total) : records.length || unreadable.length ? `No sessions since ${localDay(since)}.` : "No finished sessions recorded.");
		for (const file of unreadable) stderr(`Unreadable history: ${file}`);
		return unreadable.length ? 1 : 0;
	} catch (e) { stderr(e instanceof Error ? e.message : String(e)); return 1; }
}
