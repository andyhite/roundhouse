// The Dashboard's shared fixture: five projects in every state the Dashboard draws, as the daemon's views service reads
// them (a registry member, the supervisor's loop and the project's repo read), so the in-process tests
// (test/apps/tui/dashboard.test.js) and the PTY test (test/integration/tui.test.js) draw the same projects:
// - alpha running 2 of 3 regular slots and one Run worker (no regular slot), one session's cost unknown (partial
//   costs), a question waiting on you and Activity;
// - bravo paused; charlie stopped; delta failed to start (a bad model); echo's read fails (stale).
// world() keeps them mutable: act() is the supervisor (each action moves the loop and its revision), and the repo read
// follows the loop, so an action shows in every client's next view.
const MIN = 60_000;
export const IDS = {
	alpha: "aaaaaaaa-1111-4111-8111-111111111111", bravo: "bbbbbbbb-2222-4222-8222-222222222222", charlie: "cccccccc-3333-4333-8333-333333333333",
	delta: "dddddddd-4444-4444-8444-444444444444", echo: "eeeeeeee-5555-4555-8555-555555555555",
};
export const BAD_MODEL = "omp: model nope/nothing isn't one omp lists";
const member = (name, path, slots = 3) => ({ id: IDS[name], name, slots, host: "headless", added: "x", shown: name, path, status: "ok", why: null, intent: null });

// The loops as the supervisor lists them, by name.
export function loops() {
	const kept = (paused = false) => ({ desired: { revision: 1, run: true, mode: "continuous", paused, stop: null, error: null }, observed: { stale: false, act: "running", alive: true, owner: "o1" } });
	const stopped = (stop = "stopped", error = null) => ({ desired: { revision: 1, run: false, mode: "continuous", paused: false, stop, error }, observed: { stale: false, act: stop === "failed" ? "failed" : null, alive: false, owner: null, error } });
	return { alpha: kept(), bravo: kept(true), charlie: stopped(), delta: stopped("failed", BAD_MODEL), echo: stopped() };
}

// name's repo read for its loop now (the read follows the loop, as a real status does).
export function repoOf(name, path, loop, now) {
	const run = (runId, id, role, title, ago, extra = {}) => ({ runId, id, role, title, state: "running", start: now - ago * MIN, tab: String(runId.length + ago), ...extra });
	const d = loop.desired;
	const active = name === "alpha" && d.run ? [run("r1", "a1", "generator", "Fix the window layout", 4, { omp: { cost: 1.25 } }), run("r2", "a2", "evaluator", "Check the sync path", 9),
		run("r3", "a3", "generator", "Run worker issue", 12, { scope: "run-x", omp: { cost: 0.5 } })] : [];
	const status = { running: d.run, paused: d.run && d.paused, slots: d.run ? 3 : null, main: { status: "ok" }, pending: [], recent: [], active,
		...(d.stop === "failed" ? { startError: { at: now - MIN, error: d.error } } : {}) };
	const feed = name === "alpha" ? [{ time: new Date(now - 30 * MIN).toISOString(), level: "ok", issue: "a0", text: "a0 landed at 1234abc" }, { time: new Date(now - 2 * MIN).toISOString(), level: "info", issue: "a1", text: "▶ generator a1" }]
		: name === "bravo" ? [{ time: new Date(now - 10 * MIN).toISOString(), level: "warn", text: "bravo paused by you" }] : [];
	const waiting = name === "alpha" ? [{ id: "a4", title: "Pick a sync strategy", question: { author: "generator", at: new Date(now - 5 * MIN).toISOString(), body: "Merge or rebase?" } }] : [];
	return { dir: path, name, listed: true, status, error: null, waiting, feed };
}

// The crowd: n stopped projects for the bulk dialogs at 80×24, their names long (one wraps a line) and two shared
// ("twin": told apart by id and checkout), on both hosts and several slot counts.
export const crowdId = (i) => `${String(i).padStart(8, "0")}-cccc-4ccc-8ccc-cccccccccccc`;
function crowdOf(root, n) {
	const name = (i) => (i === 3 || i === 27 ? "twin" : i === 5 ? "a project with a deliberately long name that wraps across the dialog's width on a narrow screen" : `crowd ${String(i).padStart(2, "0")}`);
	const members = Array.from({ length: n }, (_, i) => ({ id: crowdId(i), name: name(i), slots: 1 + (i % 4), host: i % 3 ? "headless" : "tern", added: "x", shown: name(i), path: `${root}/c${i}`, status: "ok", why: null, intent: null }));
	return { members, loops: Object.fromEntries(members.map((m) => [m.path.split("/").pop(), loops().charlie])) };
}

// A mutable world of the five (or none: empty; or crowd stopped projects), rooted at root (each checkout root/<name>).
export function world(root, { empty = false, crowd = 0 } = {}) {
	const names = empty || crowd ? [] : ["alpha", "bravo", "charlie", "delta", "echo"];
	const many = crowdOf(root, crowd);
	const state = { revision: 1, members: [...names.map((n) => member(n, `${root}/${n}`)), ...many.members], loops: { ...(crowd ? {} : loops()), ...many.loops }, acts: [] };
	// Each project's loop, by the folder it was made with (a test may move its checkout since).
	const keys = Object.fromEntries(state.members.map((m) => [m.id, m.path.split("/").pop()]));
	const nameOf = (id) => keys[id];
	const act = (kind, id) => {
		const l = state.loops[nameOf(id)], d = l.desired;
		Object.assign(d, { revision: d.revision + 1 });
		if (kind === "start") { Object.assign(d, { run: true, paused: false, stop: null, error: null }); Object.assign(l.observed, { act: "running", alive: true, owner: "o2", error: null }); }
		if (kind === "pause" || kind === "resume") d.paused = kind === "pause";
		if (kind === "drain" || kind === "detach") { Object.assign(d, { run: false, stop: kind }); Object.assign(l.observed, { act: null, alive: false, owner: null }); }
		if (kind === "restart") Object.assign(l.observed, { owner: "o3" });
	};
	return {
		state, act, nameOf,
		list: async () => ({ revision: state.revision, projects: state.members }),
		loops: async () => ({ loops: state.members.map((m) => ({ id: m.id, ...state.loops[nameOf(m.id)] })) }),
		read: async (path) => {
			const name = path.split("/").pop();
			if (name === "echo") throw new Error("kata list failed");
			return repoOf(name, path, state.loops[name], Date.now());
		},
		supervise: async (kind, ask) => { state.acts.push([kind, nameOf(ask.id)]); act(kind, ask.id); return { did: kind }; },
		move: (id, to) => { const i = state.members.findIndex((m) => m.id === id), [m] = state.members.splice(i, 1); state.members.splice(to, 0, m); state.revision++; },
	};
}
