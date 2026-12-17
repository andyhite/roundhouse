// The tower answers (towerView, src/tower/tower-view.ts) the sidebar cases draw and write, every answer computed:
//   side:       /r/alpha (listed as alpha) running 2 slots, r1 (a1, tab 7) whose agent asks a question and which the watch finds stuck (its alert is
//               alpha's one Needs you row; the ask is the session's state) and r2 (a2, tab 8) working; /r/beta stopped, an issue (q1) waiting on your reply
//   side-many:  beta alone, with 25 issues waiting on you: more than the sidebar lists
//   side-empty: nothing listed
//   side-idle:  alpha running with no session, beta with the one question: alpha has no rows
//   side-down:  alpha (no stuck session) as the watcher's outage draws it (its error kept)
import { towerView } from "../../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000, MIN = 60_000;
const at = new Date(NOW - MIN).toISOString();
const run = (runId, id, title, tab, over = {}) => ({ runId, id, role: "generator", title, state: "running", start: NOW - 12 * MIN, tab, ...over });
const alpha = (stuck = false) => ({ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [], status: { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [],
	active: [run("r1", "a1", "Parse the config", "7", { ...(stuck ? { alert: "stuck" } : {}), reported: { state: "waiting_input", since: at, ask: { id: "call-1", since: at } } }), run("r2", "a2", "Check the parser", "8")] } });
const question = (id, title) => ({ id, title, question: { author: "evaluator", at: new Date(NOW - 5 * MIN).toISOString(), body: `Which name for ${id}?` } });
const beta = (waiting) => ({ dir: "/r/beta", name: "beta", listed: true, last: null, error: null, waiting, feed: [], status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] } });

export function fixtures() {
	return {
		side: JSON.stringify(towerView([alpha(true), beta([question("q1", "Name the parser")])], NOW, { 7: "waiting_input", 8: "working" }, { 7: "Proceed with the rename?" })),
		"side-many": JSON.stringify(towerView([beta(Array.from({ length: 25 }, (_, i) => question(`w${i}`, `Waiting ${i}`)))], NOW, {}, {})),
		"side-idle": JSON.stringify(towerView([{ ...alpha(), status: { ...alpha().status, active: [] } }, beta([question("q1", "Name the parser")])], NOW, {}, {})),
		"side-empty": JSON.stringify(towerView([], NOW, {}, {})),
		"side-down": JSON.stringify(towerView([alpha()], NOW, {}, {}, "roundhouse tower --watch exited 1")),
	};
}
