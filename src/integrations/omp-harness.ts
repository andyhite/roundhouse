// The omp harness (src/loop/host.ts's Harness): what a loop session's omp runs on and with, and what it spent.
// makeOmpHarness(deps) is called once by the loop, which passes config, env, platform and tool, dir (the run records'
// folder, where each run's overlay, env, sidecar, state and inbox files go), subagentTier and run (commands).
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Config, Tier } from "../config/load.ts";
import { presetRoles, readOmpModels, resolveModel, selectorRole } from "../config/models.ts";
import { LAUNCH_VAR } from "../loop/host.ts";
import type { Harness } from "../loop/host.ts";
import { runEnvFile, sessionPath } from "../loop/sessions.ts";
import type { Run } from "../loop/types.ts";
import { atomicWrite } from "../runtime/files.ts";
import { MANAGED_EXTENSION } from "../runtime/tool-root.ts";
import { ompSessionsDir } from "./omp.ts";
import { ompUsage } from "./omp-usage.ts";

export interface OmpHarnessDeps { config: Config; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; tool: string; dir: string; subagentTier: Tier | null | undefined; run: Run }

export function makeOmpHarness({ config, env, platform, tool, dir, subagentTier, run }: OmpHarnessDeps): Harness {
	const sessions = ompSessionsDir(env);
	return {
		kind: "omp", adoptsLegacy: true,
		// What the session will run: rec.model, the selector it is passed (null: omp's own default role), rec.preset, the omp
		// preset it starts on (null: omp's default preset), and the concrete model omp's roles under that preset map it to in
		// the worktree, once now so the record (and log.jsonl) keep what ran if the roles or presets change later.
		resolve: async (rec) => { Object.assign(rec, resolveModel(rec.model, selectorRole(rec.model) === null ? null : presetRoles(await readOmpModels(run, rec.wt), rec.preset))); }, // a concrete selector needs no roles
		invocation(rec, { project, sentBack }) {
			const { role, id } = rec;
			// omp's ask.timeout bounds the session's question to you (omp/prompts/roundhouse-next.md, Rule 2); the prompt reads
			// ROUNDHOUSE_ASK_TIMEOUT to skip the ask at 0. compaction.methodOrder soft: only the summarizing model sees what
			// omp/extensions/roundhouse.ts's session.compacting adds (the issue, criteria, handoff rule); remote and snapcompact archives
			// would drop it. No bash setting: omp 19.4.10 removed bash.reapBackground, and what an interactive omp (as the tab
			// runs it) does with the bash tool's background jobs at its end is its own (docs/files.md). JSON is YAML, which
			// --config overlays are. The overlay is the run's own, so its path names the run.
			const askTimeout = config.ask.timeoutSeconds;
			rec.configFile = join(dir, `${rec.runId}.config.yml`);
			// mcpServers: omp's mcp.allowedServers here and --only-mcp below, so the session, and every subagent under it (a
			// subagent sees at most the servers its spawner does, whatever task.agentMcp says), loads only those; both are in
			// the omp arguments a Tern restart runs again, and an omp without --only-mcp refuses to start rather than load
			// every server. It limits MCP discovery only: the session's shell reaches what the user's does.
			atomicWrite(rec.configFile, JSON.stringify({ ask: { timeout: askTimeout }, compaction: { methodOrder: ["soft"] }, power: { sleepPrevention: config.keepAwake }, ...(config.mcpServers && { mcp: { allowedServers: config.mcpServers } }) }));
			rec.ompFile = join(dir, `${rec.runId}.omp.json`);
			rec.stateFile = join(dir, `${rec.runId}.state.json`); // omp/extensions/roundhouse.ts reports the session's state there
			rec.inboxFile = join(dir, `${rec.runId}.inbox.jsonl`); // and delivers what the loop tells it from here (tell)
			atomicWrite(rec.inboxFile, "");
			// The program (the host's to run: a Tern tab's is tabProgram) is omp with the session's env, set through env, or on
			// Windows through the tool's launcher, which reads it from the run's env file. PATH is the tool's bin, so the
			// session's `roundhouse next`/`merge` are this loop's, installed or not, then the loop's own PATH, which already
			// finds omp, kata and bun (its model probe ran omp from it). The launch token (LAUNCH_VAR) lets the host find the launch.
			// After a Tern restart (its daemon quit, crashed or the machine rebooted) Tern runs the tab's command again itself,
			// in the same block, with `--resume`/`--restore <its session>` after it (tern 0.9.55–0.9.60 keep the `env` prefix
			// and the prompt). The loop adopts that omp rather than keeping Tern from running it: the session
			// goes on where it stopped, its work and context kept, and the host's exit wait asks the same block again, so the run
			// still has one omp and starts no other. The plugin's reopen filter (tern/host/reopen.luau) drops the prompt, which
			// would start the procedure over inside the resumed transcript. Should a Tern drop the env, it comes back from the
			// overlay's path: it is saved beside it (runEnvFile), and omp/extensions/roundhouse.ts reads it back (restoredEnv).
			const subModel = subagentTier ? config.route?.tiers[subagentTier] : undefined;
			const vars: Record<string, string> = {
				PATH: sessionPath(platform, tool, env.PATH), KATA_AUTHOR: role, ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: rec.session,
				...(rec.attempt ? { [LAUNCH_VAR]: rec.attempt.launchToken } : {}), ROUNDHOUSE_ISSUE: id,
				ROUNDHOUSE_OMP: rec.ompFile, ROUNDHOUSE_STATE: rec.stateFile, ROUNDHOUSE_INBOX: rec.inboxFile, ROUNDHOUSE_TARGET: rec.target ?? "main", ROUNDHOUSE_ASK_TIMEOUT: String(askTimeout),
				...(subModel ? { ROUNDHOUSE_SUBAGENT_MODEL: subModel } : {}),
			};
			const envFile = runEnvFile(rec.configFile) ?? ""; // a run's overlay always ends in .config.yml
			atomicWrite(envFile, JSON.stringify(vars));
			// The run's omp session id, fresh for every launch and on the record before omp can run (rec.ompSession): status and
			// log.jsonl name it before (or without) the sidecar, and only a sidecar with this id counts (ompUsage in src/integrations/omp-usage.ts). A Tern
			// restart keeps omp's arguments, and omp refuses --session-id beside --restore: the plugin's reopen filter
			// (tern/host/reopen.luau) drops it when the session Tern restores is this one.
			rec.ompSession = randomUUID();
			// The prompt's third argument is the kata project, so its commit rule's example names the real Refs: <project>#<id>;
			// a fourth, rejected, tells a generator the issue was sent back (claimed from rejected: work.status_before).
			const argv = ["omp", ...(rec.preset ? ["--preset", rec.preset] : []), ...(rec.model ? ["--model", rec.model] : []), "--config", rec.configFile, ...(config.mcpServers ? ["--only-mcp", config.mcpServers.join(",")] : []), "-e", join(tool, MANAGED_EXTENSION), "--session-id", rec.ompSession, `/roundhouse-next ${role} ${id}${project ? ` ${project}${sentBack ? " rejected" : ""}` : ""}`];
			return { argv, vars, envFile };
		},
		usage: (rec) => ompUsage(rec, sessions),
		// The run's overlay (its path names the run) and its omp session id: both stay in the command a Tern restart runs
		// again (the reopen filter swaps --session-id for Tern's --restore <session>), and the Windows launcher's command
		// shows them where it shows no token. Together, not one alone.
		marks: (rec) => (rec.configFile && rec.ompSession ? [rec.configFile, rec.ompSession] : []),
	};
}
