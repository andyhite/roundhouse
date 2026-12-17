// The tower answers (towerView, src/tower/tower-view.ts) the selection-action cases draw, every answer computed:
//   act: /r/alpha running 2 slots, r1 (a1, tab 7, an evidence folder) whose agent asks a question and is stuck (its alert is the one Needs you row of alpha), and r2 (a2, tab 8, no
//        evidence folder) working; /r/beta stopped, an issue (q1) waiting on your reply
import { towerView } from "../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000, MIN = 60_000;
const at = new Date(NOW - MIN).toISOString();
const run = (runId, id, title, tab, over = {}) => ({ runId, id, role: "generator", title, state: "running", start: NOW - 12 * MIN, tab, ...over });
const alpha = { dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [], evidence: ["a1"],
	status: { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [],
		active: [run("r1", "a1", "Parse the config", "7", { alert: "stuck", reported: { state: "waiting_input", since: at, ask: { id: "call-1", since: at } } }), run("r2", "a2", "Check the parser", "8")] } };
const beta = { dir: "/r/beta", name: "beta", listed: true, last: null, error: null, feed: [], status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] },
	waiting: [{ id: "q1", title: "Name the parser", question: { author: "evaluator", at: new Date(NOW - 5 * MIN).toISOString(), body: "Which name for q1?" } }] };

export function fixtures() {
	return { act: JSON.stringify(towerView([alpha, beta], NOW, { 7: "waiting_input", 8: "working" }, { 7: "Proceed with the rename?" })) };
}
