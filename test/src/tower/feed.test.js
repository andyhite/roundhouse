// The Feed (src/tower/feed.ts): the feed's rows and kinds, as the dashboard's Activity list shows them.
import { expect } from "bun:test";
import { join } from "node:path";
import { towerView } from "../../../src/tower/tower-view.ts";
import { NOW, repo, root, test, tower } from "../../support/tower-world.js";

const daysAgo = (n, h = 12, m = 0) => { const t = new Date(NOW); return new Date(t.getFullYear(), t.getMonth(), t.getDate() - n, h, m).toISOString(); };
const published = (x, n, push, at, over = {}) => { const sha = String(n).padStart(40, "0"); x.put(`published/${sha}.json`, { sha, branch: `roundhouse/i${n}`, at, remote: "origin", push, ...over }); };

test("a corrupt publish record shows as the project's unreadable-state error", async () => {
	const r = root(), a = await repo(r, "alpha");
	published(a, 1, "pushed", daysAgo(2));
	published(a, 2, "pushed", daysAgo(2));
	a.put(`published/${"c".repeat(40)}.json`, "{ not json"); // torn
	published(a, 3, "pushed", "last tuesday"); // a landing with no usable time
	const v = await tower(a.dir);
	expect(JSON.stringify(v.shellNeeds.rows)).toContain(`${"3".padStart(40, "0")}.json`); // the Needs unknown row names the first unreadable record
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
	// each entry an Activity line: the kind's words (else its text), the issue's title (a read's) or the entry's own text, its age and icon
	expect(v.shell.activity.map((x) => [x.age, x.event, x.issue, x.detail, x.icon, x.tone])).toEqual([
		["5m", "Warning", null, "Draining:", "warn", "warning"],
		["8m", "a9 waits on you", "a9", "", "info", "muted"],
		["10m", "Error", "a3", "Third", "warn", "error"],
		["20m", "Error", "a1", "a1 (First) hasn't changed for 20 min: it looks stuck.", "warn", "error"], // a1: no read names its title
		["30m", "launched generator a1", "a1", "", "info", "muted"],
	]);
	expect(new Set(v.shell.activity.map((x) => x.id)).size).toBe(5);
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

// The Activity list: what the loop writes for each kind of event gives its icon and tone; each entry sits under its local day.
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
	expect(v.shell.activity.map((x) => [x.day, x.icon, x.event, x.issue, x.detail, x.age])).toEqual([
		["Today", "merge", "Landed", "a1", "First thing", "30m"],
		["Today", "check", "Check passed", null, "main passes the check at 0ec731b3", "1h"],
		["Today", "x-circle", "Check failed", null, "main fails the check at 1dbe6a96: q9 is the only work admitted.", "2h"],
		["Today", "shield-alert", "Approval asked", "a2", "a2 (Second) wants approval for a tool in its tab.", "3h"],
		["Yesterday", "play", "Claimed", "a1", "First thing", "20h"],
		["Sat, Nov 28", "repeat", "Loop restarted", null, "roundhouse loop 4 slots · tabs in Tern session X", "40h"],
		["Sat, Nov 28", "warn", "Error", null, "checking main: boom", "2d"],
		["Undated", "info", "undated", null, "", ""],
	]);
});

test("a feed entry without a level is shown with the default info level", () => {
	const v = towerView([{ dir: "/a", name: "a", status: { running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [] }, feed: [{ time: new Date(1_000).toISOString(), text: "no level here" }] }], 1_000);
	expect(v.shell.activity.map((x) => [x.icon, x.tone, x.event])).toEqual([["info", "muted", "no level here"]]);
});
