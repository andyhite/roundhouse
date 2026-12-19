// The omp harness (src/loop/host.ts's Harness): what a loop session's omp runs on and with, the prompts it starts with,
// the model probe, and what it spent and did. makeOmpHarness(deps) is called once by the loop, which passes config, env,
// platform and tool, dir (the run records' folder, where each run's overlay, env, sidecar, state and inbox files go),
// subagentTier, run (commands) and symlink (how prompts are linked). ompReaders(env) are its readers of what a session
// spent and did, for the reports that read sessions without running a loop (roundhouse status). What a host observes of
// a session maps to the normalized events in src/integrations/omp-events.ts, and the headless transport's gate is
// src/integrations/omp-rpc.ts.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, type symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import type { Config, Tier } from "../config/load.ts";
import { presetRoles, readOmpModels, resolveModel, selectorRole } from "../config/models.ts";
import { LAUNCH_VAR } from "../loop/host.ts";
import type { Harness } from "../loop/host.ts";
import type { RunRecord } from "../loop/records.ts";
import { runEnvFile, sessionPath } from "../loop/sessions.ts";
import { messageOf, type Run } from "../loop/types.ts";
import type { UsageRecord } from "./omp-usage.ts";
import { atomicWrite } from "../runtime/files.ts";
import { MANAGED_EXTENSION, PROMPTS, SESSION_PROMPT, releaseOf, sessionPrompt } from "../runtime/tool-root.ts";
import { linkTool } from "./links.ts";
import { ompAgentDir, ompProbe, ompSessionsDir } from "./omp.ts";
import { ompSteps, ompUsage, runUsage } from "./omp-usage.ts";

export interface OmpHarnessDeps { config: Config; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; tool: string; dir: string; subagentTier: Tier | null | undefined; run: Run; symlink: typeof symlinkSync }

// A session's spend and steps, read from what omp and the managed extension leave (src/integrations/omp-usage.ts):
// usage once it ended (its transcripts), spent while it runs (the state file's running total) and its tool steps.
export function ompReaders(env: NodeJS.ProcessEnv) {
	const sessions = ompSessionsDir(env);
	return { usage: (rec: UsageRecord) => ompUsage(rec, sessions), spent: (rec: UsageRecord) => runUsage(rec, sessions), steps: (rec: UsageRecord) => ompSteps(rec, sessions) };
}
// The run's overlay (its path names the run) and its omp session id: both stay in the command a Tern restart runs again
// (the reopen filter swaps --session-id for Tern's --restore <session>), and the Windows launcher's command shows them
// where it shows no token. Together, not one alone.
export const ompMarks = (rec: Pick<RunRecord, "configFile" | "ompSession">): string[] => (rec.configFile && rec.ompSession ? [rec.configFile, rec.ompSession] : []);

export function makeOmpHarness({ config, env, platform, tool, dir, subagentTier, run, symlink }: OmpHarnessDeps): Harness {
	const { usage, spent } = ompReaders(env);
	return {
		kind: "omp", adoptsLegacy: true,
		// The prompts every session starts with (/roundhouse-next) are user-level links only init makes: on another machine or
		// a teammate's clone nothing made them, so the loop links each one a project doesn't override, as init does. An
		// installed release also links its own session prompt under its version (prompts/roundhouse/, sessionPrompt), which
		// its sessions run: the shared link follows whichever loop started last, so it can't pin two releases' sessions.
		install(root) {
			const said: string[] = [];
			const link = (file: string, dest: string) => {
				let did: string;
				try { did = linkTool(join(tool, PROMPTS, file), dest, { platform, env, symlink }); } catch (e) { throw new Error(`Couldn't link the prompt ${file}: ${messageOf(e)}`); }
				if (!did.startsWith("kept ")) said.push(`${did[0].toUpperCase()}${did.slice(1)} (the prompt ${basename(dest, ".md")} sessions run)`);
			};
			for (const file of readdirSync(join(tool, PROMPTS)).filter((n) => n.endsWith(".md")).sort()) {
				if (existsSync(join(root, ".omp/commands", file))) continue;
				link(file, join(ompAgentDir(env), "prompts", file));
			}
			if (releaseOf(tool) && !existsSync(join(root, ".omp/commands", `${SESSION_PROMPT}.md`))) link(`${SESSION_PROMPT}.md`, join(ompAgentDir(env), "prompts/roundhouse", `${sessionPrompt(tool)}.md`));
			return said;
		},
		probe: (selector) => ompProbe(selector, 60_000, run),
		// What the session will run: rec.model, the selector it is passed (null: omp's own default role), rec.preset, the omp
		// preset it starts on (null: omp's default preset), and the concrete model omp's roles under that preset map it to in
		// the worktree, once now so the record (and log.jsonl) keep what ran if the roles or presets change later.
		resolve: async (rec) => { Object.assign(rec, resolveModel(rec.model, selectorRole(rec.model) === null ? null : presetRoles(await readOmpModels(run, rec.wt), rec.preset))); }, // a concrete selector needs no roles
		invocation(rec, { project, sentBack, transport }) {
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
			// a fourth, rejected, tells a generator the issue was sent back (claimed from rejected: work.status_before). A
			// project's own .omp/commands/roundhouse-next.md replaces the release's (install links none then).
			const name = existsSync(join(rec.wt, ".omp/commands", `${SESSION_PROMPT}.md`)) ? SESSION_PROMPT : sessionPrompt(tool);
			const prompt = `/${name} ${role} ${id}${project ? ` ${project}${sentBack ? " rejected" : ""}` : ""}`;
			const program = ["omp", ...(rec.preset ? ["--preset", rec.preset] : []), ...(rec.model ? ["--model", rec.model] : []), "--config", rec.configFile, ...(config.mcpServers ? ["--only-mcp", config.mcpServers.join(",")] : []), "-e", join(tool, MANAGED_EXTENSION)];
			// Headless (docs/standalone/worker-safety.md): omp --mode rpc-ui under the attempt's owner, which sends the prompt
			// once and names the session itself: --session-id on the first launch, --resume when a person reopens it.
			if (transport === "rpc-ui") return { argv: [...program, "--mode", "rpc-ui"], vars, envFile, rpc: { prompt, start: ["--session-id", rec.ompSession], resume: ["--resume", rec.ompSession] } };
			return { argv: [...program, "--session-id", rec.ompSession, prompt], vars, envFile };
		},
		usage, spent, marks: ompMarks,
	};
}
