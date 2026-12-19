// What the loop sees of Tern: one long-lived `tern events` child and an inspect after each event it names.
import { errorMessage } from "../config/load.ts";
import { isRecord } from "../runtime/files.ts";

// The `tern events` child as the view uses it (Bun.spawn's shape, or a test's stand-in).
export interface TernChild { stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array>; exited: Promise<number>; kill(): void }
export type TernSpawn = (cmd: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdout: "pipe"; stderr: "pipe" }) => TernChild;
// A block as tern inspect shows it (id, exited status, …), with its session's name (null: parked, in no tab).
export type TernBlock = { id?: unknown; exited?: number | null; session?: string | null; [field: string]: unknown };
export interface TernView {
	ready: Promise<void>;
	known(): boolean;
	block(id: unknown): TernBlock | null | undefined;
	ids(): string[];
	hasSession(name: string): boolean;
	// The window clients open (key: those showing that window key, or whose key isn't known); null when nothing is known.
	windows(key?: string): number | null;
	add(id: string | number, session: string): void;
	close(): void;
}
const list = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []);
// What the loop knows of Tern: its blocks (id → tern inspect's block, with its session's name; a parked block, in no tab,
// is one too, with no session: inspect lists it under `detached` without naming its deck's session), the names of its
// sessions and its window clients. One `tern events` child keeps it current from its JSON lines (TERN_EVENTS: a block
// spawned, exited or closed, a client connecting or leaving); inspect() (tern inspect's parsed JSON) is read once as
// each child starts, and the lines that came meanwhile are applied over it. The stream is a hint, never the only
// source: while no child runs or its read failed, nothing is known (block() and windows() answer null), and a child
// that ends is started again, with a fresh read, after a backoff that doubles from 1 s to 60 s and resets once one
// has run a minute. changed(id) hears of each block an event touched, changed() of each fresh read; broke(why) of
// each child that ended. spawn has Bun.spawn's shape; after(fn, ms) schedules (the loop's timers); ms scales periods;
// window, when given, is the window key the child follows (--window), as the host's other tern calls do.
// ponytail: a change between the child's start and its subscription is missed until the next read; Tern says nothing
// when it has subscribed.
export const TERN_EVENTS = "pane_spawned,pane_exited,pane_closed,client_connected,client_left";

export function makeTernView({ spawn, env, cwd, window, inspect, after = setTimeout, ms = (n) => n, changed = () => {}, broke = () => {} }: { spawn: TernSpawn; env?: NodeJS.ProcessEnv; cwd?: string; window?: string; inspect: () => Promise<unknown>; after?: (fn: () => void, ms: number) => unknown; ms?: (n: number) => number; changed?: (id?: string) => void; broke?: (why: string) => void }): TernView {
	const blocks = new Map<string, TernBlock>(), sessions = new Set<string>(), windows = new Map<unknown, string | null>(); // conn → its window key (null: not said)
	let known = false, child: TernChild | null = null, closed = false, backoff = 1000;
	const first = Promise.withResolvers<void>();
	const retry = () => { if (!closed) { after(start, ms(backoff)); backoff = Math.min(backoff * 2, 60_000); } };
	function apply(e: unknown) {
		const ev = isRecord(e) ? e : {};
		const id = ev.pane == null ? null : String(ev.pane);
		if (id !== null && ev.event === "pane_spawned" && !blocks.has(id)) blocks.set(id, { id: ev.pane, exited: null });
		else if (id !== null && ev.event === "pane_exited") blocks.set(id, { ...(blocks.get(id) ?? { id: ev.pane }), exited: typeof ev.status === "number" ? ev.status : -1 });
		else if (id !== null && ev.event === "pane_closed") blocks.delete(id);
		else if (ev.event === "client_connected" && ev.kind === "window") windows.set(ev.conn, typeof ev.window === "string" ? ev.window : null);
		else if (ev.event === "client_left") windows.delete(ev.conn);
		if (id) changed(id);
	}
	function start() {
		if (closed) return;
		known = false;
		let p: TernChild, early: unknown[] | null = [], inspectFailed = false; // early: lines read before inspect answered, applied over it
		try { p = child = spawn(["tern", "events", "--filter", TERN_EVENTS, ...(window === undefined ? [] : ["--window", window])], { cwd, env, stdout: "pipe", stderr: "pipe" }); }
		catch (e) { child = null; broke(`tern events didn't start: ${errorMessage(e)}`); first.resolve(); return retry(); }
		const stderr = new Response(p.stderr).text().catch(() => "");
		(async () => {
			const dec = new TextDecoder();
			let buf = "";
			for await (const chunk of p.stdout) {
				buf += dec.decode(chunk, { stream: true });
				for (let nl; (nl = buf.indexOf("\n")) >= 0; buf = buf.slice(nl + 1)) {
					let e: unknown;
					try { e = JSON.parse(buf.slice(0, nl)); } catch { continue; }
					if (child !== p) return;
					if (early) early.push(e); else apply(e);
				}
			}
		})().catch(() => {});
		inspect().then((t) => {
			if (child !== p) return;
			if (!isRecord(t)) throw new Error("it answered nothing usable");
			blocks.clear(); sessions.clear(); windows.clear();
			for (const s of list(t.sessions)) {
				const name = typeof s.name === "string" ? s.name : null;
				if (name !== null) sessions.add(name);
				for (const tab of list(s.tabs)) for (const b of list(tab.blocks)) blocks.set(String(b.id), { ...b, session: name });
			}
			// A parked block has no tab, yet it's alive: a worker the user parked must never read as gone.
			for (const b of list(t.detached)) blocks.set(String(b.id), { ...b, session: null });
			for (const c of list(t.clients)) if (c.kind === "window") windows.set(c.conn, typeof c.window === "string" ? c.window : null);
			known = true;
			for (const e of (early ?? []).splice(0)) apply(e);
			early = null;
			after(() => { if (child === p) backoff = 1000; }, ms(60_000));
			changed();
		}).catch((e) => {
			if (child !== p) return;
			known = false;
			inspectFailed = true; // the kill below ends the child: its exit handler retries without a second message
			broke(`tern inspect: ${errorMessage(e)}`);
			p.kill();
		}).finally(() => first.resolve());
		p.exited.then(async (code) => {
			if (child !== p) return;
			child = null;
			known = false;
			if (closed) return;
			const said = (await stderr).split("\n").map((l) => l.trim()).find(Boolean);
			if (!inspectFailed) broke(`tern events exited ${code}${said ? `: ${said}` : ""}`);
			retry();
		});
	}
	const view: TernView = {
		ready: first.promise,
		known: () => known,
		// The block as Tern shows it, undefined once it's gone, null when nothing is known.
		block: (id) => (known ? blocks.get(String(id)) : null),
		ids: () => [...blocks.keys()],
		hasSession: (name) => known && sessions.has(name),
		windows: (key) => (known ? [...windows.values()].filter((k) => key === undefined || k === null || k === key).length : null),
		// A tab the loop just made: known before its pane_spawned line comes, so it never reads as gone.
		add: (id, session) => { if (!blocks.has(String(id))) blocks.set(String(id), { id: Number(id), exited: null, session }); sessions.add(session); },
		close: () => { closed = true; const p = child; child = null; p?.kill(); },
	};
	start();
	return view;
}
