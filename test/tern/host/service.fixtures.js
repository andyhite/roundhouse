// The tower answers (towerView, src/tower/tower-view.ts) and the `roundhouse config view` answers (settingsView, src/config/settings.ts)
// test/tern/host/service.cases.luau and test/tern/ui/dashboard/main.cases.luau draw, for hand-built repos, the way test/src/tower/tower.test.js builds them.
// Paths are made up; HOME while zeta is built is a folder of this file's, so a path under it shows with ~ and a worktree
// that exists is told from one that doesn't. Each toast comes from towerView itself, given the `seen` of the answer
// before it, as the watcher chains them. Each section below has helpers of its own; names are unique across them:
// "service …" (zeta, eta, epsilon, phi, the Overview), mainb-… (the status line, outages, verification waits, a feed
// line), views_… (modes, notices, a kv the plugin didn't write), settings… (the Settings page).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reportKeys, reportTasks } from "../../../src/config/config.ts";
import { mergeConfig } from "../../../src/config/load.ts";
import { clearSteps } from "../../../src/loop/records.ts";
import { towerView } from "../../../src/tower/tower-view.ts";
import { settingsView } from "../../../src/config/settings.ts";

// ── "service …": the Overview, zeta (a running session, finished ones, then the notices that toast), eta (agents that
// wait), epsilon (a question of 5000 characters) and phi (what the block tells Tern) ────────────────────────────────
function serviceFixtures() {
	const NOW = 1_800_000_000_000, MIN = 60_000;
	let HOME, ZETA; // a private folder per run, so concurrent runs don't share one
	const iso = (ago) => new Date(NOW - ago * MIN).toISOString();
	const good = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });
	const repo = (name, status, over = {}) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], status, ...over });
	const json = (view) => JSON.stringify(view);
	const noBudget = "$0.00 completed, unknown (1 cost unknown) active";
	const question = (id, body, mins) => ({ id, title: `Name the ${id} thing`, question: { author: "evaluator", at: iso(mins), body } });
	// what a session's omp reports while its agent waits: an omp question (ask id), a tool approval or nothing it knows
	const ask = (id) => ({ state: "waiting_input", since: iso(1), ask: { id, since: iso(1) } });
	const approval = () => ({ state: "waiting_approval", since: iso(1) });

	// the Overview: alpha, beta, delta and gamma (the order tower.ts lists them in): alpha runs 2 of 3 slots (a2 wants
	// approval), a blocked run, a held-back issue and a failing main with its repair issue, and queues three issues with one
	// not ready; beta runs none of 2; gamma has a torn run record, delta an unreadable runs/.
	function overview() {
		const hold = { id: "a4", title: "Update the docs", with: "a1", withTitle: "Parse the config", why: "both touch the parser" };
		const a1 = { runId: "r1", id: "a1", role: "generator", title: "Parse the config", state: "running", start: NOW - 12 * MIN, omp: { cost: 2.25 } };
		const alphaStatus = good({
			slots: 3, main: { status: "fail", repair: { issue: "fix1" } }, draining: false,
			idle: { slots: 1, reason: null }, waits: [hold], infra: 0, done: 0,
			active: [a1, { runId: "r2", id: "a2", role: "evaluator", title: "Check the parser", state: "running", start: NOW - 3 * MIN, alert: "approval" }],
			pending: [{ runId: "r3", id: "a3", role: "generator", title: "Old claim", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 12 * MIN, clear: clearSteps({ runId: "r3", id: "a3", role: "generator", session: "alpha-a3", token: "t" }, "/r/alpha/.git/roundhouse/runs/r3.json") }],
			queue: {
				ready: [
					{ role: "generator", id: "a4", title: "Update the docs", priority: 1, held: { with: "a1", why: "both touch the parser" } },
					{ role: "evaluator", id: "a5", title: "Review the cache", priority: 2, held: null },
					{ role: "generator", id: "a6", title: "Docs pass", priority: 3, held: null },
				],
				notReady: [{ id: "a7", title: "Lexer rewrite", priority: 1, why: "blocked by a4" }],
			},
			times: { full: { last20: { runs: 20, median: 360_000, wait: 45_000 }, before20: { runs: 20, median: 240_000, wait: 45_000 }, slower: true } },
			budget: { run: { spentText: noBudget, limit: null, state: "no limit" }, issues: { a3: { spentText: noBudget, limit: null, state: "no limit" } } },
		});
		const betaStatus = good({ slots: 2, running: true, idle: { slots: 2, reason: "nothing is ready" }, times: { full: { last20: { runs: 10, median: 120_000, wait: 45_000 }, slower: false } }, active: [] });
		const gammaStatus = good({ running: false, slots: null, main: {}, unreadable: ["/r/gamma/.git/roundhouse/runs/torn.json"] });
		return json(towerView([
			repo("alpha", alphaStatus, { feed: [] }),
			repo("beta", betaStatus, { feed: [] }),
			repo("delta", null, { error: "ENOTDIR: not a directory, scandir '/r/delta/.git/roundhouse/runs'" }),
			repo("gamma", gammaStatus, { setup: { check: "" } }),
		], NOW));
	}

	// zeta: a running session, finished ones in its log, then the notices that toast
	const zetaOver = () => ({ dir: ZETA, evidence: ["z0"], listed: true });
	const z0 = "0123456789abcdef".repeat(2) + "01234567";
	const logged = (rec) => ({ role: "generator", start: iso(90), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: null, ...rec });
	function zetaRecords(wt) {
		const f0 = logged({ runId: "f0", id: "z8", title: "Older", end: iso(40), work: "rejected", handoff: { commit: "d".repeat(40), acceptance: { closed: 1, total: 2 } } }); // before models and worktrees were logged
		const fz = logged({ runId: "fz", id: "z0", title: "Merged", start: iso(120), end: iso(100), work: "review", handoff: { reported: { commit: "f".repeat(40), acceptance: ["z0a", "z0b"], evidence: [".evidence/z0/report.txt"], blocker: null }, acceptance: { changed: [], closed: 0, total: 3 } }, omp: { session: "sess-fz", cost: 0.5 } });
		const f1 = logged({ runId: "f1", id: "z0", title: "Merged", role: "evaluator", end: iso(20), status: "closed", landed: true, wt, handoff: { commit: z0, acceptance: { changed: [{ id: "z0a", from: "open", to: "closed" }, { id: "z0b", from: "open", to: "closed" }], closed: 2, total: 3 } }, omp: { session: "sess-z0", cost: 1.25 }, model: "anthropic/claude-opus-5-5:high", tier: "heavy", tierP: 0.99, publish: { sha: z0, branch: "roundhouse/z0", push: "pushed" } });
		return { f0, fz, f1 };
	}
	let z0Gone = false; // z0's worktree is still there until the "removed" step
	function zetaView(o, seen) {
		const z0Wt = `${HOME}/worktrees/z0-run`, { f0, fz, f1 } = zetaRecords(z0Wt);
		const z1 = { runId: "z1", id: "z1", role: "generator", title: "Zeta at work", state: "running", start: NOW - 12 * MIN, tab: "12", wt: `${ZETA}/.worktrees/z1`, model: "anthropic/claude-sonnet-5-5:low", tier: "light", tierP: 1 };
		const f2 = logged({ runId: "f2", id: "z1", title: "Zeta at work", role: "evaluator", end: iso(0), status: "closed", landed: true, handoff: { commit: "e".repeat(40), acceptance: { closed: 1, total: 1 } }, publish: { sha: "e".repeat(40), branch: "roundhouse/z1", push: "disabled" } });
		const recent = [f0, fz, f1, ...(o.merged ? [f2] : [])];
		const issues = { z8: [f0], z0: [fz, f1], ...(o.merged ? { z1: [f2] } : {}) };
		const entry = (ago, level, issue, text) => ({ time: iso(ago), level, issue, text });
		const feed = [...(o.alert ? [entry(0, "alert", "z1", "z1 (generator) is blocked: its tab is gone")] : []), ...(o.fed ? [entry(0, "info", "z1", "z1 finalized")] : []), ...(o.feed ? [entry(4, "warn", null, "main isn't verified yet"), entry(9, "info", "z1", "launched generator z1")] : [])];
		const status = good({ slots: 1, active: [z1], recent, issues,
			budget: { issues: { z1: { spentText: noBudget, limit: null, state: "no limit" } } },
			...(o.unpushed ? { unpushed: [{ sha: "f".repeat(40), branch: "roundhouse/z2", remote: "origin", push: "failed", error: "remote: denied", retry: "git push origin main" }] } : {}),
			...(o.human ? { waitingOnYou: [{ id: "z5", title: "Pick a name", why: "which product name?" }] } : {}) });
		return towerView([{ name: "zeta", status, feed, ...zetaOver(), liveWorktrees: z0Gone ? [] : [z0Wt], last: null, error: null, waiting: o.human ? [{ ...question("z5", "Which product name?", 0), title: "Pick a name", why: "which product name?" }] : [] }], NOW, undefined, undefined, null, seen);
	}

	// epsilon: h4's question and why are 5000 characters (a9's agent waits)
	function epsilon() {
		const a9 = { runId: "ra", id: "a9", role: "generator", title: "Ask the agent", state: "running", start: NOW - 12 * MIN, tab: "9999", reported: ask("call-9") };
		const md = "Which parser name should I use? See [x](roundhouse://answer/1).";
		const waiting = [question("h3", "Ship it as is? See [x](roundhouse://answer/1).", 2), { ...question("h4", "q".repeat(5000), 1), why: "w".repeat(5000) }];
		const repos = [
			repo("epsilon", good({ slots: 1, active: [a9] }), { waiting }),
			repo("eta", good({ slots: 1 })),
			repo("theta", good({ slots: 1, active: [{ runId: "rt", id: "t7", role: "generator", title: "Quiet one", state: "running", start: NOW - 12 * MIN }] })),
		];
		return json(towerView(repos, NOW, { 9999: "waiting_input" }, { 9999: md }));
	}

	// eta: e1 and e2 wait, each on its omp question unless `reports` says what its omp reports instead (by tab)
	function eta(agents = { 21: "waiting_input", 22: "waiting_input" }, asked = { 21: "", 22: "" }, reports = { 21: ask("call-1"), 22: ask("call-2") }) {
		const run = (runId, id, role, title, tab) => ({ runId, id, role, title, state: "running", start: NOW - 12 * MIN, tab, ...(reports[tab] ? { reported: reports[tab] } : {}) });
		return json(towerView([repo("eta", good({ slots: 2, active: [run("r1", "e1", "generator", "Eta one", "21"), run("r2", "e2", "evaluator", "Eta two", "22")] }))], NOW, agents, asked));
	}

	function phi(o) {
		const status = good({ slots: 1, main: { status: o.fail ? "fail" : "ok" } });
		return json(towerView([repo("phi", status, { waiting: o.asked ? [question("p1", "Which name?", 1)] : [] })], NOW));
	}

	const home = process.env.HOME;
	HOME = mkdtempSync("/var/tmp/rh-luau-service-");
	ZETA = `${HOME}/zeta`;
	process.env.HOME = HOME;
	try {
		const out = {
			"service zeta dir": ZETA, // the cases' ZETA
			"service empty": json(towerView([], NOW)),
			"service overview": overview(),
			"service eta": eta(),
			"service eta idle": eta({}, {}),
			"service eta stray": eta({ 99: "waiting_input" }, { 99: "" }), // an agent no loop session runs waits
			"service eta mixed": eta(undefined, undefined, { 21: ask("call-1"), 22: approval() }), // e1 asks, e2 waits for a tool approval
			"service phi asked": phi({ asked: true }),
			"service phi answered": phi({}),
			"service phi failing": phi({ fail: true }),
			"service epsilon h4": epsilon(),
		};
		// zeta's answers, each chained to the one before for its toast
		let seen = null;
		const step = (name, o) => { const v = zetaView(o, seen); out[name] = json(v); seen = v.seen; };
		step("service zeta", {});
		step("service zeta working", {}); // the answer after it: no toast
		z0Gone = true; // z0's worktree is gone from here on
		step("service zeta removed", {});
		step("service zeta merged", { merged: true });
		step("service zeta merged again", { merged: true });
		step("service zeta push failed", { merged: true, unpushed: true });
		step("service zeta needs human", { merged: true, unpushed: true, human: true });
		step("service zeta feed", { merged: true, unpushed: true, human: true, feed: true });
		step("service zeta fed", { merged: true, unpushed: true, human: true, feed: true, fed: true });
		step("service zeta alert", { merged: true, unpushed: true, human: true, feed: true, fed: true, alert: true });
		step("service zeta alert again", { merged: true, unpushed: true, human: true, feed: true, fed: true, alert: true });
		return out;
	} finally {
		rmSync(HOME, { recursive: true, force: true });
		if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
	}
}

// ── mainb-…: the status line (alpha with two worktrees, beta, gamma), outages, checks waiting for the verification lock,
// a feed line while the block is idle, and a project whose path holds a "#" ──────────────────────────────────────────
function mainbFixtures() {
	const NOW = 1_800_000_000_000, MIN = 60_000;
	const iso = (ago) => new Date(NOW - ago).toISOString();
	const status = (o = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], recent: [], active: [], ...o });
	const idle = (o = {}) => status({ running: false, ...o });
	const run = (id, title, o = {}) => ({ runId: `${id}r`, id, role: "generator", state: "running", start: NOW - 5 * MIN, title, session: `${id}-s`, ...o });
	const repo = (name, o = {}) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], status: status(), ...o });
	const view = (repos, outage = null) => JSON.stringify(towerView(repos, NOW, {}, {}, outage, null));
	const entry = (text, o = {}) => ({ time: iso(MIN), level: "info", text, ...o });
	const ask = (id, body, title = `Name the ${id} thing`) => ({ id, title, question: { author: "evaluator", at: iso(MIN), body } });
	const out = {};

	const alphaStatus = status({ slots: 3, active: [run("a1", "Parse the config"), run("a2", "Check the parser", { role: "evaluator", alert: "approval", start: NOW - 3 * MIN })] });
	const alpha = (o = {}) => repo("alpha", { dirs: ["/r/alpha", "/r/alpha/.worktrees/w1", "/tmp/alpha-w2"], status: alphaStatus, ...o });
	const beta = (...active) => repo("beta", { status: status({ slots: 2, active }) });
	const gamma = repo("gamma", { status: idle() });
	out["mainb-status"] = view([alpha(), beta(), gamma]);
	out["mainb-status-beta2"] = view([alpha(), beta(run("b2", "Another", { start: NOW })), gamma]);
	out["mainb-status-stale"] = view([alpha({ status: null, last: { at: NOW - 30_000, status: alphaStatus }, error: "roundhouse status failed: runs is not a directory" }), beta(run("b2", "Another", { start: NOW })), gamma]);

	// an outage: the kept snapshots drawn stale, in kv order (gamma, alpha, beta; what `tower --outage` answers with
	// --project for each) or by name (its answer without --project)
	const kept = (name) => repo(name, { status: null, last: { at: NOW - 30_000, status: idle() }, error: "tower down" });
	out["mainb-outage-kv"] = view([kept("gamma"), kept("alpha"), kept("beta")], "tower down");
	out["mainb-outage-abc"] = view([kept("alpha"), kept("beta"), kept("gamma")], "tower down");

	out["mainb-empty"] = view([]);

	// checks waiting for the verification lock (omicron; chi and psi in machine scope)
	const omicron = (verify) => view([repo("omicron", { status: status({ slots: 2, active: [run("o1", "Publish omicron", { role: "evaluator", session: "o1-run" })], verify }) })]);
	const holder = { pid: 101, for: "check by hand", issue: null, session: null, slot: 0, since: NOW - 4 * MIN };
	const merge = { pid: 102, for: "merge roundhouse/o1", issue: "o1", session: "o1-run", since: NOW - 12 * MIN, position: 1 };
	const other = { pid: 103, for: "o2", issue: "o2", session: null, since: NOW - 18 * MIN, position: 2 };
	out["mainb-verify-waits"] = omicron({ concurrent: 1, holders: [holder], waiting: [merge, other] });
	out["mainb-verify-cancelled"] = omicron({ concurrent: 1, holders: [holder], waiting: [merge] });
	out["mainb-verify-started"] = omicron({ concurrent: 1, holders: [{ ...merge, slot: 0, since: NOW }], waiting: [] });
	const chiSession = "c1-0f0e0d0c-1111-2222-3333-444455556666";
	out["mainb-verify-machine"] = view([repo("chi", { status: status({ active: [run("c1", "Build chi", { session: chiSession })],
		verify: { scope: "machine", concurrent: 2, repo: "chi", common: "/chi/.git", holders: [
			{ pid: 1, for: "t7", issue: "t7", repo: "psi", common: "/psi/.git", slot: 0, since: NOW },
			{ pid: 2, for: "check by hand", issue: null, repo: "chi", common: "/chi/.git", slot: 1, since: NOW },
		], waiting: [{ pid: 3, for: "c1", issue: "c1", session: chiSession, repo: "chi", common: "/chi/.git", since: NOW, position: 1 }] } }) })]);

	// a feed line while the block is idle; the kept snapshot drawn stale (`tower --outage`) after the watcher dies
	const watched = (...lines) => repo("watched", { status: status({ slots: 2 }), feed: lines.map((t) => entry(t, { time: new Date(NOW).toISOString() })) });
	out["mainb-watched"] = view([watched()]);
	out["mainb-watched-one"] = view([watched("watched line one")]);
	out["mainb-watched-two"] = view([watched("watched line one", "watched line two")]);
	const why = "roundhouse tower --watch exited 137";
	out["mainb-watched-outage"] = view([repo("watched", { status: null, last: { at: NOW - 5_000, status: status({ slots: 2 }) }, error: why, feed: [entry("watched line one", { time: new Date(NOW).toISOString() })] })], why);

	// a project whose path holds a "#", with a question waiting on it
	out["mainb-hash"] = view([{ ...repo("c#-app", { waiting: [ask("q1", "Which name?")] }), dir: "/r/c#-app" }]);
	return out;
}

// ── views_…: three projects to move between, two checkouts named app, notices, and a kv the plugin didn't write ────────
function viewsFixtures() {
	const NOW = 1_800_000_000_000;
	const iso = (agoMs) => new Date(NOW - agoMs).toISOString();
	const MIN = 60_000;
	const status = (over = {}) => ({ running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [], ...over });
	const stopped = () => status({ running: false, slots: null });
	const view = (repos, seen = null, agents = {}, asked = {}) => towerView(repos, NOW, agents, asked, null, seen);
	const json = (v) => JSON.stringify(v);

	// modes: three listed projects, two running one session each (an alert, a blocked run, a queue, a finished one, a feed entry)
	const done = (id) => ({ runId: `${id}d`, id, title: `${id} finished`, role: "generator", start: NOW - 40 * MIN, end: iso(30 * MIN), exit: 0, status: "open", work: "review", landed: false, notes: [], omp: null });
	const queued = (id) => ({ ready: [{ role: "generator", id: `${id}3`, title: `${id} queued work`, priority: 2, held: null }], notReady: [{ id: `${id}4`, title: `${id} later work`, priority: 3, why: "waits for intake" }] });
	const modeRepo = (name, id, alert, extra = {}) => ({
		dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [],
		feed: [{ time: iso(MIN), level: "info", issue: `${id}1`, text: `${id} feed entry` }],
		status: status({
			active: [{ runId: `${id}1`, id: `${id}1`, role: "generator", title: `${id}1 session`, state: "running", start: NOW - 5 * MIN, tab: id === "xa" ? "11" : "12", alert }],
			recent: [done(`${id}2`)], queue: queued(id), ...extra,
		}),
	});
	const modes = [
		modeRepo("pma", "xa", "approval", { pending: [{ runId: "xa5", id: "xa5", role: "generator", title: "xa5 stuck session", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 3 * MIN }] }),
		modeRepo("pmb", "xb", "stuck"),
		{ dir: "/r/pmc", name: "pmc", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped() },
	];

	// two checkouts named app, each running a session
	const sameName = ["work", "side"].map((p) => ({
		dir: `/r/${p}/app`, name: "app", listed: true, last: null, error: null, waiting: [], feed: [],
		status: status({ slots: 1, active: [{ runId: p[0] + "1", id: p[0] + "1", role: "generator", title: `${p[0]}1 work`, state: "running", start: NOW - 5 * MIN, tab: p === "work" ? "21" : "22" }] }),
	}));

	// notices: a loop with no feed, then one whose feed gained two alerts in one poll
	const toasty = (entries) => ({ dir: "/r/toasty", name: "toasty", listed: true, last: null, error: null, waiting: [], feed: entries, status: status({ slots: 1 }) });
	const t0 = view([toasty([])]);
	const alert = (agoMs, text) => ({ time: iso(agoMs), level: "alert", issue: null, text });

	// a kv the plugin didn't write: alarm runs a loop whose feed raises a notice, kvs is set up and stopped; kvt is a
	// listed, stopped project that Add project puts in the list
	const kvt = { dir: "/r/kvt", name: "kvt", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped() };
	const alarm = (entries) => ({ dir: "/r/alarm", name: "alarm", listed: true, last: null, error: null, waiting: [], feed: entries, status: status({ slots: 1 }) });
	const kvs = { dir: "/r/kvs", name: "kvs", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped() };
	const a1 = alert(30_000, "a1 looks stuck"), a2 = alert(10_000, "a2 looks stuck");
	const al0 = view([alarm([]), kvs]);
	const al1 = view([alarm([a1]), kvs], al0.seen);
	const al2 = view([alarm([a1]), kvs], al1.seen);
	const al3 = view([alarm([a2, a1]), kvs], al2.seen);

	return {
		views_modes: json(view(modes)),
		views_samename: json(view(sameName)),
		views_toasty_quiet: json(t0),
		views_toasty_alerts: json(view([toasty([alert(20_000, "t1 is blocked: its tab is gone"), alert(10_000, "t2 looks stuck")])], t0.seen)),
		views_alarm_quiet: json(al0),
		views_alarm_a1: json(al1),
		views_alarm_again: json(al2),
		views_alarm_a2: json(al3),
		views_alarm_kvt: json(view([alarm([a1]), kvs, kvt], al1.seen)),
	};
}

// ── settings…: what `roundhouse config view` answers on the Settings page ───────────────────────────────────────────
//   the user config sets limits.rounds 5
//   ralpha (/r/ralpha): its loop runs; its .roundhouse/config.json sets check, push false, shared and limits.infra 4, and two
//                       tasks: nightly (daily at 02:00, a worktree command) and triage (every hour, an issue), never run
//   rbeta (/r/rbeta):   stopped; sets check alone
//   rcarol (/r/rcarol): not set up
// settingsAfter is the same once push is set back to true in ralpha and nightly has passed (the read after a write or a
// run). settingsRouted is settings with rbeta's file also setting a route (and a SystemOne judge; the three tiers,
// subagents light), for the routing cases. settingsPresets is settingsRouted with rbeta's file also setting
// model.generatorPreset fast. settingsBusy is settings while a run of nightly holds it (a live pid). settingsTower is the
// tower answer beside it: ralpha's loop runs with a pid and session, so its card offers Restart.
function settingsFixtures() {
	const NOW = 1_800_000_000_000;
	const merged = (user, project) => mergeConfig(project, user, { projectFile: ".roundhouse/config.json", userFile: "config.json" }).config;
	const keys = (user, project) => reportKeys(user, project, merged(user, project), !project);
	const USER = { limits: { rounds: 5 } };
	const ROUTE = { tiers: { light: "l/m", standard: "s/m", heavy: "h/m" }, subagents: "light" };
	const TASKS = { nightly: { at: "02:00", command: "make nightly", worktree: true }, triage: { every: 3600, issue: { title: "Triage the inbox", labels: ["chore"] } } };
	// a status dir (.git/roundhouse) holding nightly's record: rec, or none
	const records = (rec) => {
		const dir = mkdtempSync(join(tmpdir(), "rh-settings-"));
		mkdirSync(join(dir, "tasks"));
		if (rec) writeFileSync(join(dir, "tasks/nightly.json"), JSON.stringify(rec));
		return dir;
	};
	const view = (alphaPush, betaRoute, rec, betaModel = {}) => {
		const alpha = { check: "bun test", push: alphaPush, shared: [".env", ".envrc"], limits: { infra: 4 }, tasks: TASKS };
		return JSON.stringify(settingsView({ keys: keys(USER, null) }, [
			{ dir: "/r/ralpha", name: "ralpha", report: { running: true, keys: keys(USER, alpha), tasks: reportTasks(alpha, {}, merged(USER, alpha), records(rec), NOW, (pid) => pid === 4242) } },
			{ dir: "/r/rbeta", name: "rbeta", report: { running: false, keys: keys(USER, { check: "make test", ...(betaRoute && { model: { judge: "j/judge", judgeType: "systemone", ...betaModel }, route: ROUTE }) }), tasks: [] } },
			{ dir: "/r/rcarol", name: "rcarol", error: "Set up first" },
		]));
	};
	const repo = (name, status) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], feed: [], status: { main: { status: "ok" }, pending: [], active: [], recent: [], ...status } });
		return {
			settings: view(false),
			settingsAfter: view(true, false, { started: NOW - 300_000, ended: NOW - 240_000, ok: true, skipped: false }),
			settingsRouted: view(false, true),
			settingsPresets: view(false, true, null, { generatorPreset: "fast" }),
			settingsBusy: view(false, false, { running: { pid: 4242, since: NOW - 10_000 } }),
			settingsTower: JSON.stringify(towerView([repo("ralpha", { running: true, slots: 2, pid: 4242, session: "ralpha" }), repo("rbeta", { running: false, slots: null }), repo("rcarol", { running: false, slots: null })], NOW, {}, {})),
		};
}

export async function fixtures() {
	return { ...serviceFixtures(), ...mainbFixtures(), ...viewsFixtures(), ...settingsFixtures() };
}
