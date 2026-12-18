// The Tern host (src/integrations/tern-host.ts) on a fake tern, as test/support/host-lifecycle.js's host world: blocks in
// memory, each with its folder, its session, the command it runs (args, as tern inspect lists it), its exit status and
// whether it was closed. `tern inspect --json`, `new`, `close` and `rename` are answered in-process; each `tern wait` and
// `tern events` is a child with Bun.spawn's shape. lose() is Tern gone (every command fails, the events children end),
// restore() Tern back; reuse(block) gives the block another launch's command, as a restarted Tern reusing an id would.
import { makeTernHost } from "../../src/integrations/tern-host.ts";

const answer = (code, out = "", err = "", timedOut = false) => ({ code, out, err, signal: null, timedOut });
const lines = () => {
	let ctl;
	const stdout = new ReadableStream({ start: (c) => { ctl = c; } });
	return { stdout, write: (t) => { try { ctl.enqueue(new TextEncoder().encode(t)); } catch {} }, end: () => { try { ctl.close(); } catch {} } };
};

export function ternHostWorld(session = "loop") {
	const blocks = new Map(), events = new Set(), waits = new Set();
	let next = 101, lost = false, timeout = null;
	const emit = (e) => { for (const c of events) c.write(`${JSON.stringify(e)}\n`); };
	const recheck = () => { for (const w of [...waits]) w(); };
	const listing = () => {
		const sessions = [...new Set([session, ...[...blocks.values()].map((b) => b.session)])];
		const shown = (s) => [...blocks].filter(([, b]) => !b.closed && b.session === s).map(([id, b]) => ({ id: Number(id), cwd: b.cwd, exited: b.exited, program: "/bin/zsh", args: b.args }));
		return JSON.stringify({ sessions: sessions.map((name) => ({ name, tabs: [{ blocks: shown(name) }] })), detached: [], clients: [{ kind: "window", conn: 2 }] });
	};
	async function tern(argv) {
		if (lost) return answer(1, "", "tern: no daemon is running");
		if (argv[0] === "inspect") return answer(0, listing());
		if (argv[0] === "new") {
			const dash = argv.indexOf("--"), id = String(next++);
			blocks.set(id, { cwd: argv[argv.indexOf("--cwd") + 1], session: argv[2], args: ["-c", argv.slice(dash + 1).join(" ")], exited: null, closed: false });
			if (timeout) { const t = timeout; timeout = null; if (!t.created) blocks.delete(id); else emit({ event: "pane_spawned", pane: Number(id) }); return answer(124, "", "tern new: timed out", true); }
			emit({ event: "pane_spawned", pane: Number(id) });
			return answer(0, JSON.stringify({ block: Number(id) }));
		}
		if (argv[0] === "close") {
			const b = blocks.get(argv[1]);
			if (!b || b.closed) return answer(1, "", "no such block");
			b.closed = true;
			emit({ event: "pane_closed", pane: Number(argv[1]) });
			recheck();
			return answer(0);
		}
		if (argv[0] === "rename") return answer(0);
		throw new Error(`unexpected tern ${argv.join(" ")}`);
	}
	// `tern wait <block> --until exit --json`: its status once the block exits, or nothing (exit 1) once it is closed,
	// unknown or Tern is gone.
	function wait(id) {
		const out = lines(), { promise: exited, resolve } = Promise.withResolvers();
		const check = () => {
			const b = blocks.get(id);
			if (lost || !b || b.closed) { waits.delete(check); out.end(); resolve(1); }
			else if (b.exited !== null) { waits.delete(check); out.write(JSON.stringify({ block: Number(id), status: b.exited })); out.end(); resolve(b.exited); }
		};
		waits.add(check);
		queueMicrotask(check);
		return { stdout: out.stdout, exited, kill: () => { waits.delete(check); out.end(); resolve(1); } };
	}
	// `tern events`: each emitted line until Tern is lost or the child is killed.
	function eventsChild() {
		const out = lines(), err = lines(), { promise: exited, resolve } = Promise.withResolvers();
		const child = { write: out.write, end: () => { events.delete(child); out.end(); err.end(); resolve(lost ? 1 : 0); } };
		if (lost) queueMicrotask(child.end); else events.add(child);
		return { stdout: out.stdout, stderr: err.stdout, exited, kill: child.end };
	}
	return {
		launches: () => [...blocks.values()].length,
		closed: () => [...blocks].filter(([, b]) => b.closed).map(([id]) => id),
		timeoutNext: (created) => { timeout = { created }; },
		lose: () => { lost = true; for (const c of [...events]) c.end(); recheck(); },
		restore: () => { lost = false; },
		exit: (id, status) => { blocks.get(String(id)).exited = status; emit({ event: "pane_exited", pane: Number(id), status }); recheck(); },
		reuse: (id) => { const b = blocks.get(String(id)); b.args = ["-c", "env ROUNDHOUSE_LAUNCH=another-launch omp"]; },
		host({ dir, time, after, gone, alert }) {
			const cleanups = [];
			const run = async (cmd) => { if (cmd[0] !== "tern") throw new Error(`unexpected ${cmd.join(" ")}`); return tern(cmd.slice(1)); };
			const must = async (cmd) => { const r = await run(cmd); if (r.code) throw Object.assign(new Error(r.err), { status: r.code, timedOut: r.timedOut }); return r.out; };
			const spawn = (cmd) => (cmd[1] === "wait" ? wait(cmd[2]) : eventsChild());
			const host = makeTernHost({ session, platform: "darwin", tool: dir, root: dir, env: {}, run, must, spawn, time, ms: (n) => n, after, gone, alert, broke: () => {}, cleanups });
			return { host, start: () => host.start(), stop: () => { for (const c of cleanups) c(); } };
		},
	};
}
