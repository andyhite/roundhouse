// The tower answers test/luau/cases-main-b.luau draws: real towerView output (src/tower-view.js), as `roundhouse tower --watch`
// prints it. Names start with mainb-.
import { towerView } from "../../src/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
const status = (o = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], recent: [], active: [], ...o });
const idle = (o = {}) => status({ running: false, ...o });
const run = (id, title, o = {}) => ({ runId: `${id}r`, id, role: "generator", state: "running", start: NOW - 5 * MIN, title, session: `${id}-s`, ...o });
const repo = (name, o = {}) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], status: status(), ...o });
const view = (repos, outage = null) => JSON.stringify(towerView(repos, NOW, {}, {}, outage, null));
const done = (id, title, ago, o = {}) => ({ runId: `${id}d`, id, title, role: "generator", start: NOW - (ago + 10) * MIN, end: iso(ago * MIN), exit: 0, status: "open", work: "review", landed: false, notes: [], omp: null, ...o });
const entry = (text, o = {}) => ({ time: iso(MIN), level: "info", text, ...o });
const ask = (id, body, title = `Name the ${id} thing`) => ({ id, title, question: { author: "evaluator", at: iso(MIN), body } });

export function fixtures() {
	const out = {};

	// ---- reload: tau's two questions and feed beside upsilon's feed; then t2 answered; then tau gone
	const tau = (...ids) => repo("tau", { waiting: ids.map((i) => ask(i, i === "t1" ? "Which colour?" : "Which size?")), feed: [entry("tau's feed entry")] });
	const ups = repo("upsilon", { status: idle(), feed: [entry("upsilon's feed entry", { time: iso(30_000) })] });
	out["mainb-reload-both"] = view([tau("t1", "t2"), ups]);
	out["mainb-reload-t1"] = view([tau("t1"), ups]);
	out["mainb-reload-ups"] = view([ups]);

	// ---- the status line: alpha (with two worktrees, one beside it), beta, gamma with no loop
	const alphaStatus = status({ slots: 3, active: [run("a1", "Parse the config"), run("a2", "Check the parser", { role: "evaluator", alert: "approval", start: NOW - 3 * MIN })] });
	const alpha = (o = {}) => repo("alpha", { dirs: ["/r/alpha", "/r/alpha/.worktrees/w1", "/tmp/alpha-w2"], status: alphaStatus, ...o });
	const beta = (...active) => repo("beta", { status: status({ slots: 2, active }) });
	const gamma = repo("gamma", { status: idle() });
	out["mainb-status"] = view([alpha(), beta(), gamma]);
	out["mainb-status-beta2"] = view([alpha(), beta(run("b2", "Another", { start: NOW })), gamma]);
	out["mainb-status-stale"] = view([alpha({ status: null, last: { at: NOW - 30_000, status: alphaStatus }, error: "roundhouse status failed: runs is not a directory" }), beta(run("b2", "Another", { start: NOW })), gamma]);
	// ---- an outage: the kept snapshots drawn stale, in kv order (gamma, alpha, beta; what `tower --outage` answers with
	// --project for each) or by name (its answer without --project)
	const kept = (name) => repo(name, { status: null, last: { at: NOW - 30_000, status: idle() }, error: "tower down" });
	out["mainb-outage-kv"] = view([kept("gamma"), kept("alpha"), kept("beta")], "tower down");
	out["mainb-outage-abc"] = view([kept("alpha"), kept("beta"), kept("gamma")], "tower down");

	// ---- Add project: nothing listed; then sigma and rho listed and stopped
	out["mainb-empty"] = view([]);
	out["mainb-added"] = view([repo("rho", { status: idle() }), repo("sigma", { status: idle() })]);

	// ---- checks waiting for the verification lock (omicron; chi and psi in machine scope)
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

	// ---- twenty-four listed projects, the first running a loop with one session
	const many = Array.from({ length: 24 }, (_, i) => {
		const name = `many${String(i).padStart(2, "0")}`;
		return repo(name, i === 0 ? { status: status({ active: [run("m1", "Many at work")] }), feed: [entry("many00's entry")] } : { status: idle(), ...(i === 1 ? { feed: [entry("many01's entry")] } : {}) });
	});
	out["mainb-many"] = view(many);

	// ---- the inspector: thirty sessions, the first wanting approval, twelve finished attempts at its issue; no .roundhouse.json
	const two = (i) => String(i).padStart(2, "0");
	const attempts = Array.from({ length: 12 }, (_, i) => ({
		runId: `f${two(i)}`, id: "i00", title: "Inspect 00", role: i % 2 ? "evaluator" : "generator", start: NOW - (130 - 10 * i) * MIN, end: iso((125 - 10 * i) * MIN), exit: 0, status: "open",
		work: "rejected", landed: false, notes: [], omp: { session: `sess-${i}`, cost: 0.25 },
		handoff: { reported: { commit: "e".repeat(40), acceptance: ["c1", "c2"], evidence: [`.evidence/i00/run${i}.txt`], blocker: null }, acceptance: { changed: [], closed: 0, total: 2 } },
	}));
	out["mainb-inspect"] = view([repo("inspect", { setup: { check: "scripts/check" }, status: status({ slots: 30, recent: attempts,
		active: Array.from({ length: 30 }, (_, i) => run(`i${two(i)}`, `Inspect ${two(i)}`, { runId: `s${two(i)}`, start: NOW - (12 * 60 + 30 - i) * 1000, ...(i === 0 ? { alert: "approval" } : {}) })) }) })]);

	// ---- columns: one loop with a running session, a blocked run, a finished one and a feed entry, every text n characters long
	const texts = (tag, n) => {
		const t = (what) => `${tag} ${what} ${"lorem ipsum dolor sit amet ".repeat(8)}`.slice(0, Math.max(n, tag.length + what.length + 1)).trim();
		const model = t("model").replaceAll(" ", "-");
		return { t, model, status: status({ slots: 3,
			active: [run("c1", t("title"), { model: `anthropic/${model}` })],
			pending: [{ runId: "c2r", id: "c2", role: "generator", state: "blocked", reason: t("reason"), start: NOW - MIN, title: t("blocked") }],
			recent: [done("d1", t("done"), 30, { model: `anthropic/${model}` })] }), feed: [entry(t("event"), { issue: "c1" })] };
	};
	for (const [tag, n] of [["p0", 5], ["p1", 90], ["p2", 5], ["p3", 40], ["p4", 90], ["p5", 5]]) {
		const x = texts(tag, n);
		out[`mainb-columns-${tag}`] = view([repo("columns", { status: x.status, feed: x.feed })]);
	}
	out["mainb-columns-gone"] = view([repo("columns", { status: status({ slots: 3, recent: [done("d1", "p5 done", 30)] }), feed: [entry("p5 event", { issue: "c1" })] })]);

	// ---- Project mode: pfa and pfb each run a session (alerting: approval, stuck), finished one, queued work and a feed entry
	const mode = (name, id, alert) => repo(name, { status: status({ active: [run(`${id}1`, `${id} session`, { alert })], recent: [done(`${id}2`, `${id}2 finished`, 30)],
		queue: { ready: [{ role: "generator", id: `${id}3`, title: `${id} queued work`, priority: 2, held: null }], notReady: [{ id: `${id}4`, title: `${id} later work`, priority: 3, why: "waits for intake" }] } }),
		feed: [entry(`${id} feed entry`, { issue: `${id}1` })] });
	out["mainb-modes"] = view([mode("pfa", "pa", "approval"), mode("pfb", "pb", "stuck")]);

	// ---- p, s and ⇧S: pga runs a loop; pgb has none (a finished session and a blocked run)
	out["mainb-pskeys"] = view([
		repo("pga", { status: status({ active: [run("pga1", "pga session")] }) }),
		repo("pgb", { status: idle({ recent: [done("pgb2", "pgb2 finished", 30)], pending: [{ runId: "pgb1r", id: "pgb1", role: "generator", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 5 * MIN, title: "pgb session" }] }) }),
	]);

	// ---- a selected row a poll no longer lists: vga's session, and vgb's loop beside it
	const vga = (...active) => view([repo("vga", { status: status({ active }) }), repo("vgb")]);
	out["mainb-drop-with"] = vga(run("vga1", "vga session"));
	out["mainb-drop-without"] = vga();

	// ---- the Overview's Needs you groups: gra and grb each run two sessions (the first alerting), finished two; grc nothing
	const group = (name, p, ends) => repo(name, { status: status({ slots: 2, active: [run(`${p}1`, `${p}1 work`, { alert: "stuck" }), run(`${p}2`, `${p}2 work`)], recent: [done(`${p}3`, `${p}3 finished`, ends[0]), done(`${p}4`, `${p}4 finished`, ends[1])] }) });
	out["mainb-groups"] = view([group("gra", "ga", [30, 50]), group("grb", "gb", [20, 40]), repo("grc", { status: idle() })]);

	// ---- Set up: lambda has scripts/check, mu doesn't; neither has .roundhouse.json
	out["mainb-setup"] = view([repo("lambda", { setup: { check: "scripts/check" }, status: idle() }), repo("mu", { setup: { check: null }, status: idle() })]);
	out["mainb-setup-lambda-done"] = view([repo("lambda", { status: idle() }), repo("mu", { setup: { check: null }, status: idle() })]);
	out["mainb-setup-project"] = view([repo("nu", { setup: { check: "scripts/check", project: "nu", bound: false }, status: idle() }), repo("xi", { setup: { check: "make check", project: "shared", bound: true }, status: idle() })]);

	// ---- Remove: kappa runs a loop, sigma is stopped
	out["mainb-remove-two"] = view([repo("kappa", { status: status({ slots: 2 }) }), repo("sigma", { status: idle() })]);

	// ---- Stop's strip: hm's loop runs, then stops by itself
	out["mainb-hm-running"] = view([repo("hm")]);
	out["mainb-hm-stopped"] = view([repo("hm", { status: idle() })]);

	// ---- a feed line while the block is idle; the kept snapshot drawn stale (`tower --outage`) after the watcher dies
	const watched = (...lines) => repo("watched", { status: status({ slots: 2 }), feed: lines.map((t) => entry(t, { time: new Date(NOW).toISOString() })) });
	out["mainb-watched"] = view([watched()]);
	out["mainb-watched-one"] = view([watched("watched line one")]);
	out["mainb-watched-two"] = view([watched("watched line one", "watched line two")]);
	const why = "roundhouse tower --watch exited 137";
	out["mainb-watched-outage"] = view([repo("watched", { status: null, last: { at: NOW - 5_000, status: status({ slots: 2 }) }, error: why, feed: [entry("watched line one", { time: new Date(NOW).toISOString() })] })], why);

	// ---- a project whose path holds a "#", running a loop, with a question waiting on it
	out["mainb-hash"] = view([{ ...repo("c#-app", { waiting: [ask("q1", "Which name?")] }), dir: "/r/c#-app" }]);

	return out;
}
