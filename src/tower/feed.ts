// The tower's Feed: each project's loop feed entries (feed.jsonl's tail, collect.ts's readFeed) as timeline rows, which
// the dashboard's Activity list (overview.ts's activityOf) shows across the projects. Pure, on the facts
// src/tower/facts.ts decides; towerView (src/tower/tower-view.ts) composes it.
import type { Facts } from "./facts.ts";
import type { FeedEntry } from "../status/feed.ts";

// One timeline row (feedRow's fields) and what a repo's feed gives: each row with its entry's time.
export interface FeedRow { key: string; dir: string; day: string; kind: string; issue: string | null; title: string | null; text: string; detail?: string }
export interface FeedItem { at: number; row: FeedRow }
const pad2 = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
// What the loop writes, as a kind (first match), else the level (alert and error: error): each kind's icon, words and
// tone.
const FEED_KINDS: [string, RegExp][] = [
	["landed", /^\S+ landed at [0-9a-f]+\b/],
	["passed", /\bmain passes the check at\b/],
	["failed", /^main fails the check at\b/],
	["approval", /\bwants approval for a tool\b/],
	["claimed", /^▶ (?:generator|evaluator) /],
	["restart", /^roundhouse loop /],
];
export const FEED_KIND: Record<string, { icon: string; words: string; tone: string }> = {
	landed: { icon: "merge", words: "Landed", tone: "success" },
	passed: { icon: "check", words: "Check passed", tone: "success" },
	failed: { icon: "x-circle", words: "Check failed", tone: "error" },
	approval: { icon: "shield-alert", words: "Approval asked", tone: "warning" },
	claimed: { icon: "play", words: "Claimed", tone: "info" },
	restart: { icon: "repeat", words: "Loop restarted", tone: "muted" },
	error: { icon: "warn", words: "Error", tone: "error" },
	warn: { icon: "warn", words: "Warning", tone: "warning" },
	ok: { icon: "check", words: "", tone: "success" },
	info: { icon: "info", words: "", tone: "muted" },
};

// A feed entry e as a row: { key (stable while the entry is listed), dir, day (the rule it sits under: Today, Yesterday,
// else its local date; Undated for a bad time), kind, issue, title (the issue's, from the repo's reads, else null), text
// (its first line, the loop's clock and a leading status glyph cut), detail (its further lines, joined; absent with none) }.
function feedRow(e: FeedEntry & { level: string }, key: string, dir: string, title: string | undefined, now: number): FeedRow {
	const at = Date.parse(e.time ?? ""), lines = String(e.text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
	const first = (lines[0] ?? "").replace(/^\d\d:\d\d\s+/, "");
	const level = e.level === "alert" ? "error" : e.level;
	const kind = FEED_KINDS.find(([, re]) => re.test(first))?.[0] ?? (FEED_KIND[level] ? level : "info");
	const d = Number.isFinite(at) ? new Date(at) : null, t = new Date(now);
	const day = !d ? "Undated" : dayKey(d) === dayKey(t) ? "Today"
		: dayKey(d) === dayKey(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1)) ? "Yesterday" : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
	return { key, dir, day, kind, issue: e.issue ?? null, title: title ?? null, text: first.replace(/^[▶✓✗⏸→↺↻⚑]\s*/u, "").replace(/\s+/g, " "),
		...(lines.length > 1 ? { detail: lines.slice(1).map((l) => l.replace(/^·\s*/, "")).join(" · ") } : {}) };
}

// A repo's feed rows (facts f), each { at (its time, NaN for a bad one), row }. A row's key is its entry's time and its
// place among the entries of the same time, counted from the oldest, so a new entry never renames an older one (the
// dashboard's feed rows keep their elements).
export function feedOf(f: Facts, now: number): FeedItem[] {
	const { entries, dir, titles } = f, sameTime = new Map<string, number>(), keys: string[] = [];
	for (let i = entries.length - 1; i >= 0; i--) {
		const t = entries[i].time ?? "undated", n = sameTime.get(t) ?? 0;
		sameTime.set(t, n + 1);
		keys[i] = n ? `${t}#${n}` : t;
	}
	return entries.map((e, i) => ({ at: Date.parse(e.time ?? ""), row: feedRow(e, keys[i], dir, titles.get(e.issue ?? ""), now) }));
}
