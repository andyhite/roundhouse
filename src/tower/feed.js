// The tower's Feed: each project's loop feed entries (feed.jsonl's tail, collect.js's readFeed) as timeline rows, the
// landings charts from its status's landings, and the dashboard's Feed tab (shellFeedOf). Pure, on the facts
// src/tower/facts.js decides; towerView (src/tower/tower-view.js) composes it.

// Feed shows FEED_PAGE entries more at a time.
const FEED_PAGE = 50;
// Issues that reached main are charted over the LANDED_DAYS days ending with now's.
const LANDED_DAYS = 7;
const pad2 = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const clockOf = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

// What the loop writes, as a kind (first match), else the level (alert and error: error): each kind's icon, words and
// tone, and status (error for a failed check and an error, else done).
const FEED_KINDS = [
	["landed", /^\S+ landed at [0-9a-f]+\b/],
	["passed", /\bmain passes the check at\b/],
	["failed", /^main fails the check at\b/],
	["approval", /\bwants approval for a tool\b/],
	["claimed", /^▶ (?:generator|evaluator) /],
	["restart", /^roundhouse loop /],
];
const FEED_KIND = {
	landed: { icon: "merge", words: "Landed", tone: "success" },
	passed: { icon: "check", words: "Check passed", tone: "success" },
	failed: { icon: "x-circle", words: "Check failed", tone: "error", status: "error" },
	approval: { icon: "shield-alert", words: "Approval asked", tone: "warning" },
	claimed: { icon: "play", words: "Claimed", tone: "info" },
	restart: { icon: "repeat", words: "Loop restarted", tone: "muted" },
	error: { icon: "warn", words: "Error", tone: "error", status: "error" },
	warn: { icon: "warn", words: "Warning", tone: "warning" },
	ok: { icon: "check", words: "", tone: "success" },
	info: { icon: "info", words: "", tone: "muted" },
};

// A feed entry e as a row: { key (stable while the entry is listed), dir, find (what the text filter searches, lower
// case: the issue's id and title and the whole text), day (the rule it sits under: Today, Yesterday, else its local date;
// Undated for a bad time), clock (HH:MM, else null), kind, warn (level warn, error or alert: the Warn+ filter), landed
// (the Landed filter), issue, title (the issue's, from the repo's reads, else null), text (its first line, the loop's
// clock and a leading status glyph cut), detail (its further lines, joined; absent with none), status }.
function feedRow(e, key, dir, title, now) {
	const at = Date.parse(e.time), lines = String(e.text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
	const first = (lines[0] ?? "").replace(/^\d\d:\d\d\s+/, "");
	const level = e.level === "alert" ? "error" : e.level;
	const kind = FEED_KINDS.find(([, re]) => re.test(first))?.[0] ?? (FEED_KIND[level] ? level : "info");
	const d = Number.isFinite(at) ? new Date(at) : null, t = new Date(now);
	const day = !d ? "Undated" : dayKey(d) === dayKey(t) ? "Today"
		: dayKey(d) === dayKey(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1)) ? "Yesterday" : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
	return { key, dir, find: [e.issue, title, e.text].filter(Boolean).join(" ").toLowerCase(), day, clock: d && clockOf(d), kind, warn: ["warn", "error", "alert"].includes(e.level), landed: kind === "landed",
		issue: e.issue ?? null, title: title ?? null, text: first.replace(/^[▶✓✗⏸→↺↻⚑]\s*/u, "").replace(/\s+/g, " "),
		...(lines.length > 1 ? { detail: lines.slice(1).map((l) => l.replace(/^·\s*/, "")).join(" · ") } : {}), status: FEED_KIND[kind].status ?? "done" };
}

// A repo's feed rows (facts f), each { at (its time, NaN for a bad one), row }. A row's key is its entry's time and its
// place among the entries of the same time, counted from the oldest, so a new entry never renames an older one (the
// dashboard's feed rows keep their elements).
export function feedOf(f, now) {
	const { entries, dir, titles } = f, sameTime = new Map(), keys = [];
	for (let i = entries.length - 1; i >= 0; i--) {
		const t = typeof entries[i].time === "string" ? entries[i].time : "undated", n = sameTime.get(t) ?? 0;
		sameTime.set(t, n + 1);
		keys[i] = n ? `${t}#${n}` : t;
	}
	return entries.map((e, i) => ({ at: Date.parse(e.time), row: feedRow(e, keys[i], dir, titles.get(e.issue), now) }));
}

// Issues that reached main per local hour over the LANDED_DAYS days ending with now's: { days: [{ date: "YYYY-MM-DD", hours:
// [24 counts] }] oldest first, every day and hour there, 0 when nothing landed; total (the window's), today (now's day) }.
// landings are timestamps (status --json's landings); one that isn't a parseable string, or is outside the window, counts nowhere.
export function landedByHour(landings, now) {
	const t = new Date(now);
	const days = Array.from({ length: LANDED_DAYS }, (_, i) => ({ date: dayKey(new Date(t.getFullYear(), t.getMonth(), t.getDate() - (LANDED_DAYS - 1 - i))), hours: Array(24).fill(0) }));
	const byDate = new Map(days.map((d) => [d.date, d]));
	let total = 0;
	for (const at of landings) {
		const d = typeof at === "string" && Number.isFinite(Date.parse(at)) ? new Date(at) : null, day = d && byDate.get(dayKey(d));
		if (day) { day.hours[d.getHours()]++; total++; }
	}
	return { days, total, today: days[LANDED_DAYS - 1].hours.reduce((s, n) => s + n, 0) };
}
// The Feed's charts from a section's landed (landedByHour; null with none): heat, a `chart` heatmap with a row per day
// (oldest first, the last "Today") and a cell per hour, each a share of the busiest hour's count, a tip per cell naming its
// day, hour and count, the hours 0, 6, 12 and 18 over their columns, and the week's total; today, `chart` bars of today,
// one per hour, and how many landed today.
export function landedCharts(landed) {
	if (!landed?.days?.length) return null;
	const { days, total, today } = landed;
	const dateOf = (s) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
	const named = days.map((day, i) => dateOf(day.date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) + (i === days.length - 1 ? " (today)" : ""));
	const max = Math.max(...days.flatMap((d) => d.hours));
	const cells = days.map((d) => d.hours.map((n) => (max ? n / max : 0)));
	const tips = days.map((d, i) => d.hours.map((n, h) => `${named[i]}, ${pad2(h)}:00: ${n} landed`));
	const rows = days.map((d, i) => (i === days.length - 1 ? "Today" : dateOf(d.date).toLocaleDateString("en-US", { weekday: "short" })));
	const noun = (n) => `${n} issue${n === 1 ? "" : "s"}`;
	const bars = days[days.length - 1].hours.map((n, h) => ({ label: pad2(h), value: n, title: `${pad2(h)}:00: ${n} landed` }));
	return { heat: { rows, cols: [0, 6, 12, 18].map((h) => ({ at: h, label: pad2(h) })), cells, tips, summary: `${noun(total)} landed in the last ${days.length} days` },
		today: { series: bars, summary: `${noun(today)} landed today` } };
}

// A listed project's Feed tab as the dashboard's page draws it (tern/ui/dashboard/feed.luau), under its key in shellFeed (issuesKey of
// its dir), from its rows (feedOf's, newest first: a bad date last), charts (landedCharts') and its Issues tab's rows.
// size: how many entries each Show more adds (FEED_PAGE); rows: each { id (its key), day, clock, words, tone and icon (its
// kind's), status, issue, linked (that issue is in the project's Issues tab), title (the issue's: a read's, else its
// Issues tab's), text, detail (else null), warn, landed, find }, each text its first FEED_TEXT characters; more: entries
// left out; charts: { heat, today } (each heat cell rounded to a hundredth, one with any landing at least 0.01), null with
// none. A view over FEED_BYTES of JSON drops entries from the oldest, counted in more.
export const FEED_BYTES = 128 * 1024;
const FEED_TEXT = 1000;
export function shellFeedOf(rows, charts, issueRows) {
	const cap = (s) => (typeof s === "string" && s.length > FEED_TEXT ? `${s.slice(0, FEED_TEXT - 1)}…` : s ?? null);
	const known = new Map(issueRows.map((r) => [r.issue, r.title]));
	const share = (x) => (x > 0 ? Math.max(0.01, Math.round(x * 100) / 100) : 0);
	const out = { size: FEED_PAGE, more: 0, charts: charts && { heat: { ...charts.heat, cells: charts.heat.cells.map((d) => d.map(share)) }, today: charts.today },
		rows: rows.map((r) => {
			const k = FEED_KIND[r.kind], title = r.title ?? known.get(r.issue) ?? null;
			return { id: r.key, day: r.day, clock: r.clock, words: k.words, tone: k.tone, icon: k.icon, status: r.status, issue: r.issue, linked: known.has(r.issue),
				title: cap(title), text: cap(r.text), detail: cap(r.detail), warn: r.warn, landed: r.landed,
				find: cap(r.title || !title ? r.find : `${r.find} ${title.toLowerCase()}`) };
		}) };
	let over = Buffer.byteLength(JSON.stringify(out)) - FEED_BYTES;
	while (over > 0 && out.rows.length) {
		over -= Buffer.byteLength(JSON.stringify(out.rows.pop())) + 1;
		out.more++;
	}
	return out;
}
