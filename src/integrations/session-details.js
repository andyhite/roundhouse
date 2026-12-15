// The live details a session's omp publishes in its state file beside its state (omp/extensions/one-shot.js), for its sheet:
// context, from ctx.getContextBreakdown() (omp 19.4.7), and subagents, from ctx.getAsyncJobSnapshot()'s running task
// jobs. Both are bounded and hold nothing the agent read or wrote: token counts, omp's category labels, agent names, job
// states and omp's own completion estimates; never a prompt, a job's label or intent, a command or a tool's data. Either
// is null when omp can't say (an omp without the call, a call that failed), which the sheet shows as unavailable, never 0.
// makeSessionDetails refreshes them on activity, throttled: one read in flight, at most one per `every` ms; a compaction
// reads again at once and drops a read still in flight (its breakdown is from before); stop() (the session's exit) drops
// everything after it. It calls write({ context, subagents }) only when that changed, and touches nothing else.
const CATEGORIES = 8, JOBS = 8, TEXT = 40;
// a read that hasn't answered in this long no longer holds back the next one; if it answers later, it's dropped
const STALE = 30_000;
const tokens = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : null);
const cut = (s) => String(s).slice(0, TEXT);

// { window, used, free, reserve, categories: [{ id, label, tokens }] } of a breakdown; free or reserve null when it
// lacks them; null for no breakdown.
export function contextOf(b) {
	const window = tokens(b?.contextWindow), used = tokens(b?.usedTokens);
	if (window === null || used === null) return null;
	const categories = (Array.isArray(b.categories) ? b.categories : []).filter((c) => typeof c?.id === "string" && tokens(c.tokens) !== null)
		.slice(0, CATEGORIES).map((c) => ({ id: cut(c.id), label: cut(c.label ?? c.id), tokens: tokens(c.tokens) }));
	return { window, used, free: tokens(b.freeTokens), reserve: tokens(b.autoCompactBufferTokens), categories };
}

// { running, finished, jobs: [{ id, name, state, since?, completion? }] } of a snapshot's running task jobs (the
// first JOBS of them); finished counts the ones seen running that have left. null for no snapshot.
export function subagentsOf(snap, finished) {
	if (!Array.isArray(snap?.running)) return null;
	const tasks = snap.running.filter((j) => j?.type === "task" && typeof j.id === "string");
	const jobs = tasks.slice(0, JOBS).map((j) => ({
		id: cut(j.id), name: cut(j.agentId ?? j.id), state: cut(j.status ?? "running"),
		...(Number.isFinite(j.startTime) && { since: new Date(j.startTime).toISOString() }),
		...(Number.isFinite(j.completionPercent) && { completion: Math.min(100, Math.max(0, Math.round(j.completionPercent))) }),
	}));
	return { running: tasks.length, finished, jobs };
}

// breakdown: async () => ctx.getContextBreakdown(), null without it; jobs: () => ctx.getAsyncJobSnapshot(), null
// without it; timers: { set(fn, ms), clear(handle) }; now: epoch ms.
export function makeSessionDetails({ breakdown, jobs, write, timers, now, every = 5_000 }) {
	let context = null, subagents = null, published, finished = 0, seq = 0, timer = null, last = -Infinity, flight = null, again = false, stopped = false;
	const live = new Set();
	const readJobs = () => {
		let snap = null;
		try { snap = jobs?.() ?? null; } catch {}
		const ids = new Set(Array.isArray(snap?.running) ? snap.running.filter((j) => j?.type === "task").map((j) => j.id) : []);
		if (snap) for (const id of live) if (!ids.has(id)) { live.delete(id); finished++; }
		for (const id of ids) live.add(id);
		return subagentsOf(snap, finished);
	};
	const refresh = async () => {
		timer = null; last = flight = now(); again = false;
		const n = ++seq;
		subagents = readJobs();
		let b = null;
		try { b = breakdown ? await breakdown() : null; } catch {}
		if (stopped || n !== seq) return; // a compaction or a newer read came after this one
		flight = null;
		context = contextOf(b);
		const s = JSON.stringify({ context, subagents });
		if (s !== published) { published = s; write({ context, subagents }); }
		if (again) poke();
	};
	const poke = () => {
		if (stopped || timer) return;
		if (flight !== null && now() - flight < STALE) { again = true; return; }
		timer = timers.set(refresh, Math.max(0, last + every - now()));
	};
	return {
		poke,
		compacted() {
			if (stopped) return;
			seq++; flight = null; // what's in flight was read before it
			if (timer) timers.clear(timer);
			timer = timers.set(refresh, 0);
		},
		stop() { stopped = true; if (timer) timers.clear(timer); timer = null; },
		// what the state file carries: nothing until the first read has answered
		current: () => (published === undefined ? {} : { context, subagents }),
	};
}
