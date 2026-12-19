// The Tern host (src/integrations/tern-host.ts) on a fake tern, as test/support/host-lifecycle.js's host world: blocks in
// memory, each with its folder, its session, the command it runs (args, as tern inspect lists it), its exit status and
// whether it was closed. `tern inspect --json`, `new`, `close` and `rename` are answered in-process; each `tern wait` and
// `tern events` is a child with Bun.spawn's shape. lose() is Tern gone (every command fails, the events children end),
// restore() Tern back; reuse(block) gives the block another launch's command, as a restarted Tern reusing an id would,
// shellIn(block) a shell's (no launch token), respawn(block) a shell in a reused id announced only by pane_closed and
// pane_spawned events, and restoreBare(block) its own command without the env prefix (a Tern restoring it without its env).
// Beyond the lifecycle suite's: ternHostWorld(session, { session: false, window: "2" }) starts with the session not made
// yet, and a host targeting window key "2" (default ""), from a loop started in a pane (TERN_PANE 9) of window "7";
// shell(cwd) opens a tab with no launch token (a shell you opened) in the session; park(id) parks a block (inspect
// lists it detached, with no session); refuseNext({ made, shellAt, exists }) has the next `tern new` fail after making
// made blocks with its command (0, 1 or more), opening a shell at shellAt first and making the session first (exists:
// another maker won the race); closeWindow() and openWindow() take the host's window away (`tern new --window K` for a
// key other than the first's refuses: no window has it) and bring it back; failInspect(n) fails the next n inspects;
// failClose(id) refuses closing that block; commands() is every tern argv run or spawned, in order. daemon (option, and
// retarget's): the socket the loop's env names (TERN_PANE_SOCKET; null: none); retarget({ session, window, daemon })
// starts the next loops with those, on the same blocks (a renamed --session, another window key or another daemon);
// hide(id) takes a block out of this Tern's sight without closing it (it lives on where this loop can't see).
// For a client that isn't the loop (roundhouse agent): tern(argv) answers one tern command (argv without "tern"; focus
// too), and tab(cwd, command) opens a tab in the session running command, as a launch's would.
import { makeTernHost } from "../../src/integrations/tern-host.ts";

const answer = (code, out = "", err = "", timedOut = false) => ({ code, out, err, signal: null, timedOut });
const lines = () => {
	let ctl;
	const stdout = new ReadableStream({ start: (c) => { ctl = c; } });
	return { stdout, write: (t) => { try { ctl.enqueue(new TextEncoder().encode(t)); } catch {} }, end: () => { try { ctl.close(); } catch {} } };
};

export function ternHostWorld(session = "loop", { session: made = true, window = "", daemon = null } = {}) {
	const blocks = new Map(), events = new Set(), waits = new Set(), log = [], refusedClose = new Set();
	let next = 101, lost = false, timeout = null, refusal = null, inspectFails = 0, sessionMade = made, windowOpen = true;
	const emit = (e) => { for (const c of events) c.write(`${JSON.stringify(e)}\n`); };
	const recheck = () => { for (const w of [...waits]) w(); };
	const add = (cwd, s, args) => { const id = String(next++); blocks.set(id, { cwd, session: s, args, launched: args[0] === "-c", exited: null, closed: false, parked: false }); emit({ event: "pane_spawned", pane: Number(id) }); return id; };
	const listing = () => {
		const sessions = [...new Set([...(sessionMade ? [session] : []), ...[...blocks.values()].filter((b) => b.session !== session).map((b) => b.session)])];
		const shown = (s, parked) => [...blocks].filter(([, b]) => !b.closed && !b.hidden && b.parked === parked && (parked || b.session === s)).map(([id, b]) => ({ id: Number(id), cwd: b.cwd, exited: b.exited, program: "/bin/zsh", args: b.args }));
		return JSON.stringify({ sessions: sessions.map((name) => ({ name, tabs: [{ blocks: shown(name, false) }] })), detached: shown(null, true), clients: windowOpen ? [{ kind: "window", conn: 2, window }] : [] });
	};
	async function tern(argv) {
		log.push(argv);
		if (lost) return answer(1, "", `tern ${argv[0]}: no Tern is running (no session daemon on /tmp/tern.sock: No such file or directory (os error 2)); start Tern, or run this inside a Tern pane`);
		if (argv[0] === "inspect") return inspectFails > 0 && inspectFails-- ? answer(1, "", "tern inspect: the daemon is busy") : answer(0, listing());
		const key = argv.includes("--window") ? argv[argv.indexOf("--window") + 1] : "";
		if (argv[0] === "new" && !windowOpen && key !== "") return answer(1, "", `tern new: no window has key ${key}, and no window is open`);
		if (argv[0] === "new") {
			const dash = argv.indexOf("--"), cwd = argv[argv.indexOf("--cwd") + 1], args = ["-c", argv.slice(dash + 1).join(" ")];
			if (refusal) {
				const r = refusal; refusal = null;
				if (r.shellAt) add(r.shellAt, session, ["-l"]);
				if (r.exists) sessionMade = true;
				for (let i = 0; i < r.made; i++) add(cwd, argv[2], args);
				return answer(1, "", argv[1] === "session" && sessionMade ? `tern new: session ${session} already exists` : "tern new: refused");
			}
			if (timeout) { const t = timeout; timeout = null; if (argv[1] === "session") sessionMade = true; if (t.created) add(cwd, argv[2], args); return answer(124, "", "tern new: timed out", true); }
			if (argv[1] === "session") { if (sessionMade) return answer(1, "", `tern new: session ${session} already exists`); sessionMade = true; }
			else if (!sessionMade) return answer(1, "", `tern new: no session ${session}`);
			return answer(0, JSON.stringify({ block: Number(add(cwd, argv[2], args)) }));
		}
		if (argv[0] === "close") {
			const b = blocks.get(argv[1]);
			if (!b || b.closed || b.hidden) return answer(1, "", `tern close: no block is called \`${argv[1]}\``);
			if (refusedClose.has(argv[1])) return answer(1, "", "tern close: the block is busy");
			b.closed = true;
			emit({ event: "pane_closed", pane: Number(argv[1]) });
			recheck();
			return answer(0);
		}
		if (argv[0] === "rename") return answer(0);
		if (argv[0] === "focus") { const b = blocks.get(argv[1]); return b && !b.closed && !b.hidden ? answer(0) : answer(1, "", `tern focus: no block is called \`${argv[1]}\``); }
		throw new Error(`unexpected tern ${argv.join(" ")}`);
	}
	// `tern wait <block> --until exit --json`: its status once the block exits, or nothing (exit 1) once it is closed,
	// unknown or Tern is gone.
	function wait(id) {
		const out = lines(), { promise: exited, resolve } = Promise.withResolvers();
		const check = () => {
			const b = blocks.get(id);
			if (lost || !b || b.closed || b.hidden) { waits.delete(check); out.end(); resolve(1); }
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
		launches: () => [...blocks.values()].filter((b) => b.launched).length,
		closed: () => [...blocks].filter(([, b]) => b.closed).map(([id]) => id),
		timeoutNext: (created) => { timeout = { created }; },
		refuseNext: ({ made = 0, shellAt = null, exists = false } = {}) => { refusal = { made, shellAt, exists }; },
		shell: (cwd) => add(cwd, session, ["-l"]),
		park: (id) => { blocks.get(String(id)).parked = true; },
		closeWindow: () => { windowOpen = false; emit({ event: "client_left", conn: 2 }); },
		openWindow: () => { windowOpen = true; emit({ event: "client_connected", kind: "window", conn: 2, window }); },
		failInspect: (n) => { inspectFails = n; },
		failClose: (id) => { refusedClose.add(String(id)); },
		commands: () => log,
		lose: () => { lost = true; for (const c of [...events]) c.end(); recheck(); },
		restore: () => { lost = false; },
		exit: (id, status) => { blocks.get(String(id)).exited = status; emit({ event: "pane_exited", pane: Number(id), status }); recheck(); },
		reuse: (id) => { const b = blocks.get(String(id)); b.args = ["-c", "env ROUNDHOUSE_LAUNCH=another-launch omp"]; },
		shellIn: (id) => { blocks.get(String(id)).args = ["-l"]; },
		respawn: (id) => { const b = blocks.get(String(id)); emit({ event: "pane_closed", pane: Number(id) }); Object.assign(b, { args: ["-l"], exited: null }); emit({ event: "pane_spawned", pane: Number(id) }); },
		restoreBare: (id) => { const b = blocks.get(String(id)); b.args = ["-c", b.args[1].replace(/^env (\S+=\S* )+/, "")]; },
		retarget: (o) => { ({ session = session, window = window, daemon = daemon } = o); },
		hide: (id) => { blocks.get(String(id)).hidden = true; },
		tern,
		tab: (cwd, command) => add(cwd, session, ["-c", command]),
		host({ dir, time, after, gone, alert }) {
			const cleanups = [];
			const run = async (cmd) => { if (cmd[0] !== "tern") throw new Error(`unexpected ${cmd.join(" ")}`); return tern(cmd.slice(1)); };
			const must = async (cmd) => { const r = await run(cmd); if (r.code) throw Object.assign(new Error(r.err), { status: r.code, timedOut: r.timedOut }); return r.out; };
			const spawn = (cmd) => { log.push(cmd.slice(1)); return cmd[1] === "wait" ? wait(cmd[2]) : eventsChild(); };
			const host = makeTernHost({ session, window, platform: "darwin", tool: dir, root: dir, env: { TERN_PANE: "9", TERN_WINDOW_KEY: "7", ...(daemon ? { TERN_PANE_SOCKET: daemon } : {}) }, run, must, spawn, time, ms: (n) => n, after, gone, alert, broke: () => {}, cleanups });
			return { host, start: () => host.start(), stop: () => { for (const c of cleanups) c(); } };
		},
	};
}
