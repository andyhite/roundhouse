// The shared views from a client's side (./service.ts serves them): subscribe keeps one subscription's state on a
// connection, watchViews keeps it across connections. Every client (the CLI, OpenTUI, the Tern bridge) uses these, so
// each recovers the same way:
// - the snapshot is the state; each views.changed with the next seq replaces (or removes) one project, in order;
// - a seq gap or a views.reset (the daemon dropped this client's changes: it was slow) asks for a fresh snapshot, and
//   what arrives meanwhile is held and applied after it only if it is newer than it (a snapshot's answer and the changes
//   after it can arrive in either order);
// - a closed connection (the daemon stopped, restarted or was replaced) is reconnected and subscribed again: the new
//   snapshot replaces everything, and an instance other than the last one's is reported as a new generation, so
//   nothing decided on the old daemon's views (a basis) carries over.
// Everything read from the daemon is checked here before it is state.
import { DaemonError, type Connection } from "../daemon/client.ts";
import { isRecord } from "../runtime/files.ts";
import type { ProjectView } from "./model.ts";

export type ScopeParams = { scope: "dashboard" } | { scope: "project"; id: string };
export interface State { instance: string; seq: number; projects: ProjectView[] }
// why: snapshot (a first or fresh one: gap, slow, reconnect), change, generation (a snapshot from another daemon instance)
export type Why = "snapshot" | "change" | "generation";

const asView = (v: unknown): v is ProjectView => isRecord(v) && typeof v.id === "string" && typeof v.revision === "number" && typeof v.basis === "string" && isRecord(v.actions) && isRecord(v.settings);
function asSnapshot(v: unknown): (State & { sub: string }) | null {
	if (!isRecord(v) || typeof v.sub !== "string" || typeof v.instance !== "string" || typeof v.seq !== "number" || !Array.isArray(v.projects) || !v.projects.every(asView)) return null;
	return { sub: v.sub, instance: v.instance, seq: v.seq, projects: v.projects };
}

export interface Subscription { sub: string; state: () => State; close: () => Promise<void> }

// One subscription on conn; onState hears every new state. Throws a DaemonError if the daemon refuses it.
export async function subscribe(conn: Connection, scope: ScopeParams, onState: (s: State, why: Why) => void): Promise<Subscription> {
	let sub: string | null = null, state: State | null = null;
	let held: Record<string, unknown>[] | null = []; // notifications while a snapshot is awaited; null: none awaited
	const apply = (n: Record<string, unknown>, method: string) => {
		if (!state) return;
		if (method === "views.reset" || n.instance !== state.instance) { void resync(); return; }
		if (n.seq !== state.seq + 1) { if (typeof n.seq === "number" && n.seq <= state.seq) return; void resync(); return; } // old, or a gap
		const p = n.project;
		if (isRecord(p) && p.removed === true && typeof p.id === "string") state = { ...state, seq: n.seq, projects: state.projects.filter((x) => x.id !== p.id) };
		else if (asView(p)) {
			const at = state.projects.findIndex((x) => x.id === p.id);
			const projects = at < 0 ? [...state.projects, p] : state.projects.map((x, i) => (i === at ? p : x));
			state = { ...state, seq: n.seq, projects: projects.toSorted((a, b) => a.settings.order - b.settings.order) };
		} else { void resync(); return; }
		onState(state, "change");
	};
	const take = (snap: State, why: Why) => {
		const was = state?.instance;
		state = { instance: snap.instance, seq: snap.seq, projects: snap.projects };
		onState(state, was !== undefined && was !== snap.instance ? "generation" : why);
		const later = held ?? [];
		held = null;
		for (const n of later) apply(n, String(n.method));
	};
	conn.onNotify((method, params) => {
		if (method !== "views.changed" && method !== "views.reset") return;
		if (sub !== null && params.sub !== sub) return;
		const n = { ...params, method };
		if (held) held.push(n); else apply(n, method);
	});
	let resyncing: Promise<void> | null = null;
	const resync = () => resyncing ??= (async () => {
		held = [];
		try {
			const snap = asSnapshot(await conn.call("views.snapshot", { sub }));
			if (!snap) throw new DaemonError("invalid", "the daemon's views.snapshot answer isn't one");
			take(snap, "snapshot");
		} catch { held = null; } // the connection is gone: its close says so, and a reconnect subscribes afresh
	})().finally(() => { resyncing = null; });

	const snap = asSnapshot(await conn.call("views.subscribe", scope));
	if (!snap) throw new DaemonError("invalid", "the daemon's views.subscribe answer isn't one");
	sub = snap.sub;
	held = (held ?? []).filter((n) => n.sub === sub);
	take(snap, "snapshot");
	return { sub, state: () => state as State, close: async () => { await conn.call("views.unsubscribe", { sub }).catch(() => {}); } };
}

export interface WatchOptions {
	connect: () => Promise<Connection>;
	scope: ScopeParams;
	onState: (s: State, why: Why) => void;
	onDown?: (why: DaemonError) => void; // a connection was lost or couldn't be made; it is tried again
	sleep?: (ms: number) => Promise<void>;
	signal?: AbortSignal;
}

// One subscription kept across connections until signal aborts. A refusal that a retry can't change (unauthorized,
// incompatible, refused, params) ends it with that error.
export async function watchViews({ connect, scope, onState, onDown = () => {}, sleep = Bun.sleep, signal }: WatchOptions): Promise<void> {
	let last: string | null = null, wait = 100;
	const fatal = (e: unknown) => !(e instanceof DaemonError) || !["unavailable", "too-large", "invalid"].includes(e.kind);
	while (!signal?.aborted) {
		let conn: Connection;
		try { conn = await connect(); } catch (e) {
			if (fatal(e)) throw e;
			onDown(e as DaemonError);
			await sleep(wait); wait = Math.min(wait * 2, 2000);
			continue;
		}
		const { promise: closed, resolve } = Promise.withResolvers<DaemonError | null>();
		conn.onClose(resolve);
		signal?.addEventListener("abort", () => resolve(null), { once: true });
		try {
			await subscribe(conn, scope, (s, why) => {
				const generation = last !== null && s.instance !== last;
				last = s.instance;
				onState(s, generation ? "generation" : why);
			});
			wait = 100;
		} catch (e) {
			conn.close();
			if (fatal(e)) throw e;
			onDown(e as DaemonError);
			await sleep(wait);
			continue;
		}
		const why = await closed;
		if (!why) { conn.close(); return; }
		onDown(why);
		await sleep(wait);
	}
}
