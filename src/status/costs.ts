// roundhouse costs [--since <N>d | <YYYY-MM-DD>] [--by day|role|tier|model|issue] [--json | --csv]: read-only; adds up the
// sessions in .git/roundhouse/log.jsonl (omp.cost) per day, role, tier, model or issue. A session whose cost omp never
// reported counts in `unknown`, never as $0, and the average is over the sessions whose cost is known. main(deps) (argv as
// after `roundhouse`, so argv[0] is "costs") returns the exit code, so tests run it in-process.
import { join } from "node:path";
import { modelShown } from "../config/models.ts";
import { landedOf } from "../loop/records.ts";
import { runCommand } from "../runtime/command.ts";
import { history } from "./status.ts";

const usage = "usage: roundhouse costs [--since <N>d | <YYYY-MM-DD>] [--by day|role|tier|model|issue] [--json | --csv]";
const BY = ["day", "role", "tier", "model", "issue"];
const DAY = 86400000;
const pad = (n) => String(n).padStart(2, "0");
const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const round = (n) => Math.round(n * 1e6) / 1e6; // 0.1 + 0.2 stays 0.3
const usd = (n) => n === null ? "n/a" : `$${n.toFixed(2)}`;
const csvCell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

// --since N d: the last N days from now; a date: that local midnight on. null: not a window.
function parseSince(value, now) {
	const days = /^(\d+)d$/.exec(value);
	if (days) return Number(days[1]) >= 1 ? now - Number(days[1]) * DAY : null;
	const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!date) return null;
	const t = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
	return localDay(t) === value ? t.getTime() : null; // 2026-02-30 rolls over to March: not a date
}

const keyOf = {
	day: (r, t) => localDay(t),
	role: (r) => r.role ?? "unknown",
	tier: (r) => r.tier || "unrouted",
	model: (r) => modelShown(r, { bare: false }) || `@${r.role}`,
	issue: (r) => r.id,
};

function summarize(records, by, since) {
	const groups = new Map();
	const total = { sessions: 0, cost: 0, unknown: 0 };
	for (const r of records.slice().reverse()) { // oldest first: an issue's title is its latest record's
		const t = Date.parse(r.end ?? r.start);
		if (!(t >= since)) continue;
		const key = keyOf[by](r, t);
		const g = groups.get(key) ?? { key, ...(by === "issue" ? { title: null, landed: false } : {}), sessions: 0, cost: 0, unknown: 0 };
		groups.set(key, g);
		const known = typeof r.omp?.cost === "number" && Number.isFinite(r.omp.cost);
		for (const x of [g, total]) { x.sessions++; if (known) x.cost += r.omp.cost; else x.unknown++; }
		if (by === "issue") { g.title = r.title ?? g.title; g.landed ||= landedOf(r); }
	}
	const finish = (x) => ({ ...x, cost: round(x.cost), average: x.sessions > x.unknown ? round(x.cost / (x.sessions - x.unknown)) : null });
	const rows = [...groups.values()].map(finish);
	rows.sort(by === "issue" ? (a, b) => b.cost - a.cost || (a.key < b.key ? -1 : 1) : (a, b) => (a.key < b.key ? -1 : 1));
	return { rows, total: finish(total) };
}

const COLUMNS = (by) => [by, ...(by === "issue" ? ["title", "landed"] : []), "sessions", "cost", "average", "unknown"];
const cells = (row, by) => [row.key, ...(by === "issue" ? [row.title ?? "", row.landed] : []), row.sessions, row.cost, row.average ?? "", row.unknown];

function table(by, rows, total) {
	const head = COLUMNS(by).map((c) => c === "average" ? "avg" : c === "unknown" ? "cost unknown" : c);
	const body = [...rows, { ...total, key: "total", ...(by === "issue" ? { title: "", landed: "" } : {}) }].map((row) => {
		const c = cells(row, by);
		return c.map((v, i) => head[i] === "cost" || head[i] === "avg" ? usd(v === "" ? null : v) : head[i] === "landed" ? (v === "" ? "" : v ? "landed" : "open") : String(v));
	});
	const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
	const line = (r) => r.map((v, i) => /^(sessions|cost|avg|cost unknown)$/.test(head[i]) ? v.padStart(widths[i]) : v.padEnd(widths[i])).join("  ").trimEnd();
	return [line(head), ...body.map(line)].join("\n");
}

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error }) {
	let by = "day", sinceArg = "7d", json = false, csv = false;
	const now = Number(env.ROUNDHOUSE_NOW) || Date.now();
	let since;
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") { stdout(usage); return 0; }
		if (arg === "--json") json = true;
		else if (arg === "--csv") csv = true;
		else if (arg === "--by" && BY.includes(argv[i + 1])) by = argv[++i];
		else if (arg === "--since" && argv[i + 1] !== undefined) sinceArg = argv[++i];
		else { stderr(usage); return 2; }
	}
	since = parseSince(sinceArg, now);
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
	} catch (e) { stderr(e.message); return 1; }
}
