// The shared views from a client's side (./service.ts serves them): subscribe keeps one subscription's state on a
// connection, watchViews keeps it across connections. Every client (the CLI, OpenTUI, the Tern bridge) uses these, so
// each recovers the same way:
// - the snapshot is the state; each views.changed with the next seq replaces (or removes) one project, in order;
// - a seq gap or a views.reset (the daemon dropped this client's changes: it was slow) asks for a fresh snapshot, and
//   what arrives meanwhile is held and applied after it only if it is newer than it (a snapshot's answer and the changes
//   after it can arrive in either order); a gap or reset among them, or more than HELD_MAX of them, reads afresh again;
// - a fresh snapshot that fails while the connection stays open (a timeout, an invalid or too-large answer) ends the
//   subscription, on the daemon too (views.unsubscribe, so its slot on a shared connection is free again), and is
//   reported (onFail), never left as a view that silently stops following;
// - a closed connection (the daemon stopped, restarted or was replaced) is reconnected and subscribed again: the new
//   snapshot replaces everything, and an instance other than the last one's is reported as a new generation, so
//   nothing decided on the old daemon's views (a basis) carries over. A too-large answer ends the watch: the scope
//   doesn't fit a frame, and asking again gets the same answer.
// Everything read from the daemon is checked here before it is state.
import { DaemonError, type Connection } from "../daemon/client.ts";
import { isRecord } from "../runtime/files.ts";
import type { ProjectView } from "./model.ts";

export type ScopeParams = { scope: "dashboard" } | { scope: "project"; id: string };
export interface State { instance: string; seq: number; projects: ProjectView[] }
// why: snapshot (a first or fresh one: gap, slow, reconnect), change, generation (a snapshot from another daemon instance)
export type Why = "snapshot" | "change" | "generation";

const asView = (v: unknown): v is ProjectView => isRecord(v) && typeof v.id === "string" && typeof v.revision === "number" && isRecord(v.actions) && isRecord(v.settings);
function asSnapshot(v: unknown): (State & { sub: string }) | null {
	if (!isRecord(v) || typeof v.sub !== "string" || typeof v.instance !== "string" || typeof v.seq !== "number" || !Array.isArray(v.projects) || !v.projects.every(asView)) return null;
	return { sub: v.sub, instance: v.instance, seq: v.seq, projects: v.projects };
}

export interface Subscription { sub: string; state: () => State; close: () => Promise<void> }

export const HELD_MAX = 1000;

// One subscription on conn; onState hears every new state until close. Throws a DaemonError if the daemon refuses it,
// leaving nothing registered on conn. onFail hears why a fresh snapshot failed; the subscription has ended then and
// reports nothing more (by default the connection is closed, so its close says so). Once ended or closed, its listener
// is gone and nothing (a snapshot in flight included) reaches onState, so a connection shared by many short
// subscriptions holds only the live ones.
export async function subscribe(conn: Connection, scope: ScopeParams, onState: (s: State, why: Why) => void, onFail: (why: DaemonError) => void = () => conn.close()): Promise<Subscription> {
	let sub: string | null = null, state: State | null = null, ended = false;
	let held: Record<string, unknown>[] | null = []; // notifications while a snapshot is awaited; null: none awaited
	let resyncing = false, again = false; // again: something asked for a fresh read while one was in flight
	const apply = (n: Record<string, unknown>, method: string) => {
		if (!state || ended) return;
		if (method === "views.reset" || n.instance !== state.instance) { resync(); return; }
		if (n.seq !== state.seq + 1) { if (typeof n.seq === "number" && n.seq <= state.seq) return; resync(); return; } // old, or a gap
		const p = n.project;
		if (isRecord(p) && p.removed === true && typeof p.id === "string") state = { ...state, seq: n.seq, projects: state.projects.filter((x) => x.id !== p.id) };
		else if (asView(p)) {
			const at = state.projects.findIndex((x) => x.id === p.id);
			const projects = at < 0 ? [...state.projects, p] : state.projects.map((x, i) => (i === at ? p : x));
			state = { ...state, seq: n.seq, projects: projects.toSorted((a, b) => a.settings.order - b.settings.order) };
		} else { resync(); return; }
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
	const off = conn.onNotify((method, params) => {
		if (ended || (method !== "views.changed" && method !== "views.reset")) return;
		if (sub !== null && params.sub !== sub) return;
		const n = { ...params, method };
		if (!held) apply(n, method);
		else if (held.length < HELD_MAX) held.push(n);
		else { held = []; again = true; } // too many to hold: none is trusted, a fresh read follows
	});
	const dispose = () => { ended = true; held = null; off(); };
	const resync = () => {
		if (resyncing) { again = true; return; }
		resyncing = true;
		void (async () => {
			try {
				do {
					again = false;
					held = [];
					const snap = asSnapshot(await conn.call("views.snapshot", { sub }));
					if (ended) return;
					if (!snap) throw new DaemonError("invalid", "the daemon's views.snapshot answer isn't one");
					take(snap, "snapshot");
				} while (again && !ended);
			} catch (e) {
				if (ended) return;
				dispose();
				void conn.call("views.unsubscribe", { sub }).catch(() => {}); // refused when the daemon already ended it (too-large)
				onFail(e instanceof DaemonError ? e : new DaemonError("invalid", e instanceof Error ? e.message : String(e)));
			} finally { resyncing = false; }
		})();
	};

	let snap: (State & { sub: string }) | null;
	try { snap = asSnapshot(await conn.call("views.subscribe", scope)); } catch (e) { dispose(); throw e; }
	if (!snap) { dispose(); throw new DaemonError("invalid", "the daemon's views.subscribe answer isn't one"); }
	sub = snap.sub;
	held = (held ?? []).filter((n) => n.sub === sub);
	take(snap, "snapshot");
	if (again) resync();
	return { sub, state: () => state as State, close: async () => { dispose(); await conn.call("views.unsubscribe", { sub }).catch(() => {}); } };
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
// incompatible, refused, params, too-large) ends it with that error; anything else is reported (onDown) and tried
// again, waiting twice as long each time up to 2 s until a subscription answers.
export async function watchViews({ connect, scope, onState, onDown = () => {}, sleep = Bun.sleep, signal }: WatchOptions): Promise<void> {
	let last: string | null = null, wait = 100;
	const fatal = (e: unknown) => !(e instanceof DaemonError) || !["unavailable", "invalid"].includes(e.kind);
	const down = async (e: DaemonError) => { onDown(e); await sleep(wait); wait = Math.min(wait * 2, 2000); };
	while (!signal?.aborted) {
		let conn: Connection;
		try { conn = await connect(); } catch (e) {
			if (fatal(e)) throw e;
			await down(e as DaemonError);
			continue;
		}
		if (signal?.aborted) { conn.close(); return; } // aborted while connecting: its abort listener would never fire
		const { promise: closed, resolve } = Promise.withResolvers<DaemonError | null>();
		let live = true; // nothing this connection delivers is reported once it is given up
		const abort = () => { resolve(null); conn.close(); };
		const offClose = conn.onClose(resolve);
		signal?.addEventListener("abort", abort, { once: true });
		// this connection's registrations go with it, so a long watch over many reconnects holds only the current one's
		const release = () => { live = false; offClose(); signal?.removeEventListener("abort", abort); };
		try {
			await subscribe(conn, scope, (s, why) => {
				if (!live) return;
				const generation = last !== null && s.instance !== last;
				last = s.instance;
				onState(s, generation ? "generation" : why);
			}, resolve);
			wait = 100;
		} catch (e) {
			release();
			conn.close();
			if (signal?.aborted) return;
			if (fatal(e)) throw e;
			await down(e as DaemonError);
			continue;
		}
		const why = await closed;
		release();
		conn.close();
		if (!why) return;
		if (fatal(why)) throw why;
		await down(why);
	}
}
