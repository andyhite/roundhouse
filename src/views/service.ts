// The daemon's views.* methods: the shared views (./model.ts) as a snapshot plus ordered changes, scoped per subscription
// (docs/standalone/README.md#local-api). Every registered project has one view, kept current here:
// - sync() reads the registry and the supervisor's loops (membership, settings, location, desired and observed loop
//   state); refresh(id) syncs, then reads the project's repo as roundhouse tower does (src/tower/collect.ts readRepos).
//   A project is refreshed when its state dir changes (watch, debounced), after every write a client makes through the
//   daemon (afterWrites), and every poll ms for all of them: Kata changes made elsewhere and a dead pid show up with no
//   local event and no client's mutation. Refreshes of one project run one at a time, apart from every other project's,
//   and a refresh asked while one runs runs once more after it.
// - A view's revision goes up when its facts change (not when only the time it is drawn at does); each change is pushed
//   at once to every subscription whose scope holds the project, as views.changed { sub, instance, seq, project } (a
//   removed project: { id, removed: true }), seq one more than that subscription's last. Nothing is queued per client:
//   a notify the connection refuses (more than its buffer bound waiting: a slow client) marks the subscription behind,
//   sends it nothing more, and once its backlog has gone out sends views.reset { sub, instance, reason }; the client
//   then asks views.snapshot. A client that sees a seq gap does the same; a reconnect subscribes again; a snapshot's
//   instance tells it the daemon was replaced. A subscription ends with its connection, on views.unsubscribe, or when
//   its snapshot (views.subscribe's or views.snapshot's) is over the frame limit: the client gets the too-large error
//   and the subscription's slot is free again, its connection's other subscriptions untouched.
// - A Project subscription gets that project's details (issues, decisions); a Dashboard one gets every project without
//   them. Transcripts are in no view: views.detail reads one session's for one project, on demand.
// - views.act { id, action, basis, op? } takes a loop action only from a current view: basis must be the one the
//   project's view shows for that action now (src/views/model.ts basisOf), decided after a sync that read both the
//   registry and the supervisor (a failed one is unavailable: nothing is decided on cached facts), and the action enabled
//   in it, else it is stale or refused and nothing is done. It runs as loops.<action> with the loop revision the view
//   showed and what the view was decided on (expectOf: the owner generation, a start's checkout and launch settings),
//   which the supervisor checks again at the action. Its outcome (did, or the refusal's kind) is kept as a receipt on
//   the view, the last RECEIPTS of them, for every client.
//   views.subscribe { scope: "dashboard" } | { scope: "project", id }      → snapshot { sub, instance, seq, scope, projects }
//   views.snapshot { sub } → a fresh snapshot   views.unsubscribe { sub } → { sub }   views.detail { id, session } → { id, transcript }
//   views.act { id, action, basis, op? }                                   → { id, receipt, result }
import { randomUUID } from "node:crypto";
import { watch as fsWatch } from "node:fs";
import { join } from "node:path";
import { MethodError, rpcError } from "../daemon/protocol.ts";
import type { Method, Session } from "../daemon/server.ts";
import { isRecord } from "../runtime/files.ts";
import { isUuid, projectsDir } from "../runtime/project-state.ts";
import type { RunCommand } from "../runtime/command.ts";
import type { Listed } from "../projects/registry.ts";
import { pathNorm, readRepos } from "../tower/collect.ts";
import type { KataIssue } from "../issues/status.ts";
import type { Repo } from "../tower/facts.ts";
import { ACTIONS, expectOf, factsDigest, inScope, projectView, scoped, stripTranscripts, transcriptOf, type Action, type Facts, type Loop, type ProjectView, type Receipt, type Scope } from "./model.ts";
import type { Expect } from "../daemon/supervisor.ts";

export const POLL = 10_000; // as the Tern plugin's poll: what no file shows (Kata, a dead pid) is this late at most
const DEBOUNCE = 100;
const RECEIPTS = 10;
const SUBS_PER_CONN = 16;

// Where a subscription's notifications go (the server's Conn): notify answers false when it sent nothing.
export interface Sink { id: number; notify: (method: string, params: Record<string, unknown>) => boolean; onClose: (fn: () => void) => () => void; onDrain: (fn: () => void) => void }
export interface ViewsDeps {
	instance: string;
	list: () => Promise<{ revision: number; projects: Listed[] }>; // the registry, located (listProjects)
	loops: () => Promise<{ loops: { id: string; desired: unknown; observed: unknown }[] }>; // the supervisor's list
	act: (kind: Action, ask: { id: string; op?: string; revision?: number; client: string; expect: Expect }) => Promise<unknown>; // the supervisor's
	read: (path: string, id: string) => Promise<Repo>; // one project's repo, as tower reads it
	watch?: (dir: string, changed: () => void) => () => void; // a state dir's changes; returns its stop
	now?: () => number;
	timer?: (ms: number, fn: () => void) => () => void; // returns its cancel
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	poll?: number;
	log?: (line: string) => void;
}

interface Entry { facts: Facts; digest: string; view: ProjectView; reading: Promise<void> | null; again: boolean; raw: Repo | null; unwatch: (() => void) | null; debounce: (() => void) | null }
interface Sub { id: string; scope: Scope; sink: Sink; seq: number; behind: boolean; release: () => void } // release: drops its onClose

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const bad = (why: string) => new MethodError(rpcError("params", why));

export function makeViews(deps: ViewsDeps) {
	const { instance, now = Date.now, env = process.env, platform = process.platform, poll = POLL, log = () => {} } = deps;
	const timer = deps.timer ?? ((ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
	const home = env.HOME ?? "";
	const entries = new Map<string, Entry>();
	let order: string[] = [], closed = false;
	const subs = new Map<string, Sub>();

	// ── pushing ─────────────────────────────────────────────────────────────────────────────
	const snapshotOf = (s: Sub) => ({ sub: s.id, instance, seq: s.seq, scope: s.scope.kind === "dashboard" ? "dashboard" : "project",
		projects: order.filter((id) => inScope(s.scope, id)).map((id) => scoped((entries.get(id) as Entry).view, s.scope)) });
	const behind = (s: Sub, reason: string) => {
		if (s.behind) return;
		s.behind = true;
		const retry = () => { if (subs.get(s.id) !== s || !s.behind) return; if (s.sink.notify("views.reset", { sub: s.id, instance, reason })) s.behind = false; else s.sink.onDrain(retry); };
		s.sink.onDrain(retry);
	};
	const push = (id: string, view: ProjectView | null) => {
		for (const s of subs.values()) {
			if (!inScope(s.scope, id) || s.behind) continue;
			if (s.sink.notify("views.changed", { sub: s.id, instance, seq: s.seq + 1, project: view ? scoped(view, s.scope) : { id, removed: true } })) s.seq++;
			else behind(s, "slow");
		}
	};

	// ── keeping views ───────────────────────────────────────────────────────────────────────
	// The view of e's facts, pushed when they changed.
	const recompute = (e: Entry) => {
		const d = factsDigest(e.facts);
		if (d === e.digest) return;
		e.digest = d;
		e.view = projectView(e.facts, e.view.revision + 1, now(), home);
		push(e.facts.member.id, e.view);
	};
	const watchState = (e: Entry) => {
		if (e.unwatch || !deps.watch) return;
		const id = e.facts.member.id;
		try {
			e.unwatch = deps.watch(join(projectsDir(env, platform), id), () => {
				e.debounce?.();
				e.debounce = timer(DEBOUNCE, () => { e.debounce = null; void refresh(id); });
			});
		} catch (e2) { log(`views: can't watch ${id}'s state: ${message(e2)}`); }
	};
	const drop = (id: string) => {
		const e = entries.get(id);
		if (!e) return;
		e.unwatch?.(); e.debounce?.();
		entries.delete(id);
		push(id, null);
	};

	let syncing: Promise<void> | null = null, resync = false;
	// Membership, settings, location and loop state for every project; new ones are read. A failed loops read keeps the
	// last loop state shown and throws once the rest is applied.
	const syncOnce = async () => {
		let loopsError: unknown = null;
		const [reg, loops] = await Promise.all([deps.list(), deps.loops().catch((e) => { loopsError = e; return null; })]);
		const byId = new Map((loops?.loops ?? []).map((l) => [l.id, l]));
		const ids = reg.projects.map((m) => m.id);
		for (const id of order) if (!ids.includes(id)) drop(id);
		order = ids;
		const fresh: string[] = [];
		reg.projects.forEach((m, i) => {
			const l = byId.get(m.id);
			const loop: Loop = { desired: isRecord(l?.desired) ? l.desired : null, observed: isRecord(l?.observed) ? l.observed : null };
			let e = entries.get(m.id);
			if (!e) {
				const facts: Facts = { instance, member: m, order: i, loop, repo: null, readError: null, receipts: [] };
				e = { facts, digest: "", view: projectView(facts, 0, now(), home), reading: null, again: false, raw: null, unwatch: null, debounce: null };
				entries.set(m.id, e);
				fresh.push(m.id);
			} else e.facts = { ...e.facts, member: m, order: i, loop: loops ? loop : e.facts.loop };
			recompute(e);
			watchState(e);
		});
		for (const id of fresh) void refresh(id, false);
		if (loopsError !== null) throw new Error(`loops: ${message(loopsError)}`);
	};
	// One sync at a time; one asked while one runs runs once more after it.
	const sync = (): Promise<void> => {
		if (syncing) { resync = true; return syncing; }
		syncing = (async () => { do { resync = false; await syncOnce(); } while (resync); })().finally(() => { syncing = null; });
		return syncing;
	};
	// Reads id's repo (after a sync, unless first is false) and pushes what changed.
	const readOnce = async (id: string, first: boolean) => {
		if (first) await sync().catch((e) => log(`views: sync: ${message(e)}`));
		const e = entries.get(id);
		if (!e || closed) return;
		if (e.facts.member.status !== "ok" || !e.facts.member.path) { e.facts = { ...e.facts, readError: null }; recompute(e); return; } // missing: its last read, labelled
		try {
			const repo = await deps.read(e.facts.member.path, id);
			e.raw = repo;
			e.facts = { ...e.facts, repo: stripTranscripts(repo), readError: null };
		} catch (err) { e.facts = { ...e.facts, readError: `can't read ${e.facts.member.shown}: ${message(err)}` }; }
		if (entries.get(id) === e) recompute(e);
	};
	const refresh = (id: string, first = true): Promise<void> => {
		const e = entries.get(id);
		if (!e) return first ? sync() : Promise.resolve();
		if (e.reading) { e.again = true; return e.reading; }
		e.reading = (async () => { do { e.again = false; await readOnce(id, first); } while (e.again); })().finally(() => { e.reading = null; });
		return e.reading;
	};
	const refreshAll = async () => {
		await sync().catch((e) => log(`views: sync: ${message(e)}`));
		await Promise.all([...entries.keys()].map((id) => refresh(id, false)));
	};

	let ready: Promise<void> | null = null, stopPoll: (() => void) | null = null;
	const start = () => ready ??= (async () => {
		await sync().catch((e) => log(`views: sync: ${message(e)}`));
		const round = () => { if (closed) return; stopPoll = timer(poll, () => { void refreshAll().finally(round); }); };
		round();
	})();
	const close = () => {
		closed = true;
		stopPoll?.();
		for (const e of entries.values()) { e.unwatch?.(); e.debounce?.(); }
		subs.clear();
	};

	// ── methods ─────────────────────────────────────────────────────────────────────────────
	const own = (p: Record<string, unknown>, s: Session) => {
		const sub = typeof p.sub === "string" ? subs.get(p.sub) : undefined;
		if (!sub || sub.sink.id !== s.conn.id) throw new MethodError(rpcError("refused", "no such subscription on this connection", "Subscribe again (views.subscribe)."));
		return sub;
	};
	// A miss syncs the registry once before refusing: a client that just wrote it (projects.add) reads its own write.
	const projectId = async (p: Record<string, unknown>) => {
		if (!isUuid(p.id)) throw bad("id must be a project's uuid");
		if (!entries.has(p.id)) await sync().catch((e) => log(`views: sync: ${message(e)}`));
		if (!entries.has(p.id)) throw new MethodError(rpcError("refused", `${p.id} isn't a registered project`, "List the projects to see their ids."));
		return p.id;
	};
	// A subscription and its close callback go together: on unsubscribe, and when its snapshot was over the frame limit
	// (the client got too-large and holds no subscription; asking again gets the same answer), so a connection shared with
	// a Dashboard keeps its slots for the subscriptions that live.
	const end = (sub: Sub) => { subs.delete(sub.id); sub.release(); };
	const unsent = (r: unknown, s: Session) => { const sub = isRecord(r) && typeof r.sub === "string" ? subs.get(r.sub) : undefined; if (sub && sub.sink.id === s.conn.id) end(sub); };
	const methods: Record<string, Method> = {
		"views.subscribe": { access: "read", unsent, run: async (p, s) => {
			const scope: Scope = p.scope === "dashboard" ? { kind: "dashboard" } : p.scope === "project" && isUuid(p.id) ? { kind: "project", id: p.id } : (() => { throw bad("scope must be dashboard, or project with a project's id"); })();
			await start();
			if (scope.kind === "project") await projectId(p);
			if ([...subs.values()].filter((x) => x.sink.id === s.conn.id).length >= SUBS_PER_CONN) throw new MethodError(rpcError("refused", `a connection holds at most ${SUBS_PER_CONN} subscriptions`, "Unsubscribe one first."));
			const sub: Sub = { id: randomUUID(), scope, sink: s.conn, seq: 0, behind: false, release: () => {} };
			subs.set(sub.id, sub);
			sub.release = s.conn.onClose(() => subs.delete(sub.id));
			return snapshotOf(sub);
		} },
		"views.snapshot": { access: "read", unsent, run: (p, s) => { const sub = own(p, s); sub.behind = false; return snapshotOf(sub); } },
		"views.unsubscribe": { access: "read", run: (p, s) => { const sub = own(p, s); end(sub); return { sub: sub.id }; } },
		"views.detail": { access: "read", run: async (p) => {
			await start();
			const id = await projectId(p);
			if (typeof p.session !== "string" || !/^[\x21-\x7e]{1,128}$/.test(p.session)) throw bad("session must be a session's run id or issue id");
			return { id, transcript: transcriptOf((entries.get(id) as Entry).raw, p.session) };
		} },
		"views.act": { access: "write", run: async (p, s) => {
			await start();
			const id = await projectId(p);
			const action = ACTIONS.find((a) => a === p.action);
			if (!action) throw bad(`action must be one of ${ACTIONS.join(", ")}`);
			if (typeof p.basis !== "string") throw bad("basis must be the view's basis");
			if (p.op !== undefined && (typeof p.op !== "string" || !/^[\x21-\x7e]{1,128}$/.test(p.op))) throw bad("op must be an id of 1 to 128 printable characters");
			// decide on the project as it is now: registry and loops both read, not as last polled
			try { await sync(); } catch (err) { throw new MethodError(rpcError("unavailable", `can't read ${id}'s registry entry and loop now: ${message(err)}`, "Try again in a moment; nothing was changed.")); }
			const e = entries.get(id);
			if (!e) throw new MethodError(rpcError("refused", `${id} isn't a registered project any more`, "List the projects again."));
			const view = e.view;
			if (p.basis !== view.actions[action].basis) throw new MethodError(rpcError("stale", `the view of ${view.settings.name} this ${action} was taken from isn't current (the daemon, its checkout, its loop or what the ${action} would run with changed since)`, "Take the fresh snapshot (views.snapshot) and decide again."));
			if (!view.actions[action].enabled) throw new MethodError(rpcError("refused", `can't ${action} ${view.settings.name}: ${view.actions[action].why}`, null));
			const revision = typeof view.loop.desired?.revision === "number" ? view.loop.desired.revision : 0;
			const expect = expectOf(e.facts.member, e.facts.loop, action);
			let result: unknown = null, receipt: Receipt;
			try {
				result = await deps.act(action, { id, op: typeof p.op === "string" ? p.op : undefined, revision, client: s.hello.client, expect });
				receipt = { op: typeof p.op === "string" ? p.op : null, action, outcome: isRecord(result) && typeof result.did === "string" ? result.did : "done", message: null, client: s.hello.client, at: now() };
			} catch (err) {
				const kind = err instanceof MethodError ? err.error.data.kind : "internal";
				receipt = { op: typeof p.op === "string" ? p.op : null, action, outcome: kind, message: err instanceof MethodError ? err.error.message : `${action} failed`, client: s.hello.client, at: now() };
				e.facts = { ...e.facts, receipts: [...e.facts.receipts, receipt].slice(-RECEIPTS) };
				recompute(e);
				void refresh(id);
				throw err;
			}
			e.facts = { ...e.facts, receipts: [...e.facts.receipts, receipt].slice(-RECEIPTS) };
			recompute(e);
			await refresh(id);
			return { id, receipt, result };
		} },
	};

	// The same methods, each write followed by a refresh: its project's (an id param) or the membership's.
	const afterWrites = (ms: Record<string, Method>): Record<string, Method> => Object.fromEntries(Object.entries(ms).map(([name, m]): [string, Method] => [name, m.access !== "write" ? m : {
		access: m.access,
		run: async (p, s) => { try { return await m.run(p, s); } finally { if (ready) void (isUuid(p.id) && entries.has(p.id) ? refresh(p.id) : refreshAll()); } },
	}]));

	return { methods, start, close, sync, refresh, refreshAll, afterWrites, view: (id: string) => entries.get(id)?.view ?? null, subscriptions: () => subs.size };
}

// The real reads: a project's repo as roundhouse tower reads it (its own --project), without the plugin's snapshot file.
export function repoReader({ env = process.env, platform = process.platform, run, alive, now = Date.now }: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; run: RunCommand; alive: (pid: unknown) => boolean; now?: () => number }) {
	const parents = new Map<string, Map<string, KataIssue | null>>();
	const own: NodeJS.ProcessEnv = { ...env, TERN_PLUGIN_DATA: undefined }; // the daemon keeps no tower.json of the plugin's
	return async (path: string): Promise<Repo> => {
		const dir = pathNorm(platform)(path);
		const { rows } = await readRepos({ env: own, run, alive, now, platform }, { listed: new Set([dir]), keep: new Set(), wanted: new Set() }, parents);
		const row = rows[0];
		if (!row) throw new Error(`${path} gave no read`);
		return row;
	};
}

// A state dir's changes (fs.watch, recursive where the platform has it); a dir that can't be watched is polled only.
export const watchDir = (dir: string, changed: () => void) => {
	try { const w = fsWatch(dir, { recursive: true }, () => changed()); w.on("error", () => w.close()); return () => w.close(); } catch { return () => {}; }
};
