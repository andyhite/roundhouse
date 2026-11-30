// Which waiting loop session Next waiting agent goes to: nextWaiting's pick, and towerView's list and lookup the window
// (window.luau) reads it from.
import { expect, test } from "bun:test";
import { nextWaiting, towerView } from "../src/core.js";

const panes = (...ps) => ps.map((pane) => ({ pane }));
const NOW = 1_800_000_000_000;

test("nextWaiting: none waiting, one, and several with the focused pane before, between and after them (wrapping to the first)", () => {
	expect(nextWaiting([], 5)).toBeNull();
	expect(nextWaiting([], -1)).toBeNull();
	const one = panes(21);
	expect([-1, 5, 21, 30].map((at) => nextWaiting(one, at).pane)).toEqual([21, 21, 21, 21]);
	const three = panes(21, 22, 30);
	// before all, on the first, between, on the middle, on the last (wraps), after all (wraps), none focused
	expect([5, 21, 25, 22, 30, 99, -1].map((at) => nextWaiting(three, at).pane)).toEqual([21, 22, 30, 30, 21, 21, 21]);
});

// A repo whose loop runs a session in each of `tabs`.
const repo = (...tabs) => ({
	dir: "/r/eta", name: "eta", listed: true, last: null, error: null, waiting: [],
	status: { running: true, slots: 4, main: { status: "ok" }, pending: [], recent: [], active: tabs.map((tab) => ({ runId: `r${tab}`, id: `e${tab}`, role: "generator", title: `Eta ${tab}`, state: "running", start: NOW, tab })) },
});

test("towerView: waiting lists the loop sessions whose agent waits, by pane, leaving out an agent no loop session runs and one that works", () => {
	const v = towerView([repo("30", "21", "22", "40")], NOW, { 30: "waiting_input", 21: "waiting_input", 22: "working", 40: "idle", 99: "waiting_input" }, { 30: "Which?", 21: "", 99: "stray" });
	expect(v.waiting).toEqual([
		{ pane: 21, project: "eta", issue: "e21", role: "generator", title: "Eta 21", asked: "" },
		{ pane: 30, project: "eta", issue: "e30", role: "generator", title: "Eta 30", asked: "Which?" },
	]);
});

test("towerView: next answers every focused pane as nextWaiting does, and says nothing with none waiting", () => {
	const v = towerView([repo("21", "22", "30")], NOW, { 21: "waiting_input", 22: "waiting_input", 30: "waiting_input" }, {});
	const pick = (at) => v.next.after[at] ?? v.next.first; // the window's lookup (Luau's after[at + 1]: arrays are 1-based there)
	for (let at = -1; at < 40; at++) expect([at, pick(at)]).toEqual([at, nextWaiting(v.waiting, at).pane]);
	expect(v.next.first).toBe(21);
	for (const agents of [{}, { 99: "waiting_input" }, { 21: "working" }]) {
		const none = towerView([repo("21")], NOW, agents, {});
		expect([none.waiting, none.next]).toEqual([[], null]);
	}
});
