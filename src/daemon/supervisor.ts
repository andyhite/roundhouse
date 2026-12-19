// The daemon's loop supervisor (docs/standalone/README.md#state-and-supervision): which registered checkouts' loops the
// daemon keeps running, and how. Desired state is persisted per checkout UUID in <state home>/loops.json (read and
// validated by ./loops-store.ts, which project removal reads too), apart from
// what is observed (liveness, a child's exit, backoff), which lives in memory and is reported beside it. The rules of
// exit classification and backoff are supervise's (supervision() and bookkeeping() in src/projects/supervise.ts), unchanged.
// - Every action on a checkout runs in its own queue: one at a time per checkout, never waiting on another checkout's
//   (a hung git or a broken record stalls only its own). Nothing in a queue waits on a loop or worker: a signal is sent
//   and the queue moves on; a loop's exit, a timer or the backstop round only queue the next reconcile.
// - Reconcile, before any action on a checkout and for each one at startup: a loop holding loop.lock is adopted, never
//   started twice; a launch recorded before a crash whose process may still be coming up (its recorded pid lives, or no
//   pid was recorded and it is younger than LAUNCH_GRACE) is waited on; only confirmed absence with run intent starts one.
// - A launch publishes its intent (launch.at, its id, since) before the spawn and its pid after; the loop runs detached,
//   its stderr in the state dir's loop.stderr, so it outlives this daemon and the next one adopts it. The pid is
//   bin/roundhouse's, a wrapper whose child is the loop that takes the lock: it says only whether the launch lives.
//   The launch's id (run --launch, written into the lock it takes) is what says a lock owner is that launch's loop.
// - The host is chosen at start (explicit, else the member's preference, else the client's interface: tern for the
//   Tern plugin, headless otherwise) and never changes while the loop is wanted or runs: another host is refused. A
//   start whose chosen host can't run here (no tern, or one older than MIN_TERN, on the daemon's PATH; headless off macOS) is refused, never moved
//   to the other host. A headless loop is launched as `run --host headless` (no Tern session); a running loop's host
//   is the one its lock records (info.host; absent: an older loop, Tern). Each launch takes the member's saved slots
//   (the registry's, as `projects set --slots` saves them) and the model overrides the start asked for. A start's slots
//   are saved to the registry (at the registry revision the client saw) only once the start is accepted and launches:
//   a refused start saves nothing, and one that would launch nothing (wanted already, or adopting a running loop)
//   refuses slots other than its saved count, since `projects set --slots` is what changes a running loop's.
// - pause/resume act on the loop's admission (its paused file, as roundhouse --pause writes it) and persist, so a
//   relaunch or restart starts paused (run --pause). drain and detach persist stopped intent; restart detaches and starts
//   again at once, keeping host, mode and pause. A Runs-only loop (mode runs: run --runs) has no scheduling to pause; its
//   Runs keep their own controls.
// - What an action does to a loop (a signal: SIGTERM drains, SIGUSR1 detaches or restarts; a paused file written or
//   removed) is an effect, saved in the same write as the intent and removed only once delivered. Each names the owner
//   generation it is for: the live owner's lock token, or, asked while a launch hadn't taken the lock, that launch: the
//   owner whose lock names its launch id, then bound to that owner's token. Reconcile delivers what is owed to that
//   owner, keeps what didn't take (a signal answered false or a throw) for the next round, and drops one whose owner is
//   gone or was replaced: a replacement, or another loop holding the lock (one started by hand), is never signalled. One
//   for a launch recorded with no id (an older daemon's) can't be matched: it is never sent, kept while a loop may be
//   its owner and reported, then dropped. Delivering twice is safe (a second drain or detach, the same paused file).
// An action may carry an op id, with the revision it was decided on. Its receipt binds the id to the whole action (verb,
// checkout, client and every input): the same action again returns its first result, after any later action and across
// a daemon restart; the id on any other action is refused. Receipts are kept in loops.json, the newest OPS_KEEP; a retry
// whose receipt has gone meets its revision check (stale) instead of running again, which is why an op needs a revision.
// That holds for a no-op drain or detach too: with an op it moves the revision on itself, since a loop started by hand
// later moves none. Its result is the state after delivery: desired.effects lists any effect still owed.
// An action taken from a view (views.act) also carries what the view showed (expect): the owner generation (a hash of
// the live owner's lock token, else of the pending launch's id: observed.owner, never the token) and, for a start, the
// checkout and launch settings it would run with; for a restart, the checkout and the slots it relaunches with
// (launchSlots). They are checked in the checkout's queue against the live owner, the state record and the registry,
// at the action: a difference is stale, and nothing is saved or sent.
import { createHash, randomUUID } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, chmodSync } from "node:fs";
import { basename, join } from "node:path";
import { atomicWrite, isRecord, readJsonSafe } from "../runtime/files.ts";
import { fileLock } from "../runtime/file-lock.ts";
import { lockOwner, ownerAlive, type LockOwner } from "../runtime/owner-lock.ts";
import { pidAlive } from "../runtime/process.ts";
import { MIN_TERN, stateDir, ternReady } from "../runtime/platform.ts";
import { isUuid, launchCheckout, projectsDir, recordAt, type Flock } from "../runtime/project-state.ts";
import { runCommand, type RunCommand } from "../runtime/command.ts";
import { TOOL } from "../runtime/tool-root.ts";
import { loopRunning, signalLoop } from "../loop/signals.ts";
import { bookkeeping, supervision, type PluginProject } from "../projects/supervise.ts";
import { RegistryError, readRegistry, setProject, unresolvedWork, validSlots } from "../projects/registry.ts";
import { LOOPS_FILE, MODEL_FLAGS, launchSlots, readLoops, validHost, validModels, type Desired, type Effect, type EffectKind, type Host, type Launch, type Mode, type Models, type OpKind, type Receipt, type Signal, type Store } from "./loops-store.ts";
import { MethodError, rpcError, type Hello, type RpcError } from "./protocol.ts";
import type { Method } from "./server.ts";

export const LOOPS_LOCK = "loops.lock";
export const LAUNCH_GRACE = 30_000; // a loop takes its lock in its first seconds; one launched longer ago without a pid is gone
export const OPS_KEEP = 256; // op receipts kept, oldest dropped first
const BACKSTOP = 10_000; // a round for every wanted loop, as the Tern plugin's: catches a loop this daemon didn't start ending
const STDERR_KEEP = 4000;

export interface Exit { status: number | null; ms: number; stderr: string; timedOut: boolean }
export interface Observed { reconciled: boolean; alive: boolean; pid: number | null; owner: string | null; act: string | null; error: string | null; at: number | null; child: number | null; exit: Exit | null; keep: Record<string, number> }

// A launched loop: its pid, and its exit status once it ends (null: unknown).
export interface Launched { pid: number; exited: Promise<number | null> }
export type Spawn = (argv: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; stderr: string }) => Launched;
// An action as a client asked it (validated); client: the hello's, whose interface picks a start's default host.
export interface Ask { id: string; op?: string; revision?: number; mode?: Mode; host?: Host; paused?: boolean; models?: Models; slots?: number; registry?: number; client: string; expect?: Expect }
// What a view's action was decided on (see the header); a field left out isn't checked.
export interface Expect { owner: string | null; checkout?: string | null; launch?: { host: Host | null; slots: number | null; name: string | null }; slots?: number | null }
// Which loop an action reaches: the live owner, else the launch that may yet take the lock. A hash: the token is the lock's.
export const generation = (owner: LockOwner | null, launch: Launch | null) =>
	owner ? `o:${createHash("sha256").update(String(owner.token)).digest("hex").slice(0, 16)}` : launch?.id ? `l:${createHash("sha256").update(launch.id).digest("hex").slice(0, 16)}` : null;

export interface SupervisorDeps {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	run?: RunCommand;
	now?: () => number;
	timer?: (ms: number, fn: () => void) => () => void; // returns its cancel
	spawn?: Spawn;
	alive?: (pid: unknown) => boolean;
	signal?: (state: string, owner: LockOwner, name: Signal) => Promise<boolean>; // false: no loop of ours to signal
	flock?: Flock;
	roundhouse?: string[]; // the argv that runs bin/roundhouse
	log?: (line: string) => void;
	hostReady?: (host: Host) => string | null | Promise<string | null>; // why host can't run a loop here; null: it can
}

const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

// The supervisor: start() reconciles every checkout in loops.json and keeps the backstop round; methods are loops.*;
// refuseStop is the daemon's daemon.stop guard; close() stops its timers and leaves every loop running.
export function makeSupervisor(deps: SupervisorDeps = {}) {
	const { env = process.env, platform = process.platform, run = runCommand, now = Date.now, alive = pidAlive, log = () => {} } = deps;
	const hostReady = deps.hostReady ?? ((host: Host) => host === "headless"
		? platform === "darwin" ? null : "the headless host needs macOS process attribution"
		: ternReady(run, (n) => Bun.which(n, { PATH: env.PATH ?? "" }), env));
	const timer = deps.timer ?? ((ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
	const spawn = deps.spawn ?? realSpawn;
	const flock = deps.flock ?? ((f: string) => fileLock(f, Bun.which, platform));
	const roundhouse = deps.roundhouse ?? [process.execPath, join(TOOL, "bin/roundhouse")];
	const signal = deps.signal ?? (async (state, owner, name) => {
		if (typeof owner.pid !== "number" || !(await loopRunning({ ...owner, pid: owner.pid, protocol: typeof owner.protocol === "number" ? owner.protocol : undefined }, run, { platform, alive }))) return false;
		signalLoop(state, { pid: owner.pid, run: owner.run }, name, { platform });
		return true;
	});
	const home = stateDir(env, platform), file = join(home, LOOPS_FILE), lockFile = join(home, LOOPS_LOCK);
	const stateOf = (id: string) => join(projectsDir(env, platform), id);

	const read = (): Store => readLoops(file);
	// Changes the store under loops.lock (the file reread under it, replaced whole).
	const update = async <T>(fn: (s: Store) => T): Promise<T> => {
		mkdirSync(home, { recursive: true, mode: 0o700 });
		let held = await flock(lockFile);
		for (let i = 0; held.code === 75 && i < 400; i++) { await Bun.sleep(25); held = await flock(lockFile); }
		if (held.code !== 0 && held.code !== 127) throw new Error(`can't take ${lockFile}: ${"error" in held ? held.error : `exit ${held.code}`}`);
		try {
			const s = read(), r = fn(s);
			atomicWrite(file, `${JSON.stringify(s, null, "\t")}\n`);
			if (platform !== "win32") chmodSync(file, 0o600);
			return r;
		} finally { if ("release" in held) held.release(); }
	};
	// Records an op's receipt; checked again under the lock, so two checkouts' queues can't both take one id.
	const receipt = (s: Store, r: Omit<Receipt, "at">) => {
		const had = s.ops.find((x) => x.op === r.op);
		if (had && had.key !== r.key) throw reused(r.op);
		s.ops = [...s.ops.filter((x) => x !== had), { ...r, at: now() }].slice(-OPS_KEEP);
	};
	// Changes id's entry (and records op's receipt in the same write); bump: a new revision.
	const save = (id: string, patch: Partial<Desired> | ((d: Desired | undefined) => Desired), bump = false, op?: Omit<Receipt, "at">): Promise<Desired> => update((s) => {
		if (op) receipt(s, op);
		const was = s.loops[id];
		const next = typeof patch === "function" ? patch(was) : { ...(was as Desired), ...patch };
		return s.loops[id] = { ...next, revision: (was?.revision ?? 0) + (bump ? 1 : 0), at: now() };
	});

	const observed = new Map<string, Observed>();
	const obs = (id: string): Observed => {
		let o = observed.get(id);
		if (!o) observed.set(id, o = { reconciled: false, alive: false, pid: null, owner: null, act: null, error: null, at: null, child: null, exit: null, keep: {} });
		return o;
	};
	const chains = new Map<string, Promise<unknown>>();
	const serial = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
		const next = (chains.get(id) ?? Promise.resolve()).then(fn);
		chains.set(id, next.catch(() => {}));
		return next;
	};
	const timers = new Map<string, () => void>();
	let closed = false;
	// a closed supervisor (its daemon stopping) acts no more: the next daemon reconciles what it left
	const kick = (id: string) => (closed ? Promise.resolve() : serial(id, () => reconcile(id)).catch((e) => { obs(id).error = message(e); log(`${id}: reconcile failed: ${message(e)}`); }));
	const wake = (id: string, ms: number) => { if (closed) return; timers.get(id)?.(); timers.set(id, timer(ms, () => { timers.delete(id); void kick(id); })); };

	const ownerOf = (id: string) => {
		const owner = lockOwner(join(stateOf(id), "loop.lock"));
		const live = ownerAlive(owner, alive);
		return { owner: live ? owner : null, pid: live && typeof owner?.pid === "number" ? owner.pid : null };
	};
	const pauseFile = (id: string) => join(stateOf(id), "paused"); // the loop's own (src/loop/loop.ts pauseFile)
	const pausedFor = (id: string, loopRun: unknown) => { const p = readJsonSafe(pauseFile(id), null); return isRecord(p) && p.run === loopRun; };
	const setPaused = (id: string, owner: LockOwner, paused: boolean) => {
		if (owner.run == null) return; // a loop that predates --pause: Stop and Start it
		if (paused) atomicWrite(pauseFile(id), JSON.stringify({ run: owner.run }));
		else rmSync(pauseFile(id), { force: true });
	};
	// Is owner the loop launch brought up? Only by the launch id it wrote into its lock: launch.pid is the wrapper's, and
	// a lock taken after the launch may be any loop's (one started by hand).
	const launchOwns = (launch: Launch | null, owner: LockOwner) => typeof launch?.id === "string" && owner.launch === launch.id;
	// One effect to owner; false: it didn't take, try again.
	const deliverOne = async (id: string, owner: LockOwner, kind: EffectKind): Promise<boolean> => {
		try {
			if (kind === "pause" || kind === "resume") { setPaused(id, owner, kind === "pause"); return true; }
			if (await signal(stateOf(id), owner, kind === "drain" ? "SIGTERM" : "SIGUSR1")) return true;
			log(`${id}: loop ${String(owner.pid)} didn't take the ${kind}; it is tried again`);
		} catch (e) { log(`${id}: the ${kind} of loop ${String(owner.pid)} failed: ${message(e)}; it is tried again`); }
		return false;
	};
	// Delivers what effects owe the live owner, in order; returns what is still owed. coming: a launch may yet take the
	// lock. One for a launch that took the lock and didn't take is kept bound to that owner's token.
	const deliver = async (id: string, effects: Effect[], owner: LockOwner | null, coming: boolean): Promise<Effect[]> => {
		const left: Effect[] = [];
		for (const e of effects) {
			const unmatched = e.token === null && typeof e.launch?.id !== "string"; // an older daemon's launch: no owner proves it is its
			const mine = owner !== null && !unmatched && (e.token !== null ? owner.token === e.token : launchOwns(e.launch, owner));
			// not this owner's: kept while its launch may still take the lock (an unmatched one while any loop may be it), else gone or replaced
			if (!mine) { if (e.token === null && (coming || (unmatched && owner !== null))) left.push(e); continue; }
			const bound: Effect = { kind: e.kind, token: String(owner.token), launch: null };
			// an earlier one for this owner still owed holds the later ones back: their order is the client's
			if (left.some((k) => k.token === bound.token) || !(await deliverOne(id, owner, e.kind))) left.push(bound);
		}
		return left;
	};

	// What supervision decides about id now, applied: the one place a loop is launched.
	async function reconcile(id: string): Promise<void> {
		const o = obs(id), d = read().loops[id], st = stateOf(id), t = now();
		const { owner, pid } = ownerOf(id);
		Object.assign(o, { alive: owner !== null, pid, at: t, error: null });
		if (!d) { Object.assign(o, { owner: generation(owner, null), act: owner ? "running" : null, reconciled: true }); return; }
		const patch: Partial<Desired> = {};
		const launch = d.launch;
		const launchLive = launch !== null && (o.child !== null || (launch.pid !== null ? alive(launch.pid) : t - launch.at < LAUNCH_GRACE));
		// a launch from before this daemon whose loop may still be coming up: its owner is uncertain, so wait
		const uncertain = !owner && o.child === null && launchLive;
		// with another loop holding the lock (by its launch id not ours), ours may still take it once that one goes
		const coming = owner ? launchLive && typeof launch?.id === "string" && !launchOwns(launch, owner) : uncertain || o.child !== null;
		if (launch && !coming) patch.launch = null;
		o.owner = generation(owner, coming ? launch : null);
		const owed = d.effects.length ? await deliver(id, d.effects, owner, coming) : d.effects;
		if (d.effects.length) patch.effects = owed;
		const held = owner ? owed.filter((e) => e.token === null && typeof e.launch?.id !== "string").map((e) => e.kind) : [];
		const heldError = held.length ? `the ${held.join(", ")} asked while an older daemon's launch was starting can't be matched to loop ${String(owner?.pid)}, so it wasn't sent: if that loop is this checkout's, send it yourself (roundhouse --stop, --stop --now, --pause or --resume)` : null;
		o.error = heldError;
		if (!d.run) {
			o.act = owner ? (d.stop === "drain" && !owed.some((e) => e.kind === "drain") ? "draining" : "running") : coming ? "starting" : "stopped";
			o.reconciled = true;
			if (Object.keys(patch).length) await save(id, patch);
			return;
		}
		const p: PluginProject = { own: o.child !== null || uncertain, exit: o.exit, since: d.since, restart: d.restart, ...o.keep };
		const json = (f: string) => { const v = readJsonSafe(join(st, f), null); return isRecord(v) ? v : null; };
		const decision = supervision(p, { alive: owner !== null, pid, stopped: json("stopped.json"), startError: json("start-error.json") });
		if (decision.save) atomicWrite(join(st, "start-error.json"), JSON.stringify({ at: t, error: decision.error }));
		const a = bookkeeping(p, decision, t);
		o.keep = Object.fromEntries(Object.entries(a.keep ?? {}).filter((e): e is [string, number] => typeof e[1] === "number"));
		o.act = a.act;
		o.error = a.error ?? heldError;
		let bump = false;
		if (a.set?.run === false) {
			Object.assign(patch, { run: false, stop: a.act === "failed" ? "failed" : "stopped", error: a.act === "failed" ? a.error ?? null : null });
			o.exit = null;
			bump = true;
			if (a.warn) log(`${id}: ${a.warn}`);
		}
		if (a.set?.since !== undefined) patch.since = a.set.since;
		if (a.set?.restart === false) patch.restart = null;
		if (owner && d.paused && !pausedFor(id, owner.run)) setPaused(id, owner, true); // adopted unpaused: keep it paused
		o.reconciled = true;
		const saved = Object.keys(patch).length ? await save(id, patch, bump) : d;
		if (a.wake) wake(id, a.wake);
		if (a.launch) await start(id, saved);
	}

	// Every launch, the first and each retry, checks again that id is still a registered project and that its checkout
	// still holds id's identity (not moved away, replaced by another project or retargeted through a link): else run
	// stops, failed with why and the next step, and nothing is spawned. The loop is spawned in the path checked, with
	// --checkout id, so a checkout replaced between this check and the loop's start is refused by the loop itself.
	// A registry that can't be read throws: the intent stays and the backstop round tries again.
	async function start(id: string, d: Desired): Promise<void> {
		const o = obs(id), st = stateOf(id), at = now(), launchId = randomUUID();
		const member = readRegistry(env, platform).projects.find((m) => m.id === id);
		const where = member ? launchCheckout(id, env, platform) : { why: `${id} isn't a registered project any more`, next: "Add it again (projects.add) and start its loop, or leave it removed." };
		if ("why" in where) {
			const error = `${where.why}: nothing was launched. ${where.next}`;
			await save(id, { run: false, stop: "failed", error }, true);
			Object.assign(o, { act: "failed", error });
			log(`${id}: ${error}`);
			return;
		}
		await save(id, { launch: { at, pid: null, id: launchId }, since: at }); // intent first: a crash from here on is reconciled, not repeated
		o.owner = generation(null, { at, pid: null, id: launchId });
		const slots = launchSlots(member?.slots, d), models = Object.entries(d.models ?? {}).flatMap(([k, v]) => [MODEL_FLAGS[k as keyof Models], v]);
		const argv = [...roundhouse, "run", ...(d.host === "headless" ? ["--host", "headless"] : ["--session", d.session]), "--checkout", id, "--launch", launchId, ...(d.mode === "runs" ? ["--runs"] : ["--slots", String(slots), ...(d.paused ? ["--pause"] : [])]), ...models];
		const stderrFile = join(st, "loop.stderr");
		let child: Launched;
		try { child = spawn(argv, { cwd: where.path, env, stderr: stderrFile }); } catch (e) {
			o.exit = { status: 127, ms: 0, stderr: message(e), timedOut: false };
			await save(id, { launch: null });
			o.owner = null;
			wake(id, 0);
			return;
		}
		o.child = child.pid;
		o.exit = null;
		log(`${id}: launched loop ${child.pid} (${d.mode}${d.paused ? ", paused" : ""}, host ${d.host})`);
		await save(id, { launch: { at, pid: child.pid, id: launchId } });
		void child.exited.then((status) => {
			let said = "";
			try { said = readFileSync(stderrFile, "utf8").slice(-STDERR_KEEP); } catch {}
			o.child = null;
			o.exit = { status, ms: now() - at, stderr: said, timedOut: false };
			log(`${id}: loop ${child.pid} exited ${status}`);
			void kick(id);
		});
	}

	// ── actions ───────────────────────────────────────────────────────────────────────────────
	const refused = (msg: string, next: string | null = null) => new MethodError(rpcError("refused", msg, next));
	const reused = (op: string) => refused(`op ${op} was another action: its verb, project or inputs differ`, "Use a new op id for a new action.");
	// The host probe (Tern's version, up to 10s) runs outside the checkout's queue, and the action is then decided again
	// from the start with its answer: every check (revision, the view's expect, the registry, the owner) is made on the
	// state after the probe, never accepted from before it.
	const act = async (kind: OpKind, ask: Ask): Promise<unknown> => {
		const probed = new Map<Host, string | null>();
		for (;;) {
			const r = await decide(kind, ask, probed);
			if (!("probe" in r)) return r.result;
			probed.set(r.probe, await hostReady(r.probe));
		}
	};
	const decide = (kind: OpKind, ask: Ask, probed: Map<Host, string | null>) => serial(ask.id, async (): Promise<{ probe: Host } | { result: unknown }> => {
		const { id } = ask, o = obs(id);
		if (ask.op !== undefined && ask.revision === undefined) throw new MethodError(rpcError("params", "an op needs the revision it was decided on", "List the loops and send the project's revision with the op."));
		if (!o.reconciled) try { await reconcile(id); } catch (e) { throw new MethodError(rpcError("unavailable", `can't reconcile ${id}'s loop yet: ${message(e)}`, "Try again in a moment; until its loop's owner is known, nothing is changed.")); }
		const store = read(), was = store.loops[id];
		// the action as asked, every input that decides what it does: a receipt answers only this action again
		const key = JSON.stringify([kind, id, ask.client, ask.revision ?? null, ask.mode ?? null, ask.host ?? null, ask.paused ?? null, ...(ask.expect ? [ask.expect] : []), ...(ask.models ? [ask.models] : []), ...(ask.slots !== undefined ? [ask.slots, ask.registry ?? null] : [])]);
		const had = ask.op === undefined ? undefined : store.ops.find((r) => r.op === ask.op);
		if (had) {
			if (had.key === key) return { result: had.result };
			throw reused(had.op);
		}
		if (ask.revision !== undefined && (was?.revision ?? 0) !== ask.revision) throw new MethodError(rpcError("stale", `${id}'s loop is at revision ${was?.revision ?? 0}, not ${ask.revision}`, "List the loops again and retry with the new revision."));
		const { owner, pid } = ownerOf(id);
		const starting = !owner && (o.child !== null || was?.launch != null); // a launch hasn't taken the lock yet
		const x = ask.expect;
		const member = kind === "start" || kind === "restart" || x?.launch || x?.slots !== undefined ? readRegistry(env, platform).projects.find((m) => m.id === id) : undefined;
		if (x) {
			const rec = x.checkout !== undefined ? recordAt(stateOf(id), id) : null;
			const why = x.owner !== generation(owner, was?.launch ?? null) ? "its loop's owner changed"
				: x.checkout !== undefined && (rec && "checkout" in rec ? rec.checkout : null) !== x.checkout ? "its checkout moved"
				: x.launch && member && (member.host !== x.launch.host || member.slots !== x.launch.slots || member.name !== x.launch.name) ? "its host, slots or session name changed"
				: x.slots !== undefined && (was ? launchSlots(member?.slots, was) : null) !== x.slots ? "the slots it would relaunch with changed"
				: null;
			if (why) throw new MethodError(rpcError("stale", `the view this ${kind} of ${id} was decided on isn't current: ${why}`, "Take a fresh view and decide again; nothing was changed."));
		}
		// what this action owes the loop: the live owner, or the pending launch's loop once it has the lock
		const owe = (k: EffectKind): Effect[] => owner ? [{ kind: k, token: String(owner.token), launch: null }] : was?.launch ? [{ kind: k, token: null, launch: was.launch }] : [];
		let next: Desired | null = null, did: string;
		if (kind === "start") {
			if (!member) throw refused(`${id} isn't a registered project`, "Add it with projects.add first.");
			const host = ask.host ?? member.host ?? (ask.client === "tern" ? "tern" : "headless");
			const mode = ask.mode ?? "continuous";
			if (mode === "runs" && ask.paused) throw refused("a Runs-only loop has no scheduling to pause", "Pause a Run with roundhouse --run <run id> --pause.");
			const running = owner ? (owner.host === "headless" ? "headless" : "tern") : null;
			if (was?.run && was.host !== host) throw refused(`${id}'s loop is wanted on host ${was.host}, not ${host}`, `Drain it (loops.drain), then start it on ${host}; a host never changes under a running loop.`);
			if (running && running !== host) throw refused(`loop ${pid} already runs ${id} on host ${running}`, `Drain it (loops.drain), then start it on ${host}.`);
			if (was?.run && was.mode !== mode) throw refused(`${id}'s loop runs ${was.mode === "runs" ? "its saved Runs alone" : "continuously"}`, "Drain it, then start it in the other mode.");
			if (owner && !was?.run && was?.stop === "drain") throw refused(`loop ${pid} of ${id} is draining`, "Start it again once it has exited.");
			const saved = member.slots ?? (was?.run ? was.slots : 2);
			if ((was?.run || owner) && ask.slots !== undefined && ask.slots !== saved) throw refused(`${id}'s loop already runs with ${saved} slot${saved === 1 ? "" : "s"}; a start's slots apply only to a loop it launches`, `Nothing was changed. To change a running loop's slots, run roundhouse projects set ${id} --slots ${ask.slots}.`);
			if (was?.run) did = "already";
			else {
				const where = launchCheckout(id, env, platform);
				if ("why" in where) throw refused(`${id} can't be started: ${where.why}`, where.next);
				if (!owner && !probed.has(host)) return { probe: host };
				const unready = owner ? null : probed.get(host) ?? null;
				if (unready) throw refused(`${id}'s loop can't start on host ${host}: ${unready}`, `Nothing was started and no other host is tried. ${host === "tern" ? `Install Tern ${MIN_TERN} or newer, or put it on the daemon's PATH (roundhouse daemon restart from a shell that has it)` : "Run it on macOS"}, or start it on the other host explicitly (--host ${host === "tern" ? "headless" : "tern"}).`);
				// accepted: the slots it launches with are saved now, unless the registry changed since the client saw it
				if (ask.slots !== undefined && ask.slots !== member.slots) {
					try { await setProject({ env, platform, run }, { id, slots: ask.slots, revision: ask.registry }); } catch (e) {
						if (e instanceof RegistryError) throw new MethodError(rpcError(e.kind === "stale" ? "stale" : "refused", e.message, e.next ? `${e.next} Nothing was started.` : "Nothing was started."));
						throw e;
					}
				}
				did = owner ? "adopted" : "started";
				next = { revision: 0, run: true, mode, paused: ask.paused ?? false, host, slots: ask.slots ?? member.slots ?? 2, session: member.name ?? basename(where.path), ...(ask.models && { models: ask.models }), since: null, launch: was?.launch ?? null, restart: null, effects: [], stop: null, error: null, at: 0 };
				o.exit = null;
				o.keep = {};
			}
		} else {
			if (!was?.run && !(kind === "drain" || kind === "detach")) throw refused(`the daemon doesn't keep ${id}'s loop running`, "Start it with loops.start first.");
			if (kind === "pause" || kind === "resume") {
				if (was!.mode === "runs") throw refused("a Runs-only loop has no scheduling to pause", "Pause a Run with roundhouse --run <run id> --pause.");
				const paused = kind === "pause";
				did = was!.paused === paused ? "already" : kind === "pause" ? "paused" : "resumed";
				if (did !== "already") next = { ...was!, paused, effects: [...was!.effects, ...owe(kind)] };
			} else if (kind === "drain" || kind === "detach") {
				if (!was?.run && !owner && !starting) {
					did = "already";
					// an op's no-op moves the revision on (its entry made if none): a retry whose receipt has gone is then
					// stale, never a stop of a loop taken up since (one started by hand names no revision of ours)
					if (ask.op !== undefined) next = was ?? defaults();
				}
				else {
					did = kind === "drain" ? "draining" : "detached";
					next = { ...(was ?? defaults()), run: false, stop: kind, restart: null, effects: [...(was?.effects ?? []), ...owe(kind)], error: null };
				}
			} else { // restart
				did = "restarting";
				next = { ...was!, slots: member?.slots ?? was!.slots, since: null, restart: owner ? pid : null, effects: [...was!.effects, ...(owner ? owe(kind) : [])] }; // slots: what the relaunch takes, as its answer says
				o.exit = null;
				o.keep = {};
			}
		}
		let result: unknown;
		const op = ask.op === undefined ? undefined : { op: ask.op, key, result: null as unknown };
		if (next) {
			const revision = (was?.revision ?? 0) + 1;
			let desired: Desired = { ...next, revision };
			const opOf = (d: Desired) => op && { ...op, result: { id, did, revision, desired: d } };
			await save(id, () => desired, true, opOf(desired));
			// delivered after the intent and its effects are saved: a crash from here on leaves them for the next reconcile
			if (desired.effects.length) {
				desired = { ...desired, effects: await deliver(id, desired.effects, owner, starting) };
				await save(id, { effects: desired.effects }, false, opOf(desired)); // the receipt answers with the state after delivery
			}
			result = { id, did, revision, desired };
		} else {
			// a repeated start reports the slots its loop runs with: the saved count, which `projects set --slots` may have changed
			result = { id, did, revision: was?.revision ?? 0, desired: was && member?.slots != null ? { ...was, slots: member.slots } : was ?? null };
			if (op) await update((s) => receipt(s, { ...op, result })); // a no-op's receipt too, with or without an entry
		}
		void kick(id);
		return { result };
	});
	const defaults = (): Desired => ({ revision: 0, run: false, mode: "continuous", paused: false, host: "tern", slots: 2, session: "", since: null, launch: null, restart: null, effects: [], stop: null, error: null, at: 0 });

	const list = async () => {
		let s: Store;
		try { s = read(); } catch (e) { throw refused(message(e), "Restore it from a backup or move it aside; the daemon never writes over a loops file it can't read."); }
		return { loops: Object.entries(s.loops).map(([id, d]) => {
			const o = obs(id);
			return { id, desired: d, observed: { stale: !o.reconciled, act: o.act, alive: o.alive, pid: o.pid, owner: o.owner, error: o.error, at: o.at, child: o.child } };
		}) };
	};

	// What the daemon is still responsible for, which a plain daemon.stop refuses: wanted loops, running ones, launches
	// not yet resolved, and work a detach left running. A restart leaves them to the next daemon, which adopts them.
	const refuseStop = (restart: boolean): RpcError | null => {
		if (restart) return null;
		let loops: Record<string, Desired>;
		try { loops = read().loops; } catch (e) { return rpcError("refused", `the daemon can't tell which loops it is responsible for: ${message(e)}`, "Restore loops.json, or restart the daemon instead."); }
		const busy = Object.entries(loops).flatMap(([id, d]) => {
			const why = d.run ? "its loop is wanted" : d.launch ? "a launch is unresolved" : ownerOf(id).owner ? "its loop is still running" : d.stop === "detach" && unresolvedWork(stateOf(id)) ? "a detached loop left work running" : null;
			return why ? [`${id} (${why})`] : [];
		});
		return busy.length ? rpcError("refused", `the daemon is responsible for ${busy.join(", ")}`, "Drain each loop (loops.drain) and let its work finish, or restart the daemon instead: a restart adopts them.") : null;
	};

	const startAll = async () => {
		let ids: string[] = [];
		try { ids = Object.keys(read().loops); } catch (e) { log(`loops: ${message(e)}`); }
		await Promise.all(ids.map((id) => kick(id)));
		const round = () => {
			if (closed) return;
			backstop = timer(BACKSTOP, () => {
				let wanted: string[] = [];
				try { wanted = Object.entries(read().loops).filter(([, d]) => d.run || d.launch || d.effects.length).map(([id]) => id); } catch {}
				for (const id of wanted) void kick(id);
				round();
			});
		};
		round();
	};
	let backstop: (() => void) | null = null;
	const close = () => { closed = true; backstop?.(); for (const c of timers.values()) c(); timers.clear(); };

	return { start: startAll, close, refuseStop, list, act, observed: obs, reconcile: kick, methods: loopMethods(list, act) };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// The loop as a detached process of its own group with its stderr in a file, so neither this daemon's exit nor a
// closed pipe ends it.
const realSpawn: Spawn = (argv, { cwd, env, stderr }) => {
	const fd = openSync(stderr, "w", 0o600);
	try {
		const child = nodeSpawn(argv[0] ?? "", argv.slice(1), { cwd, env, detached: true, stdio: ["ignore", "ignore", fd], windowsHide: true });
		const { promise: exited, resolve } = Promise.withResolvers<number | null>();
		child.once("exit", (code, sig) => resolve(code ?? (sig ? 128 : null)));
		child.once("error", () => resolve(127)); // before the pid check: a spawn that failed emits it after this returns
		if (child.pid === undefined) throw new Error(`couldn't start ${argv[0]} in ${cwd}`);
		child.unref();
		return { pid: child.pid, exited };
	} finally { closeSync(fd); }
};

// loops.* for the daemon. Every param is validated here (the socket's input is untrusted); actions need a writer.
//   loops.list {}                                                    → { loops: [{ id, desired, observed }] }
//   loops.start { id, mode?, host?, paused?, models?, slots?, registry?, op?, revision?, expect? } → { id, did, revision, desired } (op needs revision)
//     slots: saved as the project's (at registry, the registry revision the client saw) once the start launches
//   loops.pause|resume|drain|detach|restart { id, op?, revision?, expect? }    → the same
// expect: what the action was reviewed on (Expect, see the header), as views.act sends it and the CLI's bulk actions do.
const strOrNull = (v: unknown) => v === null || typeof v === "string";
const validExpect = (v: unknown): v is Expect => isRecord(v) && strOrNull(v.owner) && (v.checkout === undefined || strOrNull(v.checkout))
	&& (v.launch === undefined || (isRecord(v.launch) && (v.launch.host === null || validHost(v.launch.host)) && (v.launch.slots === null || (int(v.launch.slots) && v.launch.slots > 0)) && strOrNull(v.launch.name)))
	&& (v.slots === undefined || v.slots === null || (int(v.slots) && v.slots > 0));
function loopMethods(list: () => Promise<unknown>, act: (kind: OpKind, ask: Ask) => Promise<unknown>): Record<string, Method> {
	const bad = (why: string) => new MethodError(rpcError("params", why));
	const ask = (p: Record<string, unknown>, hello: Hello, start: boolean): Ask => {
		const { id, op, revision, mode, host, paused, models, expect, slots, registry } = p;
		if (!isUuid(id)) throw bad("id must be a project's uuid");
		if (op !== undefined && (typeof op !== "string" || !/^[\x21-\x7e]{1,128}$/.test(op))) throw bad("op must be an id of 1 to 128 printable characters");
		if (revision !== undefined && (!int(revision) || revision < 0)) throw bad("revision must be a whole number");
		if (!start && (mode !== undefined || host !== undefined || paused !== undefined || models !== undefined || slots !== undefined || registry !== undefined)) throw bad("mode, host, paused, models, slots and registry go with loops.start");
		if (slots !== undefined && !validSlots(slots)) throw bad("slots must be a whole number from 1 to 1000");
		if (registry !== undefined && (!int(registry) || registry < 0)) throw bad("registry must be a whole number");
		if (mode !== undefined && mode !== "continuous" && mode !== "runs") throw bad("mode must be continuous or runs");
		if (host !== undefined && !validHost(host)) throw bad("host must be tern or headless");
		if (paused !== undefined && typeof paused !== "boolean") throw bad("paused must be true or false");
		if (models !== undefined && !validModels(models)) throw bad("models must map model, generatorModel, evaluatorModel or judgeModel to a model selector");
		if (expect !== undefined && !validExpect(expect)) throw bad("expect must be { owner, checkout?, launch? } as a loop action was reviewed on");
		return { id, op, revision, mode, host, paused, models, client: hello.client, ...(slots !== undefined && { slots }), ...(registry !== undefined && { registry }), ...(expect !== undefined && { expect }) };
	};
	const action = (kind: OpKind): Method => ({ access: "write", run: (p, s) => act(kind, ask(p, s.hello, kind === "start")) });
	return {
		"loops.list": { access: "read", run: () => list() },
		"loops.start": action("start"), "loops.pause": action("pause"), "loops.resume": action("resume"),
		"loops.drain": action("drain"), "loops.detach": action("detach"), "loops.restart": action("restart"),
	};
}
