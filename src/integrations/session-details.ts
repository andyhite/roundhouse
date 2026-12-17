// The live details a session's omp publishes in its state file beside its state (omp/extensions/roundhouse.ts), for its sheet:
// context, from ctx.getContextBreakdown() (omp 19.4.7), and subagents, from ctx.getAsyncJobSnapshot()'s running task
// jobs. Both are bounded and hold nothing the agent read or wrote: token counts, omp's category labels, agent names, job
// states and omp's own completion estimates; never a prompt, a job's label or intent, a command or a tool's data. Either
// is null when omp can't say (an omp without the call, a call that failed), which the sheet shows as unavailable, never 0.
// makeSessionDetails refreshes them on activity, throttled: one read in flight, at most one per `every` ms; a compaction
// reads again at once and drops a read still in flight (its breakdown is from before); stop() (the session's exit) drops
// everything after it. It calls write({ context, subagents }) only when that changed, and touches nothing else.
import { isRecord } from "../runtime/files.ts";

export type ContextDetails = { window: number; used: number; free: number | null; reserve: number | null; categories: { id: string; label: string; tokens: number }[] };
export type SubagentDetails = { running: number; finished: number; jobs: { id: string; name: string; state: string; since?: string; completion?: number }[] };
export type SessionDetailsState = { context: ContextDetails | null; subagents: SubagentDetails | null };
export interface SessionDetails { poke(): void; compacted(): void; stop(): void; current(): Partial<SessionDetailsState> }
export type SessionDetailsDeps = {
	breakdown?: (() => unknown) | null;
	jobs?: (() => unknown) | null;
	write: (details: SessionDetailsState) => void;
	timers: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
	now: () => number;
	every?: number;
};
const CATEGORIES = 8, JOBS = 8, TEXT = 40;
// a read that hasn't answered in this long no longer holds back the next one; if it answers later, it's dropped
const STALE = 30_000;
const tokens = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : null);
const cut = (s: unknown) => String(s).slice(0, TEXT);

// { window, used, free, reserve, categories: [{ id, label, tokens }] } of a breakdown; free or reserve null when it
// lacks them; null for no breakdown.
export function contextOf(b: unknown): ContextDetails | null {
	const o = isRecord(b) ? b : {};
	const window = tokens(o.contextWindow), used = tokens(o.usedTokens);
	if (window === null || used === null) return null;
	const categories = (Array.isArray(o.categories) ? o.categories : []).filter(isRecord).flatMap((c) => { const t = tokens(c.tokens); return typeof c.id === "string" && t !== null ? [{ id: cut(c.id), label: cut(c.label ?? c.id), tokens: t }] : []; })
		.slice(0, CATEGORIES);
	return { window, used, free: tokens(o.freeTokens), reserve: tokens(o.autoCompactBufferTokens), categories };
}

// { running, finished, jobs: [{ id, name, state, since?, completion? }] } of a snapshot's running task jobs (the
// first JOBS of them); finished counts the ones seen running that have left. null for no snapshot.
export function subagentsOf(snap: unknown, finished: number): SubagentDetails | null {
	if (!isRecord(snap) || !Array.isArray(snap.running)) return null;
	const tasks = snap.running.filter(isRecord).filter((j) => j.type === "task" && typeof j.id === "string");
	const jobs = tasks.slice(0, JOBS).map((j) => ({
		id: cut(j.id), name: cut(j.agentId ?? j.id), state: cut(j.status ?? "running"),
		...(typeof j.startTime === "number" && Number.isFinite(j.startTime) && { since: new Date(j.startTime).toISOString() }),
		...(typeof j.completionPercent === "number" && Number.isFinite(j.completionPercent) && { completion: Math.min(100, Math.max(0, Math.round(j.completionPercent))) }),
	}));
	return { running: tasks.length, finished, jobs };
}

// breakdown: async () => ctx.getContextBreakdown(), null without it; jobs: () => ctx.getAsyncJobSnapshot(), null
// without it; timers: { set(fn, ms), clear(handle) }; now: epoch ms.
export function makeSessionDetails({ breakdown, jobs, write, timers, now, every = 5_000 }: SessionDetailsDeps): SessionDetails {
	let context: ContextDetails | null = null, subagents: SubagentDetails | null = null, published: string | undefined, finished = 0, seq = 0, timer: unknown = null, last = -Infinity, flight: number | null = null, again = false, stopped = false;
	const live = new Set<unknown>();
	const readJobs = () => {
		let snap: unknown = null;
		try { snap = jobs?.() ?? null; } catch {}
		const running = isRecord(snap) && Array.isArray(snap.running) ? snap.running.filter(isRecord) : [];
		const ids = new Set<unknown>(running.filter((j) => j.type === "task").map((j) => j.id));
		if (snap) for (const id of live) if (!ids.has(id)) { live.delete(id); finished++; }
		for (const id of ids) live.add(id);
		return subagentsOf(snap, finished);
	};
	const refresh = async () => {
		timer = null; last = flight = now(); again = false;
		const n = ++seq;
		subagents = readJobs();
		let b: unknown = null;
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
