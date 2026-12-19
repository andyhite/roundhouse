// loops.json, the daemon's desired loops (docs/files.md#the-project-registry), read and validated in one place: the
// supervisor (./supervisor.ts) acts on it and project removal (src/projects/registry.ts) reads it, so both accept and
// refuse exactly the same files. A leaf module: it imports neither of them.
// No file is an empty store; anything else that isn't a valid version 1 store throws Unreadable, never guessed at.
import { isRecord, readJson } from "../runtime/files.ts";
import { isUuid } from "../runtime/project-state.ts";

export const LOOPS_FILE = "loops.json";
export const HOSTS = ["tern", "headless"] as const;
export type Host = (typeof HOSTS)[number];
export const validHost = (v: unknown): v is Host => typeof v === "string" && (HOSTS as readonly string[]).includes(v);

export type Mode = "continuous" | "runs";
export type OpKind = "start" | "pause" | "resume" | "drain" | "detach" | "restart";
export type Signal = "SIGTERM" | "SIGUSR1";
export type EffectKind = Exclude<OpKind, "start">;
// A start's model overrides, each passed to the loop as its run flag (src/cli/args.ts).
export const MODEL_FLAGS = { model: "--model", generatorModel: "--generator-model", evaluatorModel: "--evaluator-model", judgeModel: "--judge-model" } as const;
export type Models = Partial<Record<keyof typeof MODEL_FLAGS, string>>;
const SELECTOR = /^[^\s-][^\s]{0,199}$/;
export const validModels = (v: unknown): v is Models => isRecord(v) && Object.entries(v).every(([k, s]) => k in MODEL_FLAGS && typeof s === "string" && SELECTOR.test(s));
// A launch: when, its wrapper's pid once spawned, and the id its loop names in its lock (none: an older daemon's record).
export interface Launch { at: number; pid: number | null; id?: string }
// token: the lock owner's it is for; null: the owner launch brings up.
export interface Effect { kind: EffectKind; token: string | null; launch: Launch | null }

export interface Desired {
	revision: number; // one on with every accepted action and every change of run
	run: boolean; // the daemon keeps this checkout's loop running
	mode: Mode;
	paused: boolean;
	host: Host;
	slots: number;
	session: string;
	models?: Models; // absent: none (an entry from before models)
	since: number | null; // supervision's since: when its loop was last launched or first adopted
	launch: Launch | null; // a launch published before its spawn, until its loop holds the lock or it ends
	restart: number | null; // the pid of the loop a restart detached, until it's gone
	effects: Effect[]; // what actions owe a loop and haven't delivered yet, oldest first
	stop: "drain" | "detach" | "stopped" | "failed" | null; // why run is false
	error: string | null; // a failed start's
	at: number;
}
// The slots a launch of d runs with: the member's saved count (projects set --slots) at that launch, else the one d
// was started with; a Runs-only loop has none. A restart is reviewed on it (views' expectOf, the CLI's --all).
export const launchSlots = (saved: number | null | undefined, d: Pick<Desired, "mode" | "slots">): number | null => d.mode === "runs" ? null : saved ?? d.slots;
export interface Receipt { op: string; key: string; result: unknown; at: number }
export interface Store { version: 1; loops: Record<string, Desired>; ops: Receipt[] }

export class Unreadable extends Error {}

const MODES: readonly string[] = ["continuous", "runs"];
const KINDS: readonly string[] = ["start", "pause", "resume", "drain", "detach", "restart"];
const STOPS: readonly unknown[] = ["drain", "detach", "stopped", "failed", null];
const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const intOrNull = (v: unknown) => v === null || int(v);
const strOrNull = (v: unknown) => v === null || typeof v === "string";
const launchOk = (v: unknown) => v === null || (isRecord(v) && int(v.at) && intOrNull(v.pid) && (v.id === undefined || typeof v.id === "string"));

function parseDesired(v: unknown): Desired {
	// loops.json from before effects: a drain or detach that was waiting on its launch
	if (isRecord(v) && !("effects" in v) && "pending" in v) {
		const { pending, ...rest } = v;
		v = { ...rest, effects: pending === "SIGTERM" || pending === "SIGUSR1" ? [{ kind: pending === "SIGTERM" ? "drain" : "detach", token: null, launch: v.launch ?? null }] : [] };
	}
	// an earlier release's single receipt, bound to its verb alone: dropped (its retry meets its revision check)
	if (isRecord(v)) delete v.op;
	const ok = isRecord(v) && int(v.revision) && typeof v.run === "boolean" && MODES.includes(String(v.mode)) && typeof v.paused === "boolean" && validHost(v.host)
		&& int(v.slots) && typeof v.session === "string" && intOrNull(v.since) && intOrNull(v.restart) && STOPS.includes(v.stop) && strOrNull(v.error) && int(v.at) && launchOk(v.launch)
		&& (v.models === undefined || validModels(v.models))
		&& Array.isArray(v.effects) && v.effects.every((e) => isRecord(e) && KINDS.includes(String(e.kind)) && e.kind !== "start" && strOrNull(e.token) && launchOk(e.launch));
	if (!ok || !isRecord(v)) throw new Unreadable("a loop entry is malformed");
	return v as unknown as Desired; // every field checked above
}
const parseReceipt = (v: unknown): Receipt => {
	if (!isRecord(v) || typeof v.op !== "string" || typeof v.key !== "string" || !int(v.at) || !("result" in v)) throw new Unreadable("an op receipt is malformed");
	return { op: v.op, key: v.key, result: v.result, at: v.at };
};

// The store at file: empty when there is none; Unreadable when it can't be read or isn't a valid version 1 store.
export function readLoops(file: string): Store {
	let v: unknown;
	try { v = readJson(file, { version: 1, loops: {} }); } catch (e) { throw new Unreadable(`can't read ${file}: ${e instanceof Error ? e.message : String(e)}`); }
	const ops: unknown = isRecord(v) ? v.ops ?? [] : null;
	if (!isRecord(v) || v.version !== 1 || !isRecord(v.loops) || !Array.isArray(ops)) throw new Unreadable(`${file} isn't a version 1 loops file`);
	const loops: Record<string, Desired> = {};
	for (const [id, d] of Object.entries(v.loops)) { if (!isUuid(id)) throw new Unreadable("a loop entry isn't a checkout's uuid"); loops[id] = parseDesired(d); }
	return { version: 1, loops, ops: ops.map(parseReceipt) };
}

// Why a checkout's entry still holds its loop (wanted, or a launch or an effect not yet resolved), or null: no entry,
// or a stopped one with nothing outstanding.
export function loopHeld(d: Desired | undefined): string | null {
	if (!d) return null;
	if (d.run) return "has a loop the daemon keeps running";
	if (d.launch !== null) return "has a loop launch the daemon hasn't resolved yet";
	return d.effects.length > 0 ? "has a loop action the daemon hasn't delivered yet" : null;
}
