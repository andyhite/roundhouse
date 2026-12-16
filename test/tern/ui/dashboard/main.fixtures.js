// The tower answers the dashboard cases draw, each the whole answer as the watcher prints it (towerView's), the dashboard
// reading its `shell` and the per-project views from it:
//   dash:       /r/alpha running 2 slots, r1 (a1, tab 7) whose agent asks a question and r2 (a2, tab 8) working, main ok;
//               /r/beta stopped, an issue (q1) waiting on your reply
//   dash-alpha: alpha alone: beta no longer listed
//   dash-quiet: the same as dash with r2 ended: a2 no longer runs
//   dash-empty: nothing listed
//   dash-down:  alpha as the watcher's outage draws it (its error kept)
//   dash-big:   45 projects, each running 10 sessions with long titles in many-byte characters, the first with 60
//               questions waiting: past every bound the shell keeps
// and dash-limits, the bounds the cases hold the shell to (towerView's SHELL_*), and dash-manifest, whether the package's
// [ui.dashboard] entry declares capabilities (read from plugin.toml).
import { readFileSync } from "node:fs";
import { SHELL_BYTES, SHELL_ROWS, SHELL_SESSIONS } from "../../../../src/tower/overview.js";
import { towerView } from "../../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const at = new Date(NOW - MIN).toISOString();
const run = (runId, id, title, tab, over = {}) => ({ runId, id, role: "generator", title, state: "running", start: NOW - 12 * MIN, tab, ...over });
const repo = (dir, name, status, waiting = []) => ({ dir, name, listed: true, last: null, error: null, waiting, feed: [], status });
const alpha = (active) => repo("/r/alpha", "alpha", { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active });
const asks = () => run("r1", "a1", "Parse the config", "7", { reported: { state: "waiting_input", since: at, ask: { id: "call-1", since: at } } });
const question = (id, title) => ({ id, title, question: { author: "evaluator", at: new Date(NOW - 5 * MIN).toISOString(), body: `Which name for ${id}?` } });
const beta = (waiting) => repo("/r/beta", "beta", { running: false, slots: null, main: {}, pending: [], active: [], recent: [] }, waiting);
const answer = (repos, agents = {}, asked = {}, outage = null) => JSON.stringify(towerView(repos, NOW, agents, asked, outage));

export function fixtures() {
	const long = (i) => `Ünïcödé 🚀 rewrite ${i} `.repeat(12);
	const big = Array.from({ length: 45 }, (_, p) => repo(`/r/p${p}`, `project-${p}-${"ä".repeat(40)}`, { running: true, slots: 10, main: { status: "ok" }, pending: [], recent: [],
		active: Array.from({ length: 10 }, (_, s) => run(`p${p}s${s}`, `p${p}i${s}`, long(s), String(1000 + p * 10 + s))) },
	p === 0 ? Array.from({ length: 60 }, (_, i) => question(`w${i}`, long(i))) : []));
	return {
		dash: answer([alpha([asks(), run("r2", "a2", "Check the parser", "8")]), beta([question("q1", "Name the parser")])], { 7: "waiting_input", 8: "working" }, { 7: "Proceed with the rename?" }),
		"dash-alpha": answer([alpha([asks(), run("r2", "a2", "Check the parser", "8")])], { 7: "waiting_input", 8: "working" }, { 7: "Proceed with the rename?" }),
		"dash-quiet": answer([alpha([asks()]), beta([question("q1", "Name the parser")])], { 7: "waiting_input" }, { 7: "Proceed with the rename?" }),
		"dash-empty": answer([]),
		"dash-down": answer([alpha([])], {}, {}, "roundhouse tower --watch exited 1"),
		"dash-big": answer(big),
		"dash-limits": JSON.stringify({ bytes: SHELL_BYTES, rows: SHELL_ROWS, sessions: SHELL_SESSIONS }),
		"dash-manifest": JSON.stringify({ capabilities: /^capabilities\s*=/m.test(readFileSync(new URL("../../../../plugin.toml", import.meta.url), "utf8").split(/^\[/m).find((s) => s.startsWith("ui.dashboard]")) ?? "?") }),
	};
}
