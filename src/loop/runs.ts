// The loop's runs (src/loop/loop.ts): claiming an issue for a session, launching it in a tab, finalizing it once it
// ends, and recovering the runs an earlier loop left. makeRuns(deps) is called once by the loop, which passes the state
// and effects they use: config, env, platform, tool, root, statusDir and wtDir; ternSession and view() (the loop's makeTernView) and
// the tabs (makeTabs: openTab, sessionBlocks, closeTab, exitCode); records, counters, landings, logFile and runStart;
// running, pending and finished (the loop's maps of the records holding a slot or held for you, and the finished runs);
// subagentTier; time, ms and after; the commands (run, must, kataDo, as, escalate, showIssue, next) and the parts it
// calls (worktree, keepEvidence, submittedHead, checkMain, checkLandings, followPulls, admit, finishIfDone, tick);
// the feed (say, alert, clock, roleTag and the colours); draining(), checkPause() and drain(why); onReserve() (a claim
// is being made: the loop is no longer idle) and launched(id) (a session started on id: it waits on no clash).
// Finalizations in flight and their pending retries are its own. It returns reserve, unreserve, launch, block,
// finalizeRun, recover(saved), finalizing() (how many are in flight), windowWait() (whether launches wait for a Tern
// window) and checkWindow (ticks once one is open).
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { presetRoles, readOmpModels, resolveModel, selectorRole } from "../config/models.ts";
import { ompSessionsDir } from "../integrations/omp.ts";
import { snapshot } from "../issues/handoff.ts";
import { causeOf, issueStatus, moveStatus, releasedStatus } from "../issues/status.ts";
import { kataProject } from "../projects/setup.ts";
import { freezePlan } from "../publish/plan.ts";
import { atomicWrite } from "../runtime/files.ts";
import { scopeOf, takeScope } from "./scopes.ts";
import { retry } from "../runtime/retry.ts";
import { mins } from "../runtime/time.ts";
import { MANAGED_EXTENSION } from "../runtime/tool-root.ts";
import { claimState } from "./admission.ts";
import { loggedSpend, usd } from "./budget.ts";
import { finalize } from "./finalize.ts";
import { clearSteps as clearPlan, stepLines } from "./records.ts";
import type { LogRecord, Records, RunRecord } from "./records.ts";
import { runEnvFile, sessionPath, tabName, tabProgram } from "./sessions.ts";
import { isObject } from "../config/load.ts";
import type { Config, Tier } from "../config/load.ts";
import type { CommandOptions } from "../runtime/command.ts";
import type { LaunchPlan } from "./admission.ts";
import type { Counters } from "./counters.ts";
import type { FinalizeCtx } from "./finalize.ts";
import type { Landings } from "./landings.ts";
import type { Tabs, TernViewApi } from "./tabs.ts";
import { flagOf, messageOf } from "./types.ts";
import type { KataDo, KataShow, LoopTime, Must, Paint, Role, Run, Say, ShowIssue } from "./types.ts";
import type { Plan } from "../publish/plan.ts";
import type { CommandResult } from "../runtime/command.ts";

export interface RunsDeps extends Pick<Tabs, "openTab" | "sessionBlocks" | "closeTab" | "exitCode"> {
	config: Config; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; tool: string; root: string; statusDir: string; wtDir: string;
	ternSession: string; view: () => TernViewApi;
	records: Records; counters: Counters; landings: Landings; logFile: string; runStart: number;
	running: Map<string, RunRecord>; pending: Map<string, RunRecord>; finished: LogRecord[];
	subagentTier: Tier | null | undefined;
	time: LoopTime; ms: (n: number) => number; after: (fn: () => unknown, ms: number) => unknown;
	run: Run; must: Must; kataDo: KataDo; as: (role: string) => CommandOptions;
	escalate: (id: string, text: string, opts?: { cause?: string }) => Promise<unknown>;
	showIssue: ShowIssue;
	next: (...args: string[]) => Promise<string>;
	worktree: (id: string) => Promise<string>;
	keepEvidence: (id: string, wt: string, handoff: unknown) => Promise<string | null>;
	submittedHead: (branch: string) => Promise<unknown>;
	checkMain: () => unknown; checkLandings: () => unknown; followPulls: () => unknown;
	admit: () => Promise<unknown>; finishIfDone: () => void; tick: () => unknown;
	say: Say; alert: (text: string) => void; clock: () => string; roleTag: (role: string) => string;
	red: Paint; yellow: Paint; green: Paint; blue: Paint; magenta: Paint; dim: Paint; bold: Paint;
	draining: () => boolean; checkPause: () => boolean; drain: (why: string) => void; onReserve: () => void; launched: (id: string) => void;
}
export interface Runs {
	reserve(role: Role, id: string, plan: LaunchPlan): Promise<RunRecord | null>;
	unreserve(rec: RunRecord): Promise<void>;
	launch(rec: RunRecord): Promise<boolean | "keep">;
	block(rec: RunRecord, why: string): void;
	finalizeRun(rec: RunRecord, retrying?: boolean): Promise<void>;
	recover(saved: RunRecord[]): Promise<void>;
	finalizing(): number;
	windowWait(): boolean;
	checkWindow(): void;
}

export function makeRuns({ config, env, platform, tool, root, statusDir, wtDir, ternSession, view, openTab, sessionBlocks, closeTab, exitCode, records, counters, landings, logFile, runStart, running, pending, finished, subagentTier,
	time, ms, after, run, must, kataDo, as, escalate, showIssue, next, worktree, keepEvidence, submittedHead, checkMain, checkLandings, followPulls, admit, finishIfDone, tick,
	say, alert, clock, roleTag, red, yellow, green, blue, magenta, dim, bold, draining, checkPause, drain, onReserve, launched }: RunsDeps): Runs {
	const finalizing = new Set<string>();
	const retries = new Set<string>(); // runIds with the one pending finalization retry: other callers leave it to that timer
	const lockCommand = config.lock;
	const ctx: FinalizeCtx = {
		run, must, kataDo, escalate, records, counters, logFile, keepEvidence, retry: { tries: 3, delay: 1000, sleep: time.sleep }, now: time.now, sessions: ompSessionsDir(env),
		show: showIssue,
		// A claim's status and the claim are touched only while work.run still matches this record's token
		// (claimState): a newer worker, even the same actor, is never disturbed. A failed write is
		// forgiven only if a fresh read shows the issue is no longer ours to change. The session's status goes back to
		// where the claim took it from (releasedStatus in src/issues/status.ts); an evaluator's approved issue with no pull request at its
		// branch's head (its merge didn't publish, or it published and the issue was left open) back to review; a hold
		// put over the claim returns to that released status instead of the claim.
		clearWorking: async (id, role, token) => {
			const s = await showIssue(id);
			if (claimState(s, role, token) !== "ours") return;
			const held = role === "evaluator" ? "reviewing" : "building", st = issueStatus(s), before = s.issue.metadata?.["work.status_before"];
			const branch = s.issue.metadata?.["work.branch"];
			let move: (() => Promise<unknown>) | null = null;
			if (st === held) move = () => moveStatus(kataDo, id, s, held, releasedStatus(s) ?? undefined, { as: "roundhouse" });
			else if (st === "approved" && role === "evaluator" && !(typeof branch === "string" && (await submittedHead(branch)))) move = () => moveStatus(kataDo, id, s, "approved", "review", { as: "roundhouse" });
			else if (st === "blocked" && (before === "building" || before === "reviewing")) move = () => kataDo(["meta", "set", id, "work.status_before", before === "reviewing" ? "review" : "ready"], "roundhouse");
			if (!move) return;
			try { await move(); } catch (e) {
				const again = await showIssue(id);
				if (claimState(again, role, token) === "ours" && issueStatus(again) === st) throw e;
			}
		},
		release: async (id, role, token) => {
			if (claimState(await showIssue(id), role, token) !== "ours") return;
			try { await must(["kata", "unassign", id, "--expect-owner", role], as(role)); } catch (e) {
				const again = await showIssue(id);
				if (claimState(again, role, token) === "ours" && again.issue.owner === role) throw e;
			}
		},
		lock: lockCommand ? {
			command: lockCommand,
			holder: () => must([lockCommand, "holder"]),
			recover: (session) => must([lockCommand, "recover"], { env: { ...env, ROUNDHOUSE_SESSION: session } }),
		} : null,
		tern: { close: (tab) => must(["tern", "close", tab]), rename: (tab, name) => must(["tern", "rename", tab, name]) },
		onFinished: (record) => { finished.push(record); },
		landed: (id, sha) => landings.add(id, sha), // finalize's landing step; finalizeRun then checks it
	};

	// The run's token (it becomes the issue's work.run) is saved in a "claiming" record before next --claim
	// claims, so there is no window where a claim exists that no record explains. Whatever follows (a
	// conflict, a crash, a timeout) is settled by what the issue says about that token.
	async function reserve(role: Role, id: string, plan: LaunchPlan): Promise<RunRecord | null> {
		// The issue's publication plan (src/publish/plan.ts) is fixed before its execution starts, from the project's defaults and
		// its choices, and kept: a later change to either never redirects it. One that can't be planned (an unsupported or
		// conflicting choice, an epic branch someone else owns) is held for you before anything is claimed, so nothing runs
		// that could only be published some other way. An epic root is never claimed: its descendants are the work, and the
		// loop publishes its branch once they are done (src/loop/epics.ts). A read that fails here is tried once more after the
		// claim, where a failure blocks the claim for you as any failed read of a claimed issue does.
		const freeze = () => freezePlan(statusDir, id, config, showIssue, time.now(), (a) => run(["git", ...a]));
		const held = async (why: string) => {
			// The loop reads .roundhouse/config.json once, at its start: a reply alone retries with the defaults it already holds.
			await escalate(id, `roundhouse: its publication can't be planned: ${why}. Nothing ran or was published. Change that choice on the issue (kata meta set), then reply and it runs again; a fix in the project's .roundhouse/config.json instead reaches this loop only once it restarts: commit it to main, stop and start the loop, then reply.`);
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  its publication can't be planned: needs you`);
			return null;
		};
		let planned: { plan: Plan } | { problem: string } | null = null;
		try { planned = await freeze(); } catch {}
		if (planned && "problem" in planned) return held(planned.problem);
		if (planned?.plan.root) return null;
		const token = randomUUID();
		const rec: RunRecord = { runId: token, id, title: id, role, token, session: `${id}-${token}`, state: "claiming", start: time.now(), wt: join(wtDir, id), tab: null, done: {}, notes: [], launch: {}, ...plan };
		records.save(rec);
		running.set(token, rec);
		onReserve();
		// A Run's issue is that Run's alone, and only while it is active: the record is saved before the scope file is read
		// here, as roundhouse run --issue saves the scope before it reads the records, so a claim and a Run's start racing
		// for one issue never both go ahead. A claim under a Run also takes it, so a start refused meanwhile can't drop
		// it from under the claim (src/loop/scopes.ts).
		if (scopeOf(statusDir, id) !== (rec.scope ?? null) || (rec.scope && !takeScope(statusDir, { id: rec.scope, issue: id }))) { running.delete(token); records.remove(token); return null; }
		let out: string;
		try { out = await next("--claim", "--only", id, "--role", role, "--run", token); } catch (e) {
			// A deadline means the outcome is unknown (a submitted claim may still land): never reconcile it away.
			if (flagOf(e, "timedOut")) block(rec, `the claim command for ${id} timed out and may have taken effect: ${messageOf(e)}`);
			else await settleClaim(rec);
			throw e;
		}
		if (!out) { running.delete(token); records.remove(token); return null; } // someone else got it first
		if (out !== `${role} ${id}`) { block(rec, `roundhouse next printed "${out}" while claiming ${role} ${id}`); throw new Error(`${id}: unexpected claim output`); }
		rec.state = "claimed";
		try { records.save(rec); } catch (e) {
			// a claim no saved record explains would sit in running forever (never launched, never released): give it back
			alert(`${id} (${role}): its run record couldn't be saved after claiming it (${messageOf(e)}); the claim is given back`);
			await unreserve(rec);
			throw e;
		}
		const shown = await showIssue(id).catch((e: unknown) => { block(rec, `couldn't read ${id} after claiming it: ${messageOf(e)}`); throw e; });
		if (shown.issue.owner !== role || claimState(shown, role, token) !== "ours") {
			block(rec, `roundhouse next claimed ${id} as ${role} but its owner is ${shown.issue.owner ?? "nobody"} and work.run is ${shown.issue.metadata?.["work.run"] ?? "unset"}, not ${token}`);
			throw new Error(`${id}: claim not held by ${role}`);
		}
		if (!planned) {
			try { planned = await freeze(); } catch (e) {
				block(rec, `couldn't read the publication choices of ${id} and its parents: ${messageOf(e)}`);
				throw e;
			}
			if ("problem" in planned || planned.plan.root) {
				await unreserve(rec);
				return "problem" in planned ? held(planned.problem) : null;
			}
		}
		rec.target = planned.plan.integration === "epic" ? planned.plan.base : "main";
		records.save(rec);
		return rec;
	}
	// next --claim returned without a usable answer (a kata call failed mid-claim). work.run == the
	// record's token: ours, give it back. Owned by this role under any other token (or none): could be ours
	// half set up or another session's, so a human decides. Free or another owner: never claimed, drop it.
	async function settleClaim(rec: RunRecord): Promise<void> {
		let shown: KataShow;
		try { shown = await showIssue(rec.id); } catch (e) { return block(rec, `couldn't read ${rec.id} to settle a claim that may have happened: ${messageOf(e)}`); }
		if ((shown.issue.metadata?.["work.run"] ?? null) === rec.token) return unreserve(rec);
		if (shown.issue.owner === rec.role) return block(rec, `${rec.id} is owned by ${rec.role} but its work.run isn't this run's token ${rec.token}: the claim may have been interrupted mid-setup, or it may be another session's`);
		running.delete(rec.runId);
		records.remove(rec.runId);
	}
	// Gives the claim back, if it is still this record's. If that fails the record stays, blocked.
	async function unreserve(rec: RunRecord): Promise<void> {
		running.delete(rec.runId);
		try {
			await retry(async () => { await ctx.release(rec.id, rec.role, rec.token); await ctx.clearWorking(rec.id, rec.role, rec.token); }, ctx.retry);
			records.remove(rec.runId);
		} catch (e) {
			block(rec, `couldn't release the claim on ${rec.id}: ${messageOf(e)}`);
		}
	}
	// Tern couldn't open a tab while no window was open. Admission stops (fill's draining) until
	// checkWindow sees a window (the view's window clients), then it ticks.
	let windowWait = false;
	function waitForWindow(why: string) {
		if (!windowWait) say(yellow(`${clock()}  Waiting for a Tern window: Tern couldn't open a tab while none is open (${why}). Nothing launches until one opens.`));
		windowWait = true;
	}
	function checkWindow() {
		if (!windowWait || !((view().windows() ?? 0) > 0)) return;
		windowWait = false;
		say(green(`${clock()}  A Tern window is open: launching again`));
		void tick();
	}
	async function launch(rec: RunRecord): Promise<boolean | "keep"> {
		const { role, id } = rec;
		rec.state = "launching";
		records.save(rec);
		let before: Set<string> | null = null; // the block ids just before tern new tab, while its answer is still owed
		// The blocks tern may have made for this launch before it failed: new ones in this worktree.
		const made = async () => {
			const wt = [rec.wt, realpathSync(rec.wt)];
			return (await sessionBlocks()).filter((b) => !before?.has(b.id) && wt.includes(b.cwd)).map((b) => b.id);
		};
		const clean = async (why: string) => {
			if (rec.tab) await closeTab(rec.tab, id);
			else if (before) { // tern may have made the tab and then failed: closing it ends the omp it started
				try { for (const b of await made()) await closeTab(b, id); } catch (e) {
					why += `. tern may have left a tab open for it in session ${ternSession} at ${rec.wt} and couldn't be asked (${messageOf(e)}): close it if it's there`;
				}
			}
			rec.tab = null;
			say(red(`${clock()}  ✗ can't start ${role} ${id}: ${why}`));
			return false;
		};
		let shown: KataShow, branch: unknown;
		try {
			shown = await showIssue(id);
			rec.title = shown.issue.title ?? id;
			branch = shown.issue.metadata?.["work.branch"];
			rec.wt = await worktree(id);
			rec.pre = snapshot(shown, (await run(["git", "rev-parse", "--verify", "--quiet", branch ? `refs/heads/${String(branch)}` : "HEAD"], { cwd: rec.wt })).out || null);
		} catch (e) {
			infraCheck(counters.infraFail(rec.runId), `couldn't open ${id}`);
			return clean(messageOf(e));
		}
		if (draining() || checkPause()) return false; // asked for, not a failure: fill gives the claim back
		// What the session will run: rec.model, the selector it is passed (null: omp's own default role), rec.preset, the omp preset
		// it starts on (null: omp's default preset), and the concrete model omp's roles under that preset map it to in the worktree,
		// once now so the record (and log.jsonl) keep what ran if the roles or presets change later.
		Object.assign(rec, resolveModel(rec.model, selectorRole(rec.model) === null ? null : presetRoles(await readOmpModels(run, rec.wt), rec.preset))); // a concrete selector needs no roles
		if (draining()) return false;
		// omp's ask.timeout bounds the session's question to you (omp/prompts/roundhouse-next.md, Rule 2); the prompt reads
		// ROUNDHOUSE_ASK_TIMEOUT to skip the ask at 0. compaction.methodOrder soft: only the summarizing model sees what
		// omp/extensions/roundhouse.ts's session.compacting adds (the issue, criteria, handoff rule); remote and snapcompact archives
		// would drop it. No bash setting: omp 19.4.10 removed bash.reapBackground, and what an interactive omp (as the tab
		// runs it) does with the bash tool's background jobs at its end is its own (docs/files.md). JSON is YAML, which
		// --config overlays are. The overlay is the run's own, so its path names the run.
		const askTimeout = config.ask.timeoutSeconds;
		rec.configFile = join(records.dir, `${rec.runId}.config.yml`);
		// mcpServers: omp's mcp.allowedServers here and --only-mcp below, so the session, and every subagent under it (a
		// subagent sees at most the servers its spawner does, whatever task.agentMcp says), loads only those; both are in
		// the omp arguments a Tern restart runs again, and an omp without --only-mcp refuses to start rather than load
		// every server. It limits MCP discovery only: the session's shell reaches what the user's does.
		atomicWrite(rec.configFile, JSON.stringify({ ask: { timeout: askTimeout }, compaction: { methodOrder: ["soft"] }, power: { sleepPrevention: config.keepAwake }, ...(config.mcpServers && { mcp: { allowedServers: config.mcpServers } }) }));
		rec.ompFile = join(records.dir, `${rec.runId}.omp.json`);
		rec.stateFile = join(records.dir, `${rec.runId}.state.json`); // omp/extensions/roundhouse.ts reports the session's state there
		rec.inboxFile = join(records.dir, `${rec.runId}.inbox.jsonl`); // and delivers what the loop tells it from here (tell)
		atomicWrite(rec.inboxFile, "");
		// The tab's program (tabProgram): omp with the session's env, set through env, or on Windows through the tool's
		// launcher, which reads it from the run's env file. PATH is the tool's bin, so the session's
		// `roundhouse next`/`merge` are this loop's, installed or not, then the loop's own PATH, which already finds omp,
		// kata and bun (its model probe ran omp from it).
		// After a Tern restart (its daemon quit, crashed or the machine rebooted) Tern runs the tab's command again itself,
		// in the same block, with `--resume`/`--restore <its session>` after it (tern 0.9.55–0.9.60 keep the `env` prefix
		// and the prompt). The loop adopts that omp rather than keeping Tern from running it: the session
		// goes on where it stopped, its work and context kept, and exitCode's wait asks the same block again, so the run
		// still has one omp and starts no other. The plugin's reopen filter (tern/host/reopen.luau) drops the prompt, which
		// would start the procedure over inside the resumed transcript. Should a Tern drop the env, it comes back from the
		// overlay's path: it is saved beside it (runEnvFile), and omp/extensions/roundhouse.ts reads it back (restoredEnv).
		const subModel = subagentTier ? config.route?.tiers[subagentTier] : undefined;
		const vars: Record<string, string> = {
			PATH: sessionPath(platform, tool, env.PATH), KATA_AUTHOR: role, ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: rec.session, ROUNDHOUSE_ISSUE: id,
			ROUNDHOUSE_OMP: rec.ompFile, ROUNDHOUSE_STATE: rec.stateFile, ROUNDHOUSE_INBOX: rec.inboxFile, ROUNDHOUSE_TARGET: rec.target ?? "main", ROUNDHOUSE_ASK_TIMEOUT: String(askTimeout),
			...(subModel ? { ROUNDHOUSE_SUBAGENT_MODEL: subModel } : {}),
		};
		const envFile = runEnvFile(rec.configFile) ?? ""; // a run's overlay always ends in .config.yml
		atomicWrite(envFile, JSON.stringify(vars));
		// The prompt's third argument is the kata project, so its commit rule's example names the real Refs: <project>#<id>;
		// a fourth, rejected, tells a generator the issue was sent back (claimed from rejected: work.status_before).
		const project = kataProject(root), sentBack = role === "generator" && shown.issue.metadata?.["work.status_before"] === "rejected";
		// the attempt's cause, kept on its record and log line (History): why it was sent back, as the issue carries it
		if (sentBack) rec.cause = causeOf(shown).returned;
		// The run's omp session id, fresh for every launch and on the record before omp can run (rec.ompSession): status and
		// log.jsonl name it before (or without) the sidecar, and only a sidecar with this id counts (ompUsage in src/integrations/omp-usage.ts). A Tern
		// restart keeps omp's arguments, and omp refuses --session-id beside --restore: the plugin's reopen filter
		// (tern/host/reopen.luau) drops it when the session Tern restores is this one.
		rec.ompSession = randomUUID();
		const command = tabProgram(platform, vars, envFile,
			["omp", ...(rec.preset ? ["--preset", rec.preset] : []), ...(rec.model ? ["--model", rec.model] : []), "--config", rec.configFile, ...(config.mcpServers ? ["--only-mcp", config.mcpServers.join(",")] : []), "-e", join(tool, MANAGED_EXTENSION), "--session-id", rec.ompSession, `/roundhouse-next ${role} ${id}${project ? ` ${project}${sentBack ? " rejected" : ""}` : ""}`], tool);
		// From here omp may be running: a loop that dies before the tab is saved leaves a launching record that
		// recovery blocks, never one it frees.
		rec.launch.started = true;
		records.save(rec);
		try {
			before = new Set(view().known() ? view().ids() : (await sessionBlocks()).map((b) => String(b.id)));
			rec.tab = String(await openTab(rec.wt, command, made));
			before = null;
		} catch (e) {
			// A deadline means tern may still open the tab, with omp in it: only the human can say.
			if (flagOf(e, "timedOut")) {
				block(rec, `tern new timed out and may still open ${id}'s tab in session ${ternSession}, with omp running in it: ${messageOf(e)}`);
				infraCheck(counters.infraFail(rec.runId), `couldn't open ${id}`);
				return "keep";
			}
			if (before && view().windows() === 0) { waitForWindow(messageOf(e)); return clean(messageOf(e)); } // not an infrastructure failure
			infraCheck(counters.infraFail(rec.runId), `couldn't open ${id}`);
			return clean(messageOf(e));
		}
		// omp runs in rec.tab now: a failure from here never releases the claim under it (fill's unreserve); it blocks.
		let renamed: CommandResult;
		try {
			records.save(rec);
			renamed = await run(["tern", "rename", rec.tab, tabName(rec.title, role, rec.id)]); // a tab left unnamed still runs its session
			rec.state = "running";
			records.save(rec);
		} catch (e) {
			block(rec, `its session runs in tab ${rec.tab} in session ${ternSession}, but its run record couldn't be saved: ${messageOf(e)}`);
			return "keep";
		}
		if (renamed.code) say(yellow(`${clock()}  couldn't name ${id}'s tab (${renamed.err.trim() || renamed.out.trim() || `status ${renamed.code}`}); its session runs unnamed`));
		launched(id);
		say(`${clock()}  ${green("▶")} ${roleTag(role)} ${bold(id)}  ${rec.title}`);
		watchExit(rec);
		return true;
	}
	// Ambiguous: only the human can say what happened. The claim, tab and worktree stay. A record that can't be saved
	// is still blocked here (and said so): throwing would let a caller release what it blocks.
	function block(rec: RunRecord, why: string): void {
		rec.state = "blocked";
		rec.reason = why;
		try { records.save(rec); } catch (e) { why += ` (its blocked record couldn't be saved either: ${messageOf(e)}; the record on disk is older)`; }
		running.delete(rec.runId);
		pending.set(rec.runId, rec);
		alert(`${rec.id} (${rec.role}) is blocked: ${why}`);
		say(...clearSteps(rec));
	}
	// Written to the feed (status --json and the block show them too): nothing is released or deleted for the human.
	const clearSteps = (rec: RunRecord) => stepLines(clearPlan(rec, join(records.dir, `${rec.runId}.json`))).map((l) => dim(`       ${l}`));
	function infraCheck(n: number, why: string) {
		if (n < config.limits.infra || draining()) return;
		drain(`${n} infrastructure failures in a row, the last: ${why}`);
		alert("The loop stopped: repeated infrastructure failures.");
	}
	// budget.run: once this run's logged sessions spent it, nothing new starts; running sessions finish.
	function runBudget() {
		const limit = config.budget?.run;
		if (limit == null || draining()) return;
		const spent = loggedSpend(logFile, { since: runStart });
		if (spent < limit) return;
		drain(`This run's sessions spent ${usd(spent)} of its ${usd(limit)} budget (budget.run)`);
		alert(`The loop is draining: this run spent ${usd(spent)} of its ${usd(limit)} budget.`);
	}
	async function ended(rec: RunRecord, code: number) {
		rec.exit = code;
		rec.state = "finalizing";
		records.save(rec);
		if (code > 0) rec.notes.push(`exited ${code}`);
		await finalizeRun(rec);
	}
	async function finalizeRun(rec: RunRecord, retrying = false): Promise<void> {
		if (retrying) retries.delete(rec.runId);
		else if (retries.has(rec.runId)) return;
		if (rec.state === "done" || finalizing.has(rec.runId)) return;
		finalizing.add(rec.runId);
		try {
			const settled = await finalize(ctx, rec); // the same record, its state moved on
			if (settled.state === "done") {
				running.delete(rec.runId);
				pending.delete(rec.runId);
				if (rec.final) say(...outcomeLines(rec.final));
				if (counters.state.infra >= config.limits.infra) infraCheck(counters.state.infra, `the ${rec.role} session on ${rec.id} ended with ${rec.exit}`);
				runBudget();
			} else if (settled.state === "recovery") {
				running.delete(rec.runId);
				pending.set(rec.runId, rec);
				say(yellow(`${clock()}  ⚑ ${rec.id}: lock recovery pending (${rec.lockPending}); worktree and claim kept`));
			}
		} catch (e) {
			const failures = (rec.failures = (rec.failures ?? 0) + 1), message = messageOf(e), status = e instanceof Error ? Reflect.get(e, "status") : undefined;
			// kata's usage, validation or not-found exits (2-4): the issue was deleted or can't be read as it was claimed;
			// asking again every minute never settles it, so it's blocked at once and frees its slot.
			const lost = typeof status === "number" && [2, 3, 4].includes(status) && message.startsWith("kata ");
			if (!lost) say(red(`${clock()}  finalizing ${rec.id}: ${message}`));
			if (flagOf(e, "ambiguous")) block(rec, `a command timed out and may have taken effect, so finalizing stopped instead of repeating it: ${message}`);
			else if (lost) block(rec, `${rec.id} is gone from kata or can't be read (${message}), so it can't be finalized`);
			else if (draining() && failures >= 3) block(rec, `finalizing failed ${failures} times: ${message}`);
			else { rec.state = "finalizing"; records.save(rec); retries.add(rec.runId); after(() => finalizeRun(rec, true), ms(Math.min(60, 5 * failures) * 1000)); }
		} finally {
			finalizing.delete(rec.runId);
		}
		void checkMain();
		void checkLandings();
		void followPulls();
		admit().catch((e: unknown) => say(red(`${clock()}  ${messageOf(e)}`)));
		finishIfDone();
	}
	function outcomeLines(r: LogRecord): string[] {
		const outcome = r.exit === -1 ? yellow("■ tab closed")
			: r.exit !== 0 ? red(`✗ exited ${r.exit}`)
			: r.status === "closed" ? green("✓ closed")
			: r.work === "blocked" ? yellow("⚑ needs you") // the status the session left, as outcomeOf reads it
			: r.work === "rejected" ? magenta("↺ needs work")
			: r.work === "review" ? blue("→ review")
			: r.work === "approved" ? green("✓ approved")
			: dim("… unfinished");
		return [`${clock()}  ${outcome.padEnd(13)} ${roleTag(r.role ?? "")} ${bold(r.id ?? "")}  ${dim(mins(Date.parse(r.end ?? "") - Date.parse(r.start ?? "")))}  ${dim([r.work, ...(r.labels ?? [])].filter(Boolean).join(", "))}`,
			...(r.notes ?? []).map((n) => `       ${dim("·")} ${n}`)];
	}
	// Keeps observing until the exit is recorded: a failed save or tern hiccup schedules another look, never a silent stop.
	function watchExit(rec: RunRecord) {
		rec.alerted = null;
		const observe = () => exitCode(rec).then((code) => ended(rec, code)).catch((e: unknown) => {
			say(red(`${rec.id}: ${messageOf(e)}`));
			after(observe, ms(5000));
		});
		observe();
	}
	// What an earlier loop left (saved: its run records, loaded by the loop before it made the Tern view): each record is
	// registered, released, blocked or watched again, as its state says.
	async function recover(saved: RunRecord[]): Promise<void> {
	for (const rec of saved) {
		if (rec.state === "blocked" || rec.state === "recovery") { pending.set(rec.runId, rec); continue; }
		// The loop died around next --claim, whose kata claim may outlive it and still land: only a human can say it's over.
		if (rec.state === "claiming") { block(rec, `the loop stopped while claiming ${rec.id}; the claim may exist, may be half set up, or may still land`); continue; }
		if (rec.state === "claimed" || (rec.state === "launching" && !rec.launch?.started)) { // its tab never opened: omp never ran
			if (rec.tab) await closeTab(rec.tab, rec.id);
			await unreserve(rec);
			continue;
		}
		running.set(rec.runId, rec);
		if (rec.state === "finalizing") { say(`${clock()}  ${blue("↻")} ${roleTag(rec.role)} ${bold(rec.id)}  ${dim("finishing its completion")}`); finalizeRun(rec); continue; }
		// A tab that's there, running or exited (kept open, its status still to be had), is the run's.
		if (rec.state === "launching" && !(rec.tab && view().block(rec.tab))) { block(rec, rec.tab ? "launch state unknown and its tab is gone" : await unrecordedTab(rec, saved)); continue; }
		if (rec.state === "launching") { rec.state = "running"; rec.notes.push("launch was interrupted: adopted its running tab"); records.save(rec); }
		say(`${clock()}  ${blue("↻")} ${roleTag(rec.role)} ${bold(rec.id)}  ${rec.title}  ${dim("picked up from the last run")}`);
		watchExit(rec);
	}
	}
	// A loop that died between tern new and saving the tab left omp running in a tab no record names. Tabs in this
	// session at the run's worktree that no other record holds are named for the human, never adopted: a session kept
	// open after it failed, or a shell, can sit at the same worktree. Returns the blocked record's reason.
	async function unrecordedTab(rec: RunRecord, saved: RunRecord[]): Promise<string> {
		const wt = [rec.wt, (() => { try { return realpathSync(rec.wt); } catch { return rec.wt; } })()];
		const others = new Set(saved.filter((r) => r !== rec && r.tab).map((r) => String(r.tab)));
		let tabs: string[];
		try { tabs = (await sessionBlocks()).filter((b) => wt.includes(b.cwd) && !others.has(b.id)).map((b) => b.id); } catch (e) {
			return `launch state unknown: no tab was recorded, and tern couldn't be asked for one at ${rec.wt} (${messageOf(e)}); its omp may run in a tab of session ${ternSession} there`;
		}
		return tabs.length ? `launch state unknown: no tab was recorded, but tab ${tabs.join(", ")} in session ${ternSession} is at its worktree ${rec.wt}, where its omp may run`
			: `launch state unknown: no tab was recorded and session ${ternSession} has none at its worktree ${rec.wt}`;
	}
	return { reserve, unreserve, launch, block, finalizeRun, recover, finalizing: () => finalizing.size, windowWait: () => windowWait, checkWindow };
}
