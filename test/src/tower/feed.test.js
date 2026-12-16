// The Feed (src/tower/feed.js): the feed's rows and kinds, and the landings charts.
import { expect } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { homePath } from "../../../src/runtime/platform.js";
import { localTime, mins } from "../../../src/runtime/time.js";
import { toolHash } from "../../../src/runtime/tool-root.js";
import { patchDigest } from "../../../src/publish/patch.js";
import { issuesKey } from "../../../src/tower/issues.js";
import { inertMarkdown } from "../../../src/tower/needs.js";
import { SIDEBAR_ROWS } from "../../../src/tower/sidebar.js";
import { towerView } from "../../../src/tower/tower-view.js";
import { main as nextMain } from "../../../src/loop/next.js";
import { alive, DEAD_PID, endLive, NOW, recentOf, repo, root, spawnLive, test, tower, towerIn, towerRaw, world } from "../../support/tower-world.js";

const daysAgo = (n, h = 12, m = 0) => { const t = new Date(NOW); return new Date(t.getFullYear(), t.getMonth(), t.getDate() - n, h, m).toISOString(); };
const localDay = (n) => { const t = new Date(NOW), d = new Date(t.getFullYear(), t.getMonth(), t.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const published = (x, n, push, at, over = {}) => { const sha = String(n).padStart(40, "0"); x.put(`published/${sha}.json`, { sha, branch: `roundhouse/i${n}`, at, remote: "origin", push, ...over }); };

test("a project's landed counts every hour of the last 7 days (zeros kept, ending today) from the publish records that reached main, and the totals", async () => {
	const r = root(), a = await repo(r, "alpha"), b = await repo(r, "beta");
	published(a, 1, "pushed", daysAgo(0, 9, 5));
	published(a, 2, "pushed", daysAgo(0, 9, 50)); // the same hour
	published(a, 3, "failed", daysAgo(3, 23, 59), { error: "denied" }); // on main whatever its push did
	published(a, 4, "merged", daysAgo(6, 0, 0)); // the first hour of the oldest day
	published(a, 5, "pushed", daysAgo(7, 12)); // one day too old
	published(a, 6, "submitted", daysAgo(3), { pr: { number: 7, url: "u", head: "x" } }); // a pull request still open: not on main
	published(a, 7, "already", daysAgo(4)); // no landing of its own
	published(a, 8, "pushed", new Date(NOW + 3 * 86_400_000).toISOString()); // future: outside the window
	published(a, 9, "pushed", daysAgo(8, 12)); // 8 days back
	const v = await tower(a.dir, b.dir), [alpha] = v.sections;
	expect(v.sections[0].landed).toBeUndefined();
	// the Feed's charts show those counts: a row per day (today last), a cell per hour (a share of the busiest hour's
	// count, a tip naming day, hour and count), the totals; today's bars, one per hour, match the today row
	const { heat, today } = v.shellFeed[issuesKey(a.dir)].charts;
	const share = (day) => heat.cells[6 - day];
	expect([share(0)[9], share(3)[23], share(6)[0], share(0)[10], share(1)[9]]).toEqual([1, 0.5, 0.5, 0, 0]);
	expect(heat.cells.every((row) => row.length === 24)).toBe(true);
	const label = (n) => new Date(daysAgo(n)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
	expect(heat.tips[6][9]).toBe(`${label(0)} (today), 09:00: 2 landed`);
	expect(heat.tips[3][23]).toBe(`${label(3)}, 23:00: 1 landed`);
	expect(heat.rows).toHaveLength(7);
	expect(heat.rows[6]).toBe("Today");
	expect(heat.cols).toEqual([{ at: 0, label: "00" }, { at: 6, label: "06" }, { at: 12, label: "12" }, { at: 18, label: "18" }]);
	expect(heat.summary).toBe("4 issues landed in the last 7 days");
	expect(today.series).toHaveLength(24);
	expect(today.series.map((s) => s.value)).toEqual(heat.cells[6].map((c) => c * 2)); // max 2: each cell's count back
	expect(today.series[9]).toEqual({ label: "09", value: 2, title: "09:00: 2 landed" });
	expect(today.summary).toBe("2 issues landed today");
	// a project with state but no publish records: the grid is 7 × 24 zeros
	b.put("checks.json", {});
	const empty = (await tower(a.dir, b.dir)).shellFeed[issuesKey(b.dir)].charts.heat;
	expect(empty.cells).toHaveLength(7);
	expect(empty.cells.every((row) => row.length === 24 && row.every((c) => c === 0))).toBe(true);
	expect(empty.summary).toBe("0 issues landed in the last 7 days");
});

test("a corrupt publish record shows as the project's unreadable-state error and the readable records still count", async () => {
	const r = root(), a = await repo(r, "alpha");
	published(a, 1, "pushed", daysAgo(2));
	published(a, 2, "pushed", daysAgo(2));
	a.put(`published/${"c".repeat(40)}.json`, "{ not json"); // torn
	published(a, 3, "pushed", "last tuesday"); // a landing with no usable time
	const v = await tower(a.dir);
	expect(JSON.stringify(v.shellNeeds.rows)).toContain(`${"3".padStart(40, "0")}.json`); // the Needs unknown row names the first unreadable record
	const { heat } = v.shellFeed[issuesKey(a.dir)].charts;
	expect(heat.cells[4][12]).toBe(1); // localDay(2), hour 12: both records, the busiest hour
	expect(heat.summary).toBe("2 issues landed in the last 7 days");
});

// A headless loop's feed.jsonl: its latest entries newest first (a torn line skipped), each issue by the title its
// repo's read gives (a session's, what waits on you), else its id; its alerts as error notices naming the project,
// ahead of the others, the issue's title below one whose text doesn't say it; a blocked run's row carries its reason and steps.
test("the feed lists the loop's entries newest first; an alert in it is an error notice; a blocked run's target has the steps to clear it", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	a.put("loop.lock/board.json", { waitingOnYou: [{ id: "a9", title: "Name it", why: "which name?" }] });
	const at = (ago) => new Date(now - ago * 60_000).toISOString();
	a.put("feed.jsonl", [
		{ time: at(30), level: "info", issue: "a1", text: "launched generator a1" },
		{ time: at(20), level: "alert", issue: "a1", text: "a1 (First) hasn't changed for 20 min: it looks stuck." },
		{ time: at(10), level: "alert", issue: "a3", text: "a3's tab is gone" },
		{ time: at(8), level: "info", issue: "a9", text: "a9 waits on you" },
	].map((e) => JSON.stringify(e)).join("\n") + "\n{torn\n" + JSON.stringify({ time: at(5), level: "warn", issue: null, text: "Draining:\n  no new sessions" }) + "\n");
	a.put("runs/r3.json", { runId: "r3", id: "a3", role: "evaluator", title: "Third", state: "blocked", reason: "tab vanished", session: "s3", token: "tok3", start: now });

	const v = await tower(a.dir);
	expect(v.sections[0].feed).toBeUndefined(); // no project section holds a feed
	// each entry a timeline line: the local clock time, the kind's words, the issue and the title a read gives; the text
	// on one line, its further lines as the detail
	const clock = (ago) => { const d = new Date(now - ago * 60_000); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
	const rows = v.shellFeed[issuesKey(a.dir)].rows;
	expect(rows.map((r) => [r.clock, r.words, r.issue, r.title, r.text, r.detail])).toEqual([
		[clock(5), "Warning", null, null, "Draining:", "no new sessions"],
		[clock(8), "", "a9", "Name it", "a9 waits on you", null],
		[clock(10), "Error", "a3", "Third", "a3's tab is gone", null],
		[clock(20), "Error", "a1", null, "a1 (First) hasn't changed for 20 min: it looks stuck.", null], // a1: no read names its title
		[clock(30), "", "a1", null, "launched generator a1", null],
	]);
	// warn and alert lines in Warn+, an alert's line an error
	expect(rows.map((r) => [r.icon, r.status, r.warn])).toEqual([["warn", "done", true], ["info", "done", false], ["warn", "error", true], ["warn", "error", true], ["info", "done", false]]);
	expect(rows.map((r) => r.find)).toEqual(["draining:\n  no new sessions", "a9 name it a9 waits on you", "a3 third a3's tab is gone", "a1 a1 (first) hasn't changed for 20 min: it looks stuck.", "a1 launched generator a1"]);
	expect(v.notices.map((n) => [n.level, n.text, n.sub])).toEqual([
		["error", "alpha: a3's tab is gone", "Third"],
		["error", "alpha: a1 (First) hasn't changed for 20 min: it looks stuck.", ""],
		["info", "alpha: Name it needs you", "a9 · which name?"],
	]);
	const t = v.targets["run r3"];
	expect(t.reason).toBe("tab vanished");
	expect(t.clear.lead).toBe("Nothing is released or deleted for you. To clear it, in order:");
	expect(t.clear.steps).toHaveLength(5);
	const code = (step) => step.filter((p) => p.s === "code").map((p) => p.t);
	expect(t.clear.steps.map(code)).toEqual([["roundhouse --stop --now"], ["ps"], ["kata show a3"],
		["kata meta set a3 work.status <status> --if-value reviewing", "kata --as evaluator unassign a3 --expect-owner evaluator"], [`rm '${join(a.dir, ".git/roundhouse/runs/r3.json")}'`]]);
	expect(t.clear.steps[2][1]).toContain("work.run is tok3");
});

// The Feed's timeline: what the loop writes for each kind of event gives its line's icon, tone and status; each entry
// sits under its local day's rule; Warn+ and Landed are flags on the rows.
test("feed entries read as a timeline: landed, check passed or failed, approval asked, claimed, loop restarted and error each an icon and tone, under Today, Yesterday or a date", () => {
	const now = new Date(2026, 10, 30, 15).getTime(), iso = (h) => new Date(now - h * 3600_000).toISOString(); // a Monday, 15:00 local
	const v = towerView([{ dir: "/r/a", name: "a", listed: true, last: null, error: null, waiting: [], feed: [
		{ time: iso(0.5), level: "info", issue: "a1", text: "14:30  a1 landed at 0ec731b3: checked none (no open issue is tied to it) · updated none" },
		{ time: iso(1), level: "ok", issue: null, text: "14:00  ✓ main passes the check at 0ec731b3" },
		{ time: iso(2), level: "alert", issue: null, text: "main fails the check at 1dbe6a96: q9 is the only work admitted." },
		{ time: iso(3), level: "alert", issue: "a2", text: "a2 (Second) wants approval for a tool in its tab." },
		{ time: iso(20), level: "ok", issue: "a1", text: "19:00  ▶ generator a1  First thing" },
		{ time: iso(40), level: "info", issue: null, text: "roundhouse loop  4 slots · tabs in Tern session X" },
		{ time: iso(60), level: "error", issue: null, text: "checking main: boom" },
		{ time: "not a time", level: "info", issue: null, text: "undated" },
	], status: { running: true, slots: 1, main: { status: "ok" }, active: [{ runId: "r1", id: "a1", role: "generator", title: "First thing", state: "running", start: now - 60_000 }], pending: [], recent: [] } }], now);
	const rows = v.shellFeed[issuesKey("/r/a")].rows;
	expect(rows.map((r) => [r.day, r.icon, r.words, r.issue, r.title, r.text, r.status, r.warn, r.landed])).toEqual([
		["Today", "merge", "Landed", "a1", "First thing", "a1 landed at 0ec731b3: checked none (no open issue is tied to it) · updated none", "done", false, true],
		["Today", "check", "Check passed", null, null, "main passes the check at 0ec731b3", "done", false, false],
		["Today", "x-circle", "Check failed", null, null, "main fails the check at 1dbe6a96: q9 is the only work admitted.", "error", true, false],
		["Today", "shield-alert", "Approval asked", "a2", null, "a2 (Second) wants approval for a tool in its tab.", "done", true, false],
		["Yesterday", "play", "Claimed", "a1", "First thing", "generator a1 First thing", "done", false, false],
		["Sat, Nov 28", "repeat", "Loop restarted", null, null, "roundhouse loop 4 slots · tabs in Tern session X", "done", false, false],
		["Sat, Nov 28", "warn", "Error", null, null, "checking main: boom", "error", true, false],
		["Undated", "info", "", null, null, "undated", "done", false, false],
	]);
	expect(rows.map((r) => r.clock)).toEqual(["14:30", "14:00", "13:00", "12:00", "19:00", "23:00", "03:00", null]);
});

test("a feed entry without a level is shown with the default info level", async () => {
	const v = towerView([{ dir: "/a", name: "a", status: { running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [] }, feed: [{ time: new Date(1_000).toISOString(), text: "no level here" }] }], 1_000);
	expect(v.shellFeed[issuesKey("/a")].rows.map((r) => [r.icon, r.status, r.warn, r.text])).toEqual([["info", "done", false, "no level here"]]);
});

