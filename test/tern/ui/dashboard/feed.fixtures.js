// The tower answers the dashboard block's Feed cases draw, each towerView's whole output (what the watcher prints):
//   feed:        /r/alpha (local now: Mon Nov 30 2026, 15:00) with seven entries newest first: a1 landed, an alert on
//                a1, a check passed, two at the same time, a warning with a further line, and yesterday's claim of a2
//                (not in its Issues tab); landings today at 09:00 (2) and 14:00, and two days ago; /r/beta: no entry,
//                no landings read (no charts)
//   feed-new:    a minute later: a check failed on top, every older entry still there
//   feed-unread: the same without any project's feed (shellFeed empty)
//   feed-many:   alpha with 120 short entries over three days
//   feed-big:    alpha with 200 long many-byte entries: past FEED_BYTES
//   feed-late, feed-early: alpha at 23:59 and, two minutes later, 00:01 the next day, the same entries
// and feed-limits, the bounds (towerView's FEED_*) and the projects' keys.
import { FEED_BYTES } from "../../../../src/tower/feed.js";
import { issuesKey, issueTree } from "../../../../src/tower/issues.js";
import { towerView } from "../../../../src/tower/tower-view.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = new Date(2026, 10, 30, 15).getTime();
const iso = (t) => new Date(t).toISOString();
const issue = (id, title) => ({ short_id: id, qualified_id: `alpha#${id}`, project: "alpha", title, status: "open", priority: 2, labels: [], created_at: iso(NOW - 5 * DAY),
	updated_at: iso(NOW - 2 * HOUR), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" } });
const at = (h, m = 0) => new Date(2026, 10, 30, h, m).getTime();

const entries = (now) => [
	{ time: iso(now - 5 * MIN), level: "info", issue: "a1", text: "14:55  a1 landed at 0ec731b3: checked none (no open issue is tied to it) · updated none" },
	{ time: iso(now - 20 * MIN), level: "alert", issue: "a1", text: "a1 (Parse the config) hasn't changed for 20 min: it looks stuck." },
	{ time: iso(now - 40 * MIN), level: "ok", issue: null, text: "14:20  ✓ main passes the check at 0ec731b3" },
	{ time: iso(now - HOUR), level: "info", issue: null, text: "roundhouse loop  2 slots · tabs in Tern session alpha" },
	{ time: iso(now - HOUR), level: "info", issue: null, text: "roundhouse loop  1 slot · tabs in Tern session alpha" },
	{ time: iso(now - 2 * HOUR), level: "warn", issue: null, text: "Draining:\n  no new sessions" },
	{ time: iso(now - 20 * HOUR), level: "ok", issue: "a2", text: "19:00  ▶ generator a2  Second thing" },
];

function alpha({ now = NOW, feed = entries(now), landings = [iso(at(9)), iso(at(9, 30)), iso(at(14)), iso(at(11) - 2 * DAY)] } = {}) {
	return { dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed,
		status: { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [], landings },
		issues: issueTree([issue("a1", "Parse the config")], [], { ready: [{ id: "a1" }], notReady: [] }, now, 3) };
}
const beta = { dir: "/r/beta", name: "beta", listed: true, last: null, error: null, waiting: [], feed: [], issues: [], status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] } };

const answer = (repos, now = NOW) => JSON.stringify(towerView(repos, now, {}, {}));

export function fixtures() {
	const newer = [{ time: iso(NOW + MIN - 30_000), level: "alert", issue: null, text: "main fails the check at 1dbe6a96: q9 is the only work admitted." }, ...entries(NOW)];
	const many = Array.from({ length: 120 }, (_, i) => ({ time: iso(NOW - (i + 1) * 30 * MIN), level: i % 10 === 0 ? "warn" : "info", issue: i % 2 ? "a1" : null, text: `step ${i}` }));
	const big = Array.from({ length: 200 }, (_, i) => ({ time: iso(NOW - (i + 1) * MIN), level: "info", issue: "a1", text: `Ünïcödé 🚀 ${"a long line of loop output ".repeat(60)}${i}` }));
	const late = new Date(2026, 10, 30, 23, 59).getTime(), early = late + 2 * MIN;
	const night = [{ time: iso(late - 9 * MIN), level: "info", issue: "a1", text: "launched generator a1" }, { time: iso(late - 2 * HOUR), level: "info", issue: null, text: "roundhouse loop  2 slots" }];
	return {
		feed: answer([alpha(), beta]),
		"feed-unread": JSON.stringify({ ...towerView([alpha(), beta], NOW, {}, {}), shellFeed: {} }),
		"feed-new": answer([alpha({ feed: newer }), beta], NOW + MIN),
		"feed-many": answer([alpha({ feed: many })]),
		"feed-big": answer([alpha({ feed: big })]),
		"feed-late": answer([alpha({ now: late, feed: night })], late),
		"feed-early": answer([alpha({ now: early, feed: night })], early),
		"feed-limits": JSON.stringify({ bytes: FEED_BYTES, alpha: issuesKey("/r/alpha"), beta: issuesKey("/r/beta") }),
	};
}
