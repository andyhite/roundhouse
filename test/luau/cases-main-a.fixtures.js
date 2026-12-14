// The tower answers cases-main-a.luau draws: towerView's own output (src/tower-view.js) for hand-built repos, the way
// test/tower.test.js builds them. Paths are made up; HOME while they're built is a folder of this file's, so a path under it
// shows with ~ and a worktree that exists is told from one that doesn't. Each toast comes from towerView itself, given
// the `seen` of the answer before it, as the watcher chains them.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { clearSteps } from "../../src/core.js";
import { towerView } from "../../src/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
let HOME, ZETA; // a private folder per run (fixtures()), so concurrent runs don't share one
const iso = (ago) => new Date(NOW - ago * MIN).toISOString();
const good = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });
const repo = (name, status, over = {}) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], status, ...over });
const json = (view) => JSON.stringify(view);
const noBudget = "$0.00 completed, unknown (1 cost unknown) active";
const question = (id, body, mins) => ({ id, title: `Name the ${id} thing`, question: { author: "evaluator", at: iso(mins), body } });

// ── the Overview: alpha, beta, delta and gamma (the order tower.js lists them in) ───────────────────────────────────
// alpha runs 2 of 3 slots (a2 wants approval), a blocked run, a held-back issue and a failing main with its repair issue,
// and queues three issues with one not ready; beta runs none of 2; gamma has a torn run record, delta an unreadable runs/.
function overview(o = {}) {
	const feedEntry = (min, level, text, issue = null) => ({ time: iso(min), level, issue, text });
	const hold = { id: "a4", title: "Update the docs", with: "a1", withTitle: "Parse the config", why: "both touch the parser" };
	const a1 = { runId: "r1", id: "a1", role: "generator", title: "Parse the config", state: "running", start: NOW - 12 * MIN, omp: { cost: 2.25 }, ...(o.reported ? { reported: o.reported } : {}) };
	const alphaStatus = good({
		slots: 3, main: o.mainOk ? { status: "ok" } : { status: "fail", repair: { issue: "fix1" } }, draining: Boolean(o.draining),
		idle: { slots: o.idle ?? 1, reason: o.idleReason ?? null }, waits: o.idle ? [hold, { id: "a5", title: "Review the cache", with: "a2", withTitle: "Check the parser", why: "linked in kata" }] : [hold], infra: 0, done: 0,
		active: [a1, { runId: "r2", id: "a2", role: "evaluator", title: "Check the parser", state: "running", start: NOW - 3 * MIN, alert: "approval" }, ...(o.long ? [{ runId: "r9", id: "a9", role: "generator", title: o.long, state: "running", start: NOW }] : [])],
		pending: [{ runId: "r3", id: "a3", role: "generator", title: "Old claim", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 12 * MIN, clear: clearSteps({ runId: "r3", id: "a3", role: "generator", session: "alpha-a3", token: "t" }, "/r/alpha/.git/roundhouse/runs/r3.json") }],
		...(o.draining ? {} : { queue: {
			ready: [
				{ role: "generator", id: "a4", title: "Update the docs", priority: 1, held: { with: "a1", why: "both touch the parser" } },
				{ role: "evaluator", id: "a5", title: "Review the cache", priority: 2, held: null },
				{ role: "generator", id: "a6", title: "Docs pass", priority: 3, held: null },
			],
			notReady: [{ id: "a7", title: "Lexer rewrite", priority: 1, why: "blocked by a4" }],
		} }),
		times: { full: { last20: { runs: 20, median: 360_000, wait: 45_000 }, before20: { runs: 20, median: 240_000, wait: 45_000 }, slower: true } },
		budget: { run: { spentText: noBudget, limit: null, state: "no limit" }, issues: { a3: { spentText: noBudget, limit: null, state: "no limit" } } },
	});
	const betaStatus = good({ slots: 2, running: !o.betaStopped, idle: { slots: o.beta ? 1 : 2, reason: "nothing is ready" }, times: { full: { last20: { runs: 10, median: 120_000, wait: 45_000 }, slower: false } },
		active: o.beta ? [{ runId: "b1", id: "b1", role: "generator", title: "Fresh session", state: "running", start: NOW }] : [] });
	const gammaStatus = good({ running: false, slots: null, main: {}, unreadable: ["/r/gamma/.git/roundhouse/runs/torn.json"] });
	const alpha = repo("alpha", alphaStatus, { feed: o.feed ? [feedEntry(3, "ok", "a0 reached main"), feedEntry(4, "info", "14:06  a1: handoff written", "a1")] : [] });
	const staleAlpha = o.stale ? { ...alpha, status: null, error: "ENOTDIR: not a directory, scandir '/r/alpha/.git/roundhouse/runs'", last: { at: NOW - 30_000, status: alphaStatus } } : alpha;
	return json(towerView([
		staleAlpha,
		repo("beta", betaStatus, { feed: o.feed ? [feedEntry(1, "warn", "beta's feed entry"), feedEntry(2, "error", "beta's main check failed")] : [] }),
		repo("delta", null, { error: "ENOTDIR: not a directory, scandir '/r/delta/.git/roundhouse/runs'" }),
		repo("gamma", gammaStatus, { setup: { check: "" } }),
	], NOW));
}

// ── zeta: a running session, finished ones in its log, then the notices that toast ────────────────────────────────────
const zetaOver = () => ({ dir: ZETA, evidence: (id) => id === "z0", listed: true });
const z0 = "0123456789abcdef".repeat(2) + "01234567";
const logged = (rec) => ({ role: "generator", start: iso(90), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: null, ...rec });
function zetaRecords(wt) {
	const f0 = logged({ runId: "f0", id: "z8", title: "Older", end: iso(40), work: "rejected", handoff: { commit: "d".repeat(40), acceptance: { closed: 1, total: 2 } } }); // before models and worktrees were logged
	const fz = logged({ runId: "fz", id: "z0", title: "Merged", start: iso(120), end: iso(100), work: "review", handoff: { reported: { commit: "f".repeat(40), acceptance: ["z0a", "z0b"], evidence: [".evidence/z0/report.txt"], blocker: null }, acceptance: { changed: [], closed: 0, total: 3 } }, omp: { session: "sess-fz", cost: 0.5 } });
	const f1 = logged({ runId: "f1", id: "z0", title: "Merged", role: "evaluator", end: iso(20), status: "closed", landed: true, wt, handoff: { commit: z0, acceptance: { changed: [{ id: "z0a", from: "open", to: "closed" }, { id: "z0b", from: "open", to: "closed" }], closed: 2, total: 3 } }, omp: { session: "sess-z0", cost: 1.25 }, model: "anthropic/claude-opus-5-5:high", tier: "heavy", tierP: 0.99, publish: { sha: z0, branch: "roundhouse/z0", push: "pushed" } });
	return { f0, fz, f1 };
}
// (zetaOver is built per call: ZETA is known once fixtures() has made its folder)
function zetaView(o, agents, asked, seen) {
	const { f0, fz, f1 } = zetaRecords(`${HOME}/worktrees/z0-run`);
	const z1 = { runId: "z1", id: "z1", role: "generator", title: "Zeta at work", state: "running", start: NOW - 12 * MIN, tab: "12", wt: `${ZETA}/.worktrees/z1`, model: "anthropic/claude-sonnet-5-5:low", tier: "light", tierP: 1, ...(agents?.[12] === "waiting_input" ? { reported: ask("call-1") } : {}) };
	const f2 = logged({ runId: "f2", id: "z1", title: "Zeta at work", role: "evaluator", end: iso(0), status: "closed", landed: true, handoff: { commit: "e".repeat(40), acceptance: { closed: 1, total: 1 } }, publish: { sha: "e".repeat(40), branch: "roundhouse/z1", push: "disabled" } });
	const recent = [f0, fz, f1, ...(o.merged ? [f2] : [])];
	const issues = { z8: [f0], z0: [fz, f1], ...(o.merged ? { z1: [f2] } : {}) };
	const entry = (ago, level, issue, text) => ({ time: iso(ago), level, issue, text });
	const feed = [...(o.alert ? [entry(0, "alert", "z1", "z1 (generator) is blocked: its tab is gone")] : []), ...(o.fed ? [entry(0, "info", "z1", "z1 finalized")] : []), ...(o.feed ? [entry(4, "warn", null, "main isn't verified yet"), entry(9, "info", "z1", "launched generator z1")] : [])];
	const status = good({ slots: 1, active: [z1], recent, issues,
		budget: { issues: { z1: { spentText: noBudget, limit: null, state: "no limit" } } },
		...(o.unpushed ? { unpushed: [{ sha: "f".repeat(40), branch: "roundhouse/z2", remote: "origin", push: "failed", error: "remote: denied", retry: "git push origin main" }] } : {}),
		...(o.human ? { waitingOnYou: [{ id: "z5", title: "Pick a name", why: "which product name?" }] } : {}) });
	return towerView([{ name: "zeta", status, feed, ...zetaOver(), last: null, error: null, waiting: o.human ? [{ ...question("z5", "Which product name?", 0), title: "Pick a name", why: "which product name?" }] : [] }], NOW, agents, asked, null, seen);
}

// ── epsilon, eta and theta: what waits on you; pager: sixty finished sessions; phi: what the block tells Tern ───────────
function epsilon(o = {}) {
	const a9 = { runId: "ra", id: "a9", role: "generator", title: "Ask the agent", state: "running", start: NOW - 12 * MIN, tab: "9999", reported: ask("call-9") };
	const md = "Which parser name should I use? See [x](roundhouse://answer/1).";
	const waiting = [...(o.h1 ? [question("h1", "Which name should the parser use?", 7)] : []), ...(o.h2 ? [question("h2", "Keep the old flag?", 3)] : []),
		...(o.h3 ? [question("h3", "Ship it as is? See [x](roundhouse://answer/1).", 2)] : []),
		...(o.h4 ? [{ ...question("h4", "q".repeat(5000), 1), why: "w".repeat(5000) }] : [])];
	const repos = [repo("epsilon", good({ slots: 1, active: o.a9 ? [a9] : [] }), { waiting })];
	if (o.more) {
		repos.push(
			repo("eta", good({ slots: 1, pending: o.blocked === false ? [] : [{ runId: "rb", id: "e1", role: "generator", title: "Claimed twice", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 9 * MIN,
				clear: clearSteps({ runId: "rb", id: "e1", role: "generator", session: "eta-e1", token: "t" }, "/r/eta/.git/roundhouse/runs/rb.json") }] })),
			repo("theta", good({ slots: 1, active: [{ runId: "rt", id: "t7", role: "generator", title: "Quiet one", state: "running", start: NOW - 12 * MIN, ...(o.stuck === false ? {} : { alert: "stuck" }) }] })));
	}
	return json(towerView(repos, NOW, o.a9 ? { 9999: "waiting_input" } : {}, o.a9 ? { 9999: md } : {}));
}

// what a session's omp reports while its agent waits: an omp question (ask id), a tool approval or nothing it knows
const ask = (id) => ({ state: "waiting_input", since: iso(1), ask: { id, since: iso(1) } });
const approval = () => ({ state: "waiting_approval", since: iso(1) });
// eta: e1 and e2 wait, each on its omp question unless `reports` says what its omp reports instead (by tab)
function eta(agents = { 21: "waiting_input", 22: "waiting_input" }, asked = { 21: "", 22: "" }, reports = { 21: ask("call-1"), 22: ask("call-2") }) {
	const run = (runId, id, role, title, tab) => ({ runId, id, role, title, state: "running", start: NOW - 12 * MIN, tab, ...(reports[tab] ? { reported: reports[tab] } : {}) });
	return json(towerView([repo("eta", good({ slots: 2, active: [run("r1", "e1", "generator", "Eta one", "21"), run("r2", "e2", "evaluator", "Eta two", "22")] }))], NOW, agents, asked));
}

// pager: one running session and sixty finished ones
function pager() {
	const recent = Array.from({ length: 60 }, (_, i) => ({ runId: `o${i}`, id: `o${i}`, role: "generator", title: `Omega ${i}`, start: new Date(NOW - (62 - i) * MIN).toISOString(), end: new Date(NOW - (60 - i) * MIN).toISOString(), exit: 0, status: "open", labels: [], omp: null }));
	const active = [{ runId: "p1", id: "p1", role: "generator", title: "Pager at work", state: "running", start: NOW - 3 * MIN, tab: "41" }];
	return json(towerView([repo("pager", good({ recent, active }))], NOW));
}

// mix: two running sessions and three finished ones, the newest crashed, then one sent back, the oldest landed
function mix() {
	const done = (id, role, start, end, over) => ({ runId: id, id, role, title: `Done ${id}`, start: iso(start), end: iso(end), exit: 0, status: "open", labels: [], landed: false, notes: [], ...over });
	const run = (id, role, tab) => ({ runId: id, id, role, title: `Run ${id}`, state: "running", start: NOW - 5 * MIN, tab });
	const recent = [
		done("d1", "evaluator", 100, 90, { status: "closed", landed: true, omp: { cost: 1.5 }, handoff: { commit: "a".repeat(40), acceptance: { closed: 1, total: 1 } }, publish: { push: "pushed" } }),
		done("d2", "generator", 60, 45, { work: "rejected", omp: { cost: 0.5 } }),
		done("d3", "generator", 30, 20, { exit: 137, omp: { cost: 0.25 } }),
	];
	return json(towerView([repo("mix", good({ slots: 2, active: [run("m1", "generator", "31"), run("m2", "evaluator", "32")], recent }))], NOW));
}

// filt: Feed holds sixty entries of issue ab12 ("step 1" to "step 60") and three of cd34 ("other 1" to "other 3").
function filt() {
	const feed = [...Array.from({ length: 60 }, (_, i) => ({ time: iso(10 + i), level: "info", issue: "ab12", text: `step ${i + 1}` })),
		...Array.from({ length: 3 }, (_, i) => ({ time: iso(1 + i), level: "info", issue: "cd34", text: `other ${i + 1}` }))];
	return json(towerView([repo("filt", good(), { feed })], NOW));
}

// tl: the Feed's kinds over three days (today: a landing, a warning, an approval asked, a failed check; a day and a half
// back: a claim; three days back: a landing and 60 info entries), and three landings for its charts.
function timeline() {
	const e = (min, level, text, issue = null) => ({ time: iso(min), level, issue, text });
	const feed = [
		e(5, "info", "10:00  t1 landed at 0ec731b3: checked none (no open issue is tied to it) · updated none", "t1"),
		e(6, "warn", "10:00  checking main at 0ec731b3 stopped because main is now 9e0241e4"),
		e(7, "alert", "t2 (Two) wants approval for a tool in its tab.", "t2"),
		e(8, "alert", "main fails the check at 1dbe6a96: q9 is the only work admitted."),
		e(36 * 60, "ok", "10:00  ▶ generator t2  Two", "t2"),
		e(72 * 60, "info", "10:00  t3 landed at 5c72edc3: checked none (no open issue is tied to it) · updated none", "t3"),
		...Array.from({ length: 60 }, (_, i) => e(72 * 60 + 1 + i, "info", `tick ${i + 1}`)),
	];
	return json(towerView([repo("tl", good({ landings: [iso(5), iso(72 * 60), iso(8 * 24 * 60)] }), { feed })], NOW)); // the last is 8 days back: outside the heatmap's 7 days
}

function phi(o) {
	const status = good({ slots: 1, main: { status: o.fail ? "fail" : "ok" } });
	return json(towerView([repo("phi", status, { waiting: o.asked ? [question("p1", "Which name?", 1)] : [] })], NOW));
}

export function fixtures() {
	const home = process.env.HOME;
	HOME = mkdtempSync("/var/tmp/rh-luau-main-a-");
	ZETA = `${HOME}/zeta`;
	process.env.HOME = HOME;
	mkdirSync(`${HOME}/worktrees/z0-run`, { recursive: true });
	try {
		const out = {
			"main-a zeta dir": ZETA, // the cases' ZETA
			// no project listed
			"main-a empty": json(towerView([], NOW)),
			// the Overview, and the changes the block follows
			"main-a overview": overview(),
			"main-a overview beta session": overview({ beta: true }),
			"main-a overview main ok": overview({ mainOk: true }),
			"main-a overview beta stopped": overview({ mainOk: true, betaStopped: true }),
			"main-a overview draining": overview({ mainOk: true, draining: true }),
			"main-a overview long": overview({ mainOk: true, draining: true, long: "Make the parser accept every config file the old loader took, including the ones with comments after values and tabs before keys" }),
			"main-a overview feed": overview({ mainOk: true, draining: true, feed: true }),
			"main-a overview reported": overview({ mainOk: true, draining: true, feed: true, reported: { state: "working", since: iso(9), activity: iso(4), tool: { name: "bash", command: "bun test", since: iso(4) } } }),
			"main-a overview stale": overview({ mainOk: true, draining: true, feed: true, stale: true, reported: { state: "working", since: iso(9), activity: iso(4), tool: { name: "bash", command: "bun test", since: iso(4) } } }),
			// alpha with three free slots and two issues held back, then the same paused
			"main-a overview idle held": overview({ mainOk: true, idle: 3 }),
			"main-a overview idle paused": overview({ mainOk: true, idle: 3, idleReason: "paused" }),
			// zeta
			"main-a eta": eta(),
			"main-a eta idle": eta({}, {}),
			"main-a eta stray": eta({ 99: "waiting_input" }, { 99: "" }), // an agent no loop session runs waits
			// e1 asks, e2 waits for a tool approval; e1 asks another question; e1 wants approval; e1 waits in a dialog (nothing reported)
			"main-a eta mixed": eta(undefined, undefined, { 21: ask("call-1"), 22: approval() }),
			"main-a eta changed": eta(undefined, undefined, { 21: ask("call-7"), 22: ask("call-2") }),
			"main-a eta approval": eta(undefined, undefined, { 21: approval(), 22: ask("call-2") }),
			"main-a eta unknown": eta(undefined, undefined, { 22: ask("call-2") }),
			"main-a pager": pager(),
			"main-a mix": mix(),
			"main-a filter": filt(),
			"main-a timeline": timeline(),
			"main-a phi asked": phi({ asked: true }),
			"main-a phi answered": phi({}),
			"main-a phi failing": phi({ fail: true }),
			"main-a epsilon two": epsilon({ h1: true, h2: true }),
			"main-a epsilon one": epsilon({ h2: true }),
			"main-a epsilon none": epsilon({}),
			"main-a epsilon agent": epsilon({ a9: true }),
			"main-a epsilon all": epsilon({ a9: true, h3: true, more: true }),
			"main-a epsilon resolved": epsilon({ a9: true, h3: true, more: true, blocked: false, stuck: false }),
			"main-a epsilon h4": epsilon({ a9: true, h3: true, h4: true, more: true, blocked: false, stuck: false }),
		};
		// zeta's answers, each chained to the one before for its toast
		const chain = [["main-a zeta", {}], ["main-a zeta asking", {}, { 12: "waiting_input" }, { 12: "Which colour should it be?" }]];
		let seen = null;
		for (const [name, o, agents, asked] of chain) {
			const v = zetaView(o, agents, asked, seen);
			out[name] = json(v);
			if (!agents) seen = v.seen;
		}
		const step = (name, o) => { const v = zetaView(o, null, null, seen); out[name] = json(v); seen = v.seen; };
		step("main-a zeta working", {}); // the answer after the asking one: no toast
		rmSync(`${HOME}/worktrees/z0-run`, { recursive: true }); // z0's worktree is gone from here on
		step("main-a zeta removed", {});
		step("main-a zeta merged", { merged: true });
		step("main-a zeta merged again", { merged: true });
		step("main-a zeta push failed", { merged: true, unpushed: true });
		step("main-a zeta needs human", { merged: true, unpushed: true, human: true });
		step("main-a zeta feed", { merged: true, unpushed: true, human: true, feed: true });
		step("main-a zeta fed", { merged: true, unpushed: true, human: true, feed: true, fed: true });
		step("main-a zeta alert", { merged: true, unpushed: true, human: true, feed: true, fed: true, alert: true });
		step("main-a zeta alert again", { merged: true, unpushed: true, human: true, feed: true, fed: true, alert: true });
		return out;
	} finally {
		rmSync(HOME, { recursive: true, force: true });
		if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
	}
}
