// roundhouse start|stop|restart|pause|resume, and the foreground `run`: the daemon's loop operations (loops.*,
// src/daemon/supervisor.ts) from the CLI. main(deps) (argv as after `roundhouse`) returns the exit code.
// - Each acts on one registered project (./target.ts: an id, a path, a display name only one project has, or the
//   checkout it runs in) or, for start, restart and stop, on --all: the projects that action applies to now, previewed
//   with how each would run, as tokens id@revision:basis. The basis binds the action as asked (stop or stop --now, and
//   start's options), the loop revision, the owner generation it reaches and the checkout and launch settings it runs
//   with (src/views/model.ts expectOf, as a view's action). A terminal asks before acting; with none, --confirm
//   <token>,… names the previewed set (exit 2 without it: nothing done). Only that set is acted on: each target is
//   reviewed again and sent with what it expects, which the supervisor checks in its checkout's queue; a target removed
//   or changed since is skipped and reported, never replaced by another project of the same name.
// - start [--host tern|headless] [--slots N] [--paused] [--runs]: the host is the explicit one, else the project's saved
//   preference, else headless (the CLI's interface); a host that can't run here is refused, never swapped. --slots goes
//   with the start (loops.start, at the registry revision listed): the daemon saves it only when that start launches a
//   loop; a refused start saves nothing, and a loop already running keeps its count (another one is refused: `projects
//   set --slots` changes a running loop's). stop drains; stop --now detaches.
// - run (no --session, no daemon --launch, no --issue/--epic; parsed by src/cli/args.ts): starts the loop of the
//   checkout it runs in as start does, then follows it until it ends: exit 0 once it stopped, 1 when it failed. The
//   first Ctrl-C or SIGTERM drains it, a second Ctrl-C detaches it (its sessions left for the next loop); a hangup (the
//   terminal closed) ends only the following, exit 129: the daemon keeps the loop.
// Exit: 0 done (or already so), 1 refused, stale or unavailable (said with the next step), 2 a usage error.
import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { DaemonError, connect as daemonConnect, type ConnectOptions, type Connection } from "../daemon/client.ts";
import { MODEL_FLAGS, validHost, type Host, type Models } from "../daemon/loops-store.ts";
import { parseArgs, type LoopArgs } from "../cli/args.ts";
import { atomicWrite, isRecord } from "../runtime/files.ts";
import { runCommand, type RunCommand } from "../runtime/command.ts";
import { lockOwner, ownerAlive } from "../runtime/owner-lock.ts";
import { pidAlive } from "../runtime/process.ts";
import { isUuid, projectsDir } from "../runtime/project-state.ts";
import { RegistryError, type Listed } from "./registry.ts";
import { resolveTarget } from "./target.ts";
import { expectOf, type Action } from "../views/model.ts";

export const USAGE = "usage: roundhouse start [PROJECT | --all [--confirm ID@REV:BASIS,...]] [--host tern|headless] [--slots N] [--paused] [--runs] [--json] | restart|stop [PROJECT | --all [--confirm ID@REV:BASIS,...]] [--json] (stop: [--now]) | pause|resume [PROJECT] [--json]";

type Sig = "SIGINT" | "SIGTERM" | "SIGHUP";
export interface ControlDeps {
	argv: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	run?: RunCommand;
	stdout?: (s: string) => void;
	stderr?: (s: string) => void;
	connect?: (opts: ConnectOptions) => Promise<Connection>;
	ask?: ((question: string) => Promise<boolean>) | null; // a terminal's yes/no; null: no terminal to ask on
	onSignal?: (fn: (sig: Sig) => void) => () => void; // run's signals; returns its removal
	sleep?: (ms: number) => Promise<void>;
}

interface Loop { desired: { run: boolean; revision: number; host: Host; mode: string; slots: number; paused: boolean; stop: string | null; error: string | null; launch: unknown } | null; observed: { act: string | null; alive: boolean; pid: number | null; owner: string | null; error: string | null; child: number | null } }
interface Result { id: string; did: string; revision: number; desired: Loop["desired"] }
const METHOD = { start: "loops.start", stop: "loops.drain", restart: "loops.restart", pause: "loops.pause", resume: "loops.resume" } as const;
type Verb = keyof typeof METHOD;
const short = (id: string) => id.slice(0, 8);

const realAsk = async (q: string) => {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try { return /^y(es)?$/i.test((await rl.question(q)).trim()); } finally { rl.close(); }
};
const realSignals = (fn: (sig: Sig) => void) => {
	const on = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((s) => { const h = () => fn(s); process.on(s, h); return () => process.off(s, h); });
	return () => { for (const off of on) off(); };
};

async function lists(c: Connection): Promise<{ revision: number; projects: Listed[]; loops: Map<string, Loop> }> {
	const p = await c.call("projects.list"), l = await c.call("loops.list");
	if (!isRecord(p) || !Array.isArray(p.projects) || typeof p.revision !== "number" || !isRecord(l) || !Array.isArray(l.loops)) throw new DaemonError("invalid", "the daemon's projects.list or loops.list answer isn't one");
	return { revision: p.revision, projects: p.projects as Listed[], loops: new Map((l.loops as (Loop & { id: string })[]).map((x) => [x.id, x])) }; // the daemon's own answers
}

// How a loop runs, in words.
const onHost = (d: { host: string; mode: string; slots: number; paused: boolean }) => `on host ${d.host}, ${d.mode === "runs" ? "its saved Runs alone" : `${d.slots} slot${d.slots === 1 ? "" : "s"}${d.paused ? ", paused" : ""}`}`;
// What a loop action did, in words.
function said(verb: Verb | "stop --now", p: Listed, r: Result): string {
	const d = r.desired, name = `${p.shown} (${short(p.id)})`;
	const how = d ? onHost(d) : "";
	switch (r.did) {
		case "started": return `Started ${name}'s loop ${how}.`;
		case "adopted": return `${name}'s loop was already running: the daemon keeps it now, ${how}.`;
		case "paused": return `Paused ${name}'s loop: no new sessions; running ones finish. It stays paused across restarts until resume.`;
		case "resumed": return `Resumed ${name}'s loop.`;
		case "draining": return `Stopping ${name}'s loop: no new sessions; it exits once the running ones are finalized.`;
		case "detached": return `Stopped ${name}'s loop now: its running sessions are left for the next loop.`;
		case "restarting": return `Restarting ${name}'s loop ${how}: the new loop takes over its sessions.`;
		default: return `Nothing changed: ${name}'s loop ${verb === "start" ? `already runs ${how}` : verb === "pause" ? "is already paused" : verb === "resume" ? "isn't paused" : "isn't running"}.`;
	}
}

const models = (a: LoopArgs): Models | undefined => {
	const m = Object.fromEntries((Object.keys(MODEL_FLAGS) as (keyof Models)[]).flatMap((k) => (a[k] ? [[k, a[k]]] : [])));
	return Object.keys(m).length ? m : undefined;
};

export async function main({ argv, cwd = process.cwd(), env = process.env, platform = process.platform, run = runCommand, stdout = console.log, stderr = console.error, connect = daemonConnect, ask, onSignal = realSignals, sleep = Bun.sleep }: ControlDeps): Promise<number> {
	const [verbArg, ...rest] = argv;
	const who = `roundhouse ${verbArg}`;
	const fail = (e: unknown) => {
		if (e instanceof DaemonError || e instanceof RegistryError) { stderr(`${who}: ${e.message}${e.next ? `. ${e.next}` : ""}`); return 1; }
		throw e;
	};
	const deps = { env, platform, run, cwd };
	const writer = () => connect({ env, platform, role: "writer", start: true, timeout: 60_000 });
	if (verbArg === "run") {
		const a = parseArgs(argv);
		if (a.error !== undefined || !a.foreground) { stderr(a.error ?? `${who}: not a foreground run`); return 2; }
		try { return await follow(a); } catch (e) { return fail(e); }
	}
	if (!(verbArg && verbArg in METHOD)) { stderr(USAGE); return 2; }
	const verb = verbArg as Verb;
	if (rest.includes("--help") || rest.includes("-h")) { stdout(USAGE); return 0; }
	let target: string | undefined, all = false, json = false, now = false, paused = false, runs = false, host: Host | undefined, slots: number | undefined, confirm: string | undefined;
	const usage = (why: string) => { stderr(`${who}: ${why}\n${USAGE}`); return 2; };
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i] ?? "";
		if (a === "--all" && verb !== "pause" && verb !== "resume") all = true;
		else if (a === "--json") json = true;
		else if (a === "--now" && verb === "stop") now = true;
		else if (a === "--paused" && verb === "start") paused = true;
		else if (a === "--runs" && verb === "start") runs = true;
		else if (a === "--host" && verb === "start") { const v = rest[++i]; if (!validHost(v)) return usage("--host takes tern or headless"); host = v; }
		else if (a === "--slots" && verb === "start") { const v = rest[++i] ?? ""; if (!/^\d+$/.test(v) || +v < 1 || +v > 1000) return usage("--slots takes a whole number from 1 to 1000"); slots = +v; }
		else if (a === "--confirm") { const v = rest[++i]; if (!v) return usage("--confirm takes the previewed ID@REV:BASIS list"); confirm = v; }
		else if (!a.startsWith("-") && target === undefined) target = a;
		else return usage(`unknown option ${JSON.stringify(a)}`);
	}
	if (all && target !== undefined) return usage("a project or --all, not both");
	if (confirm !== undefined && !all) return usage("--confirm goes with --all");
	if (all && slots !== undefined) return usage("--slots saves one project's slots: name the project");
	if (runs && paused) return usage("a Runs-only loop has no scheduling to pause");
	const method = now ? "loops.detach" : METHOD[verb];
	const params = (id: string): Record<string, unknown> => ({ id, ...(host && { host }), ...(runs && { mode: "runs" }), ...(paused && { paused: true }) });
	// What a bulk target is reviewed on, and checked against again before it acts: the action as asked (its method and
	// options), the loop revision, what it reaches and runs with (expectOf, as a view's action binds it: the owner
	// generation; a start's checkout, host, slots and session name; a restart's checkout) and a restart's saved launch.
	// launch: how it would run, shown in the preview (a start's effective host, mode and slots; a restart's saved ones).
	const action: Action = now ? "detach" : verb === "stop" ? "drain" : verb;
	const review = (p: Listed, l: Loop | undefined) => {
		const d = l?.desired ?? null, revision = d?.revision ?? 0;
		const expect = expectOf(p, { desired: d, observed: l?.observed ?? null }, action);
		const launch = verb === "start" ? { host: host ?? p.host ?? "headless", mode: runs ? "runs" : "continuous", slots: p.slots ?? 2, paused }
			: verb === "restart" && d ? { host: d.host, mode: d.mode, slots: p.slots ?? d.slots, paused: d.paused } : null; // a restart relaunches with the saved slots (launchSlots)
		const basis = createHash("sha256").update(JSON.stringify([method, host ?? null, runs, paused, p.id, revision, expect, launch])).digest("hex").slice(0, 16);
		return { id: p.id, name: p.shown, revision, basis, launch, pid: l?.observed.pid ?? null, expect };
	};
	const token = (t: { id: string; revision: number; basis: string }) => `${t.id}@${t.revision}:${t.basis}`;
	try {
		const c = await writer();
		try {
			const { revision: registry, projects, loops } = await lists(c);
			if (!all) {
				const p = await resolveTarget(deps, projects, target);
				const r = await c.call(method, { ...params(p.id), ...(slots !== undefined && { slots, registry }) }) as Result; // the supervisor's own answer
				stdout(json ? JSON.stringify({ project: { id: p.id, name: p.shown }, ...r }) : said(now ? "stop --now" : verb, p, r));
				return 0;
			}
			// --all: what the action applies to now, each reviewed on its own basis (review), checked again before it acts
			const applies = (p: Listed) => {
				const l = loops.get(p.id), wanted = l?.desired?.run === true, alive = l?.observed.alive === true;
				return verb === "start" ? p.status === "ok" && !wanted && !alive : verb === "restart" ? wanted : wanted || alive;
			};
			const what = now ? "stop now" : verb;
			const preview = projects.filter(applies).map((p) => review(p, loops.get(p.id)));
			let set: { id: string; name: string; revision: number; basis: string }[] = preview;
			if (confirm === undefined) {
				if (!preview.length) { stdout(json ? JSON.stringify({ verb: what, targets: [], results: [] }) : `No loops to ${what}.`); return 0; }
				const list = preview.map(token).join(",");
				const again = ["roundhouse", verb, "--all", ...(now ? ["--now"] : []), ...(host ? ["--host", host] : []), ...(paused ? ["--paused"] : []), ...(runs ? ["--runs"] : []), "--confirm", list].join(" ");
				const does = verb === "start" ? "each launched as shown" : verb === "restart" ? "each detached, then launched again as shown, the new loop taking over its sessions"
					: now ? "each exits at once; its running sessions are left for the next loop" : "no new sessions; each exits once its running sessions are finalized";
				const lines = [`${what[0]?.toUpperCase()}${what.slice(1)} ${preview.length} loop${preview.length === 1 ? "" : "s"} (${does}):`,
					...preview.map((t) => `  ${t.name}  ${t.id}  revision ${t.revision}${t.launch ? `  ${onHost(t.launch)}` : t.pid ? `  pid ${t.pid}` : ""}`)];
				const targets = preview.map(({ expect: _, ...t }) => ({ ...t, token: token(t) }));
				const terminal = ask === undefined ? (process.stdin.isTTY && process.stdout.isTTY ? realAsk : null) : ask;
				if (!terminal) {
					stdout(json ? JSON.stringify({ verb: what, targets, applied: false, confirm: again }) : [...lines, `Nothing was done. To act on exactly these, run:\n  ${again}`].join("\n"));
					return 2;
				}
				stdout(lines.join("\n"));
				if (!(await terminal(`${what[0]?.toUpperCase()}${what.slice(1)} these? [y/N] `))) { stdout("Nothing was done."); return 0; }
			} else {
				const parsed = confirm.split(",").map((s) => /^([0-9a-f-]{36})@(\d+):([0-9a-f]{16})$/.exec(s));
				if (parsed.some((m) => !m || !isUuid(m[1]))) return usage("--confirm takes ID@REV:BASIS,… as the preview printed it");
				set = parsed.map((m) => ({ id: m?.[1] ?? "", name: "", revision: Number(m?.[2]), basis: m?.[3] ?? "" }));
			}
			// acted on one at a time, each reviewed again: membership and its basis here, what it reaches and runs with
			// (expect) at the supervisor, in the checkout's queue
			const live = await lists(c);
			const results: { id: string; name: string; outcome: "done" | "skipped" | "refused"; did: string | null; why: string | null }[] = [];
			for (const t of set) {
				const p = live.projects.find((x) => x.id === t.id), name = p?.shown ?? (t.name || short(t.id));
				if (!p) { results.push({ id: t.id, name, outcome: "skipped", did: null, why: "it is no longer a registered project" }); continue; }
				const cur = review(p, live.loops.get(p.id));
				if (cur.revision !== t.revision || cur.basis !== t.basis) {
					results.push({ id: t.id, name, outcome: "skipped", did: null, why: `it changed since the preview (${cur.revision !== t.revision ? `its loop is at revision ${cur.revision}, not ${t.revision}` : `its loop's owner, checkout or launch settings, or the ${what} and its options asked, differ`}); nothing was done to it` });
					continue;
				}
				try {
					const r = await c.call(method, { ...params(t.id), revision: t.revision, expect: cur.expect }) as Result;
					results.push({ id: t.id, name, outcome: "done", did: r.did, why: null });
				} catch (e) {
					if (!(e instanceof DaemonError)) throw e;
					results.push({ id: t.id, name, outcome: e.kind === "stale" ? "skipped" : "refused", did: null, why: e.kind === "stale" ? `it changed since the preview (${e.message})` : `${e.message}${e.next ? `. ${e.next}` : ""}` });
				}
			}
			stdout(json ? JSON.stringify({ verb: what, targets: set.map((t) => ({ id: t.id, name: t.name, revision: t.revision, basis: t.basis, token: token(t) })), results }) : results.map((r) => `${r.name} (${short(r.id)}): ${r.outcome === "done" ? r.did : `${r.outcome}: ${r.why}`}`).join("\n"));
			return results.every((r) => r.outcome === "done") ? 0 : 1;
		} finally { c.close(); }
	} catch (e) { return fail(e); }

	// run: start the cwd's loop, then follow it until it ends
	async function follow(a: LoopArgs): Promise<number> {
		let c = await writer();
		let id: string;
		try {
			const { revision: registry, projects } = await lists(c);
			const p = await resolveTarget(deps, projects, undefined);
			id = p.id;
			const m = models(a);
			const r = await c.call("loops.start", { id, ...(a.hostGiven && { host: a.host }), ...(a.slotsGiven && { slots: a.slots, registry }), ...(a.runs && { mode: "runs" }), ...(a.paused && { paused: true }), ...(m && { models: m }) }) as Result;
			stdout(`${said("start", p, r)} Following it: Ctrl-C stops it (it drains; a second Ctrl-C stops it now, leaving its sessions for the next loop); closing the terminal leaves it running.`);
		} catch (e) { c.close(); throw e; }
		const asked: Sig[] = [];
		let interrupts = 0;
		const off = onSignal((sig) => { asked.push(sig); });
		try {
			let last = "", down = false;
			for (;;) {
				for (let sig = asked.shift(); sig; sig = asked.shift()) {
					if (sig === "SIGHUP") { stdout("The terminal closed: the daemon keeps the loop running (roundhouse stop stops it)."); return 129; }
					const detach = sig === "SIGINT" && ++interrupts > 1;
					try {
						await c.call(detach ? "loops.detach" : "loops.drain", { id });
						stdout(detach ? "Stopping the loop now: its running sessions are left for the next loop." : "Draining the loop: no new sessions; it exits once the running ones are finalized (Ctrl-C again stops it now).");
					} catch (e) { if (!(e instanceof DaemonError)) throw e; stderr(`roundhouse run: couldn't ${detach ? "stop" : "drain"} the loop: ${e.message}${e.next ? `. ${e.next}` : ""}`); }
				}
				let l: Loop | undefined;
				try {
					if (down) { c = await writer(); down = false; }
					l = (await lists(c)).loops.get(id);
				} catch (e) {
					if (!(e instanceof DaemonError)) throw e;
					if (!down) stderr(`roundhouse run: lost the daemon (${e.message}); the loop isn't stopped by this. Reconnecting.`);
					c.close();
					down = true;
				}
				if (l) {
					const o = l.observed, d = l.desired;
					const now = `${o.act ?? "waiting"}${o.pid ? ` (pid ${o.pid})` : ""}${o.error ? `: ${o.error}` : ""}`;
					if (now !== last) { stdout(`loop: ${now}`); last = now; }
					if (d && !d.run && !o.alive && d.launch === null && o.child === null && o.act !== "starting" && o.act !== "draining") {
						if (d.stop === "failed") { stderr(`roundhouse run: the loop failed${d.error ? `: ${d.error}` : ""}`); return 1; }
						stdout("The loop has exited.");
						return 0;
					}
				}
				await sleep(1000);
			}
		} finally { off(); c.close(); }
	}
}

// `projects set --slots` on a running loop: the count it runs from now on, as `roundhouse --slots N` asks it (its slots
// file, src/loop/loop.ts). Returns the loop's pid, or null when none runs (the next launch takes the saved count).
export function applySlots(id: string, slots: number, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, alive: (pid: unknown) => boolean = pidAlive): number | null {
	const st = join(projectsDir(env, platform), id), owner = lockOwner(join(st, "loop.lock"));
	if (!ownerAlive(owner, alive) || owner?.run == null || typeof owner.pid !== "number") return null;
	atomicWrite(join(st, "slots"), JSON.stringify({ run: owner.run, slots }));
	return owner.pid;
}

if (import.meta.main) process.exit(await main({ argv: process.argv.slice(2) }));
