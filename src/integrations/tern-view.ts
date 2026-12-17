// What the loop sees of Tern: one long-lived `tern events` child and an inspect after each event it names.

// What the loop knows of Tern: its blocks (id → tern inspect's block, with its session's name; a parked block, in no tab,
// is one too, with no session: inspect lists it under `detached` without naming its deck's session), the names of its
// sessions and its window clients. One `tern events` child keeps it current from its JSON lines (TERN_EVENTS: a block
// spawned, exited or closed, a client connecting or leaving); inspect() (tern inspect's parsed JSON) is read once as
// each child starts, and the lines that came meanwhile are applied over it. The stream is a hint, never the only
// source: while no child runs or its read failed, nothing is known (block() and windows() answer null), and a child
// that ends is started again, with a fresh read, after a backoff that doubles from 1 s to 60 s and resets once one
// has run a minute. changed(id) hears of each block an event touched, changed() of each fresh read; broke(why) of
// each child that ended. spawn has Bun.spawn's shape; after(fn, ms) schedules (the loop's timers); ms scales periods.
// ponytail: a change between the child's start and its subscription is missed until the next read; Tern says nothing
// when it has subscribed.
export const TERN_EVENTS = "pane_spawned,pane_exited,pane_closed,client_connected,client_left";

export function makeTernView({ spawn, env, cwd, inspect, after = setTimeout, ms = (n) => n, changed = () => {}, broke = () => {} }) {
	const blocks = new Map(), sessions = new Set(), windows = new Set();
	let known = false, child = null, closed = false, backoff = 1000, first;
	const view = { ready: new Promise((r) => { first = r; }) };
	const retry = () => { if (!closed) { after(start, ms(backoff)); backoff = Math.min(backoff * 2, 60_000); } };
	function apply(e) {
		const id = e?.pane == null ? null : String(e.pane);
		if (e?.event === "pane_spawned" && !blocks.has(id)) blocks.set(id, { id: e.pane, exited: null });
		else if (e?.event === "pane_exited") blocks.set(id, { ...(blocks.get(id) ?? { id: e.pane }), exited: e.status ?? -1 });
		else if (e?.event === "pane_closed") blocks.delete(id);
		else if (e?.event === "client_connected" && e.kind === "window") windows.add(e.conn);
		else if (e?.event === "client_left") windows.delete(e.conn);
		if (id) changed(id);
	}
	function start() {
		if (closed) return;
		known = false;
		let p, early = [], inspectFailed = false; // early: lines read before inspect answered, applied over it
		try { p = child = spawn(["tern", "events", "--filter", TERN_EVENTS], { cwd, env, stdout: "pipe", stderr: "pipe" }); }
		catch (e) { child = null; broke(`tern events didn't start: ${e.message}`); first(); return retry(); }
		const stderr = new Response(p.stderr).text().catch(() => "");
		(async () => {
			const dec = new TextDecoder();
			let buf = "";
			for await (const chunk of p.stdout) {
				buf += dec.decode(chunk, { stream: true });
				for (let nl; (nl = buf.indexOf("\n")) >= 0; buf = buf.slice(nl + 1)) {
					let e;
					try { e = JSON.parse(buf.slice(0, nl)); } catch { continue; }
					if (child !== p) return;
					if (early) early.push(e); else apply(e);
				}
			}
		})().catch(() => {});
		inspect().then((t) => {
			if (child !== p) return;
			if (!t || typeof t !== "object") throw new Error("it answered nothing usable");
			blocks.clear(); sessions.clear(); windows.clear();
			for (const s of t.sessions ?? []) {
				sessions.add(s.name);
				for (const tab of s.tabs ?? []) for (const b of tab.blocks ?? []) blocks.set(String(b.id), { ...b, session: s.name });
			}
			// A parked block has no tab, yet it's alive: a worker the user parked must never read as gone.
			for (const b of t.detached ?? []) blocks.set(String(b.id), { ...b, session: null });
			for (const c of t.clients ?? []) if (c.kind === "window") windows.add(c.conn);
			known = true;
			for (const e of early.splice(0)) apply(e);
			early = null;
			after(() => { if (child === p) backoff = 1000; }, ms(60_000));
			changed();
		}).catch((e) => {
			if (child !== p) return;
			known = false;
			inspectFailed = true; // the kill below ends the child: its exit handler retries without a second message
			broke(`tern inspect: ${e?.message ?? e}`);
			p.kill();
		}).finally(first);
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
	view.known = () => known;
	// The block as Tern shows it, undefined once it's gone, null when nothing is known.
	view.block = (id) => (known ? blocks.get(String(id)) : null);
	view.ids = () => [...blocks.keys()];
	view.hasSession = (name) => known && sessions.has(name);
	view.windows = () => (known ? windows.size : null);
	// A tab the loop just made: known before its pane_spawned line comes, so it never reads as gone.
	view.add = (id, session) => { if (!blocks.has(String(id))) blocks.set(String(id), { id: Number(id), exited: null, session }); sessions.add(session); };
	view.close = () => { closed = true; const p = child; child = null; p?.kill(); };
	start();
	return view;
}
