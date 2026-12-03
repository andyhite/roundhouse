// The waiting loop sessions Next waiting agent goes through: towerView's list, which the window (window.luau) picks from.
import { expect, test } from "bun:test";
import { towerView } from "../src/tower-view.js";

const NOW = 1_800_000_000_000;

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

test("towerView: panes with ids the size of Tern's (1e13 and more) are listed like any other, and none waiting is an empty list", () => {
	const v = towerView([repo("75041668595713", "8160437862465")], NOW, { 75041668595713: "waiting_input", 8160437862465: "waiting_input" }, {});
	expect(v.waiting.map((w) => w.pane)).toEqual([8160437862465, 75041668595713]);
	for (const agents of [{}, { 99: "waiting_input" }, { 21: "working" }]) expect(towerView([repo("21")], NOW, agents, {}).waiting).toEqual([]);
});
