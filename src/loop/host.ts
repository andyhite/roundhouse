// The contracts between the loop's sessions and what runs them (docs/standalone/README.md#execution-and-interaction). An
// execution host owns a session's process: launching it, observing it, its exit, its label and closing it. A harness
// prepares the agent the process runs: its model, its invocation and what it spent. The runs (src/loop/runs.ts) and
// finalize (src/loop/finalize.ts) decide through these alone; the loop (src/loop/loop.ts) composes today's adapters,
// src/integrations/tern-host.ts and src/integrations/omp-harness.ts. Nothing here or in those two deciders imports a
// concrete host or harness (test/support/workspaces.js's coreImports holds them to it).
//
// A run record (src/loop/records.ts) is one attempt: its runId, the claim's work.run token, is the attempt's id, distinct from
// a manual Run (its scope), from the host's handle (tab) and from the harness's session (ompSession). Before anything is
// spawned the record saves its attempt: the host and the instance it launches in, the harness, a fresh launch token and
// the release the loop runs (attemptOf). The token travels in the session's environment (LAUNCH_VAR), so a host that can
// read a process's command back finds the launch by it after a launch it lost track of.
import type { OmpUsage, RunRecord } from "./records.ts";

// The variable a launch's token travels in.
export const LAUNCH_VAR = "ROUNDHOUSE_LAUNCH";

// What a harness prepared for one launch: the program, the variables it runs with, and the file holding them too (a
// host that can't set variables on a command line, as on Windows, has the program read them there). On an rpc-ui host
// (ExecutionHost.transport) the program takes no prompt and no session argument: rpc carries the launch prompt the
// host's owner sends once, and the arguments naming the session for a first launch (start) and for reopening it
// (resume), which the owner appends.
export interface Invocation { argv: string[]; vars: Record<string, string>; envFile: string; rpc?: { prompt: string; start: string[]; resume: string[] } }
// How a host runs the program: as a terminal's program (the prompt an argument), or headless over rpc-ui (Invocation.rpc).
export type Transport = "terminal" | "rpc-ui";
// An exit the host can't vouch for: what its process left can't be proven gone, so the run is blocked for a person
// (its claim, worktree and handle kept), never finalized or replaced.
export interface BlockedExit { blocked: string }

// What a host knows of a handle now: there (running, or exited with its status still to be had, and shown to be the
// attempt's), gone (closed, no status), other (the handle runs something else: another launch, or nothing that shows the
// attempt's identity, as a shell reusing the handle) or unknown (the host can't be asked).
export type Presence = "there" | "gone" | "other" | "unknown";
// What names an attempt in its handle's command: its launch token (null: a record from before attempts, whose handle
// alone is all there is), and marks, words only this attempt's invocation carries (Harness.marks), which identify it
// when the token doesn't show (a host that restored it without its env, or one whose commands never show it).
export interface Identity { token: string | null; marks: string[] }

export interface ExecutionHost {
	kind: string;
	// Where this loop's sessions run, as messages name it (Tern: the session named by --session); a label, which may change.
	instance: string;
	// What tells where this host launches apart from where another does, recorded with each attempt (Attempt.target) and
	// compared by reaches, never by instance.
	target: Target;
	// How it runs a harness's program (Invocation).
	transport: Transport;
	// How messages name a handle and where it runs ("tab", "session pane").
	noun: string; place: string;
	// Whether records saved before attempts were (every one a Tern tab running omp) are this host's to adopt.
	adoptsLegacy: boolean;
	// Starts invocation in cwd for issue id (its vars carry the launch token: LAUNCH_VAR). Throws on failure, having closed
	// what it made (proven by the token: a handle without it is never the launch's); a thrown timedOut (a deadline) or
	// unknown (the host can't tell whether it made one) means the process may exist after all (carrying finds it), a
	// thrown notReady that the host can't launch until ready() says so.
	launch(o: { cwd: string; invocation: Invocation; id: string }): Promise<string>;
	// The handles of the launch tagged token, now followed like a launched one. Throws when the host can't be asked.
	carrying(token: string): Promise<string[]>;
	// The handles running in one of these folders. Throws when the host can't be asked.
	at(dirs: string[]): Promise<string[]>;
	// Whether handle is still the attempt's. A token-bearing attempt is there only on positive evidence: the handle's
	// command shows its token, or every mark; the host asks afresh when what it holds can't show the command.
	presence(handle: string, identity: Identity): Promise<Presence>;
	// The status the session's process exited with, -1 once its handle is gone with none, or a BlockedExit when the host
	// can't prove what the session left. Waits while the host can't be asked: an exit is only ever evidence.
	exit(rec: Pick<RunRecord, "tab" | "statusFile">): Promise<number | BlockedExit>;
	// Names the handle; null, or why it couldn't (the session runs on unnamed).
	label(handle: string, name: string): Promise<string | null>;
	// Closes the handle; throws when the host refused.
	close(handle: string): Promise<void>;
	// Closes a handle a launch abandons: a refusal is alerted with its id, never dropped.
	abandon(handle: string, id: string): Promise<void>;
	// Whether a launch (its Attempt) is one this host observes: false refuses its record, as another host's is, since its
	// handle could read as gone here while its process runs on; null when it can't tell (a target recorded without what
	// tells it apart), so its record is adopted only on positive evidence that its process is here.
	reaches(attempt: Pick<Attempt, "instance" | "target">): boolean | null;
	// Whether the host can launch now (null: nothing known), and how the feed names what it waits for.
	ready(): boolean | null;
	waiting: { what: string; why: string; back: string };
}

export interface Harness {
	kind: string;
	adoptsLegacy: boolean;
	// Installs what sessions start with for the checkout at root (omp: the user-level prompts); the lines worth saying.
	// Throws why it couldn't.
	install(root: string): string[];
	// Tries a model selector a session would run on; throws why it didn't answer.
	probe(selector: string): Promise<void>;
	// Fixes the model the session runs (rec.model, rec.preset, rec.modelRole, rec.resolved) as it is now, in the worktree.
	resolve(rec: RunRecord): Promise<void>;
	// Writes the session's files and returns what to launch for a host of this transport. project: the kata project;
	// sentBack: a generator the evaluator sent back.
	invocation(rec: RunRecord, o: { project: string | null; sentBack: boolean; transport: Transport }): Invocation;
	// What the session spent, once it ended.
	usage(rec: RunRecord): OmpUsage | null;
	// The words only this attempt's invocation carries besides its launch token (Identity.marks); [] when none can tell.
	marks(rec: RunRecord): string[];
	// What the session has spent so far while it runs (cheap enough to poll).
	spent(rec: RunRecord): OmpUsage | null;
}

// The release a loop runs: its version and the digest of its files (src/runtime/tool-root.ts).
export interface Release { version: string | null; hash: string }
// A host's target: named fields (a null one: not known). Absent on a record from before targets were recorded.
export type Target = Record<string, string | null>;
export interface Attempt { host: string; instance: string; target?: Target; harness: string; launchToken: string; release: Release }

export const attemptOf = (host: ExecutionHost, harness: Harness, launchToken: string, release: Release): Attempt =>
	({ host: host.kind, instance: host.instance, target: host.target, harness: harness.kind, launchToken, release });

// Whether this loop may adopt a saved record that launched (null), why not (refused), or why only on positive evidence
// that its process is here (unproven: the host can't tell whether it reaches the launch's target, so a handle that reads
// gone isn't proof the process exited). A record from before attempts is adopted only by a host and harness that ran
// every one of them; one launched on another host or by another harness is refused: its process isn't one this loop can
// observe, and nothing of it is released or cleaned up for that.
export type Adoption = { refused: string } | { unproven: string } | null;
export function adoption(rec: Pick<RunRecord, "attempt">, host: ExecutionHost, harness: Harness): Adoption {
	const a = rec.attempt;
	if (a === undefined) return host.adoptsLegacy && harness.adoptsLegacy ? null : { refused: `it was saved before runs recorded their host, and only a Tern loop running omp can adopt it, not this ${host.kind} loop running ${harness.kind}` };
	if (a.host !== host.kind) return { refused: `it was launched on ${a.host} (${a.instance}), and this loop runs ${host.kind}` };
	const reach = host.reaches(a);
	if (reach === false) return { refused: `it was launched on ${a.host} ${a.instance}, which this loop's ${host.kind} (${host.instance}) doesn't reach` };
	if (a.harness !== harness.kind) return { refused: `it was launched with ${a.harness}, and this loop runs ${harness.kind}` };
	return reach === null ? { unproven: `this loop's ${host.kind} (${host.instance}) can't tell whether it reaches ${a.instance}, where it was launched` } : null;
}
