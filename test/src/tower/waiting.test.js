// The waiting loop sessions Next waiting agent goes through: towerView's list, which the window (tern/window/main.luau) picks from.
import { expect, test } from "bun:test";
import { towerView } from "../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000;

// A repo whose loop runs a session in each of `tabs`; reported: { [tab]: its omp state file }.
const repo = (tabs, reported = {}) => ({
	dir: "/r/eta", name: "eta", listed: true, last: null, error: null, waiting: [],
	status: { running: true, slots: 4, main: { status: "ok" }, pending: [], recent: [], active: tabs.map((tab) => ({ runId: `r${tab}`, id: `e${tab}`, role: "generator", title: `Eta ${tab}`, state: "running", start: NOW, tab, reported: reported[tab] ?? null })) },
});

test("towerView: waiting lists the loop sessions whose agent waits, by pane, leaving out an agent no loop session runs and one that works; each says its kind, and only an ask carries its id and text", () => {
	const v = towerView([repo(["30", "21", "22", "40", "50"], { 30: { state: "waiting_input", ask: { id: "c30" } }, 50: { state: "waiting_approval" } })], NOW,
		{ 30: "waiting_input", 21: "waiting_input", 22: "working", 40: "idle", 50: "waiting_input", 99: "waiting_input" }, { 30: "Which?", 21: "", 50: "Allow rm?", 99: "stray" });
	const w = (tab, input, ask, asked) => ({ pane: Number(tab), project: "eta", issue: `e${tab}`, role: "generator", title: `Eta ${tab}`, input, run: `r${tab}`, ask, dir: "/r/eta", asked });
	expect(v.waiting).toEqual([w("21", "unknown", null, ""), w("30", "ask", "c30", "Which?"), w("50", "approval", null, "")]);
});

test("towerView: panes with ids the size of Tern's (1e13 and more) are listed like any other, and none waiting is an empty list", () => {
	const v = towerView([repo(["75041668595713", "8160437862465"])], NOW, { 75041668595713: "waiting_input", 8160437862465: "waiting_input" }, {});
	expect(v.waiting.map((w) => w.pane)).toEqual([8160437862465, 75041668595713]);
	for (const agents of [{}, { 99: "waiting_input" }, { 21: "working" }]) expect(towerView([repo(["21"])], NOW, agents, {}).waiting).toEqual([]);
});
