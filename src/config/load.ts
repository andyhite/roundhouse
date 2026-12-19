// .roundhouse/config.json and the user config: the defaults, how the two merge, and what each key may hold (every problem a
// config can have is found here, before anything runs on it).
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, win32 } from "node:path";
import { STATUSES } from "../issues/status.ts";
import { readJson } from "../runtime/files.ts";
import { KEEP_AWAKE, pathsOf, userConfigDir } from "../runtime/platform.ts";
import { CONFIG_FILE, LEGACY_CONFIG } from "../runtime/project-state.ts";

type Obj = Record<string, unknown>;

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

// A string that is one of list's: the typed form of list.includes for a value read from a file.
const oneOf = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);

// The shapes of the effective config (mergeConfig's result). Every field is validated before it is built, so these are what the
// validators below accept, with the defaults filled in.
export type Limits = { noProgress: number; rounds: number; infra: number };
export type ChecksConfig = { concurrent: number; scope: "repo" | "machine"; timeout: number };
export type Tier = "light" | "standard" | "heavy";
export type ModelObject = { default?: string | null; generator?: string | null; evaluator?: string | null; judge?: string | null; generatorPreset?: string | null; evaluatorPreset?: string | null; judgeType?: "llm" | "systemone" | null };
export type ModelConfig = string | ModelObject | null;
export type RouteConfig = { tiers: Record<Tier, string>; roles?: Tier | "auto" | { generator?: Tier | "auto"; evaluator?: Tier | "auto" }; subagents?: Tier };
export type BoardColumn = { readonly title: string; readonly statuses: readonly string[] };
export type BoardConfig = { readonly columns: readonly BoardColumn[]; doneDays: number };
export type SourceConfig = { command: string; every: number };
export type TaskIssue = { title: string; body?: string; priority?: number; labels?: string[] };
export type TaskConfig = { every?: number; at?: string; command?: string; issue?: TaskIssue; if?: string; timeout: number; worktree?: boolean };
export type Config = {
	check: string;
	precheck?: string;
	worktrees: string;
	shared: readonly string[];
	clone: boolean;
	lock: string | null;
	push: boolean;
	integration: "issue" | "epic";
	publish: "merge" | "merge-request";
	autoMerge: boolean;
	holdWhenLocked: boolean;
	keepAwake: "off" | "idle" | "display" | "system";
	budget: { issue?: number | null; run?: number | null } | null;
	notify: string | null;
	route: RouteConfig | null;
	authors: readonly string[];
	model?: ModelConfig;
	limits: Limits;
	intake: { defaultPriority: number };
	ask: { timeoutSeconds: number };
	checks: ChecksConfig;
	board: BoardConfig;
	source?: SourceConfig | null;
	tasks?: Record<string, TaskConfig> | null;
	mcpServers?: string[] | null;
};
// Where each top-level key of the config came from.
export type ConfigSources = Record<string, "user" | "project" | "default">;

// Default limits: no-progress sessions per role and issue, failed evaluation rounds per issue, and
// infrastructure failures in a row before the loop drains. .roundhouse/config.json `limits` overrides them.
export const LIMITS: Limits = { noProgress: 3, rounds: 3, infra: 3 };

// Why the loop refuses to start on holdWhenLocked, or null: it is on and screen-lock detection isn't. file: the config that
// sets it (sources: readConfig's). The loop's startup and doctor say it in these words.
export function heldWithoutDetection(config: { holdWhenLocked?: unknown }, sources: ConfigSources | null | undefined, screenLock: { state: string; why: string | null }, root: string, env?: NodeJS.ProcessEnv) {
	if (!config.holdWhenLocked || screenLock.state === "on") return null;
	const file = sources?.holdWhenLocked === "user" ? userConfigFile(env) : join(root, CONFIG);
	return { file, text: `holdWhenLocked is true in ${file}, but screen-lock detection is ${screenLock.state}: ${screenLock.why}.` };
}

// .roundhouse/config.json `checks`: how many checks `roundhouse verify` runs at once, and over what. scope "repo" shares
// the slots among this repo's checks; "machine" among every repo on this machine whose checks say machine.
// timeout (seconds, default 1200) ends a check that runs longer: verify TERMs then KILLs its process group. A project with a
// longer check raises it (the longest full check recorded here ran 676 s). There is no way to switch it off.
export const CHECKS: ChecksConfig = { concurrent: 1, scope: "repo", timeout: 1200 };

// Every numeric bound a setting has: the validators below and roundhouse config's SCHEMA (src/config/config.ts) both read these, so
// changing one changes the refusal and the help together. min and max are inclusive; exclusiveMin: the value must be above it.
export const BOUNDS = {
	limit: { min: 1 }, // limits.noProgress, rounds, infra
	budget: { exclusiveMin: 0 }, // budget.issue, budget.run, and an issue's own limit (roundhouse reply --budget)
	priority: { min: 0, max: 4 }, // intake.defaultPriority, a task's issue.priority
	askTimeout: { min: 0 }, // ask.timeoutSeconds
	concurrent: { min: 1 }, // checks.concurrent
	timeout: { exclusiveMin: 0 }, // checks.timeout, a task's timeout
	doneDays: { min: 0, max: 30 }, // board.doneDays
	every: { min: 60 }, // source.every, a task's every
};

export const within = (v: unknown, { min = -Infinity, max = Infinity, exclusiveMin = -Infinity }: { min?: number; max?: number; exclusiveMin?: number }) => typeof v === "number" && v >= min && v <= max && v > exclusiveMin;

// The words a refusal gives a lower bound, as "positive" where the bound is that.
const intWord = (b: { min?: number }) => (b.min === 1 ? "a positive integer" : `an integer, ${b.min} or more`);

const numWord = (b: { exclusiveMin?: number }) => (b.exclusiveMin === 0 ? "a positive number" : `a number above ${b.exclusiveMin}`);

export function checksProblem(v: unknown) {
	if (v === undefined) return null;
	if (!isObject(v)) return "checks must be an object with concurrent, scope and timeout";
	const extra = Object.keys(v).filter((k) => !(k in CHECKS));
	return [
		extra.length && `checks has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}: only concurrent, scope and timeout`,
		"concurrent" in v && !(Number.isInteger(v.concurrent) && within(v.concurrent, BOUNDS.concurrent)) && `checks.concurrent ${JSON.stringify(v.concurrent)} must be ${intWord(BOUNDS.concurrent)}`,
		"scope" in v && !(v.scope === "repo" || v.scope === "machine") && `checks.scope ${JSON.stringify(v.scope)} must be repo or machine`,
		"timeout" in v && !(Number.isFinite(v.timeout) && within(v.timeout, BOUNDS.timeout)) && `checks.timeout ${JSON.stringify(v.timeout)} must be ${numWord(BOUNDS.timeout)} of seconds`,
	].filter(Boolean).join("; ") || null;
}

// .roundhouse/config.json, committed. check (required): the command, run with sh -c in a
// worktree, that passes with exit 0. precheck (optional): the check's fast part, which a generator's verify tool runs
// instead (src/publish/verify.ts --pre); the full check still runs at merge.
// worktrees: where sessions' worktrees go, relative to the root.
// shared: root paths (globs allowed), files or folders, symlinked into every worktree. clone: whether new worktrees are
// made by omp worktree add as clones of the main checkout (ignored files such as build folders carried), or plain checkouts.
// lock: a project command with holder/recover/release for a resource one session uses at a time.
// push: whether merge pushes main after publishing. model: omp model selector(s), see resolveModels.
// integration: what a piece of work lands on, "issue" (each issue on main by itself) or "epic" (an issue with children
// is an epic: its descendants integrate into the epic's branch, which publishes to main once, src/publish/plan.ts).
// publish: how it lands, "merge" (merge checks and fast-forwards main itself) or "merge-request" (merge opens a pull
// request and CI is the check); autoMerge: whether that request merges itself once its checks pass (default false: it
// waits for a person to merge it). The three are the project's defaults; an issue may choose otherwise (src/publish/plan.ts).
// holdWhenLocked: whether a locked screen (macOS) holds back new sessions, for repos whose sessions drive an app on screen.
// keepAwake: KEEP_AWAKE's level (false is "off", true "system"), normalized to the level: what the loop's inhibitor
// (inhibitorCommand) and each session's omp (power.sleepPrevention) keep awake.
// budget: { issue?, run? } in USD, see loggedSpend; absent or null means no limit.
// limits: { noProgress?, rounds?, infra? }, positive integers merged over LIMITS.
// notify: a command run with sh -c for every loop notification, the message as $1; null means none.
// route: null (no routing), or { judge, tiers, roles } that picks each session's model, see makeRouter and routeRoles.
// intake: { defaultPriority } (0-4, default 2): the priority intake gives an issue that has none when no judge is set.
// ask: { timeoutSeconds } (default 600): how long a session's omp ask waits for you before it leaves the question on the issue (blocked); 0 skips the ask.
// authors: kata actors, besides you (kata whoami) and roundhouse's own (generator, evaluator, roundhouse), whose new
// issues intake admits; anyone else's is held (blocked, waiting on you), since an issue's text becomes an unattended session's task.
// The user config (userConfigFile) holds the person's settings, USER_KEYS only, for every project; the project file
// wins per top-level key, except limits, budget, model, intake, ask and checks (all objects) merge one level and route
// merges tiers and roles key by key. A project null is the key's built-in default, whether or not the user config sets
// it (precheck: left out). Validation runs on the merged result, each message naming the file(s) its key came from (the
// error's files, which doctor's next step names). The rest (PROJECT_KEYS not in
// USER_KEYS: check, precheck, shared, lock, integration, publish, autoMerge, source, tasks, mcpServers) describe one repo and are refused in the user config.
// checks: { concurrent?, scope?, timeout? } merged over CHECKS (timeout 1200 s unless set), see verifyDir; roundhouse verify
// reads main's committed copy, overlaid on the user config's (committedChecks).
// source: null (off), or { command, every }: the command roundhouse sync (src/issues/sources.ts) runs to list the outside
// tracker's tickets, every (seconds, at least 60, default 300) how often a loop would. Project-only.
// board: { columns, doneDays } merged over BOARD one level (columns replace as a whole): the Board tab's columns, each
// { title, statuses } holding the cards of those work.statuses (STATUSES; a status in one column at most, in none: not on
// the board), and how many days back Done and the Issues tab's closed control reach (0 to 30; 0 removes both).
// tasks: { <name>: { every | at, command | issue, if?, timeout?, worktree? } } (name [a-z0-9-]+): what a running loop runs
// on a schedule (src/loop/tasks.ts, docs/tasks.md): every N seconds (60 or more) or at "HH:MM" local time once a day, the command
// with sh -c, skipped when if exits non-zero, timeout seconds (default 600) before TERM then KILL; headless at main, or
// with worktree true on a branch of its own whose commits roundhouse merge publishes; or issue: { title, body?, priority?
// (0 to 4), labels? }, an issue filed for an agent (no timeout of its own: the default bounds if). Project-only.
// mcpServers: null (every MCP server omp discovers) or the names of the only MCP servers generator and evaluator sessions
// load (mcpProblem). Project-only. It limits MCP discovery, not what a session's shell can run.
export const CONFIG = CONFIG_FILE;

export const USER_KEYS = ["model", "route", "budget", "limits", "notify", "push", "authors", "ask", "intake", "checks", "board", "holdWhenLocked", "keepAwake", "worktrees", "clone"];

// Object keys a project null resets to their built-in default ({} filled in after validation) and that merge one level.
const OBJECT_KEYS = ["limits", "intake", "ask", "checks", "board"];

export const DEFAULTS = Object.freeze({ worktrees: ".worktrees", shared: Object.freeze<string[]>([]), clone: true, lock: null, push: true, integration: "issue", publish: "merge", autoMerge: false, holdWhenLocked: false, keepAwake: "idle", budget: null, notify: null, route: null, authors: Object.freeze<string[]>([]) });

const DEFAULT_VALUES: Obj = DEFAULTS;

const PROJECT_KEYS = [...Object.keys(DEFAULTS), "check", "precheck", "model", "limits", "intake", "ask", "checks", "board", "source", "tasks", "mcpServers"];

// Settings a project file may still hold that are gone, and why: each stops the loop and fails doctor, naming what replaced it.
const REMOVED: Record<string, string> = { caches: "worktrees are cloned by omp worktree add, which carries ignored files such as build folders", busy: "worktrees are cloned from the main checkout by omp worktree add, with nothing to wait for" };

// Settings whose old values are refused, never rewritten: the file is the person's to change (no migration).
const RETIRED: Record<string, string> = { publishMethod: 'a merge request always merges with a merge commit, so main keeps the verified sha: remove it' };

// What each retired publish value is now called.
const RENAMED: Record<string, string> = { local: "merge", pr: "merge-request" };
const renamedKey = (v: unknown): v is string => typeof v === "string" && Object.hasOwn(RENAMED, v);
const renamed = (publish: string) => `publish "${publish}" is no longer a value: use "${RENAMED[publish]}"${publish === "pr" ? ' (a merge request now waits for a person to merge it; add "autoMerge": true to have it merge once its checks pass)' : ""}`;

// Every retired key and value a .roundhouse/config.json's contents hold, as one refusal with the hand edit that fixes them all, or
// null. All at once: roundhouse config validates the whole candidate file, so it refuses each change while another remains.
export function retiredProblem(raw: Obj) {
	const why = [], fix = [];
	for (const k of Object.keys(RETIRED)) if (raw[k] !== undefined) { why.push(`${k} is no longer a setting (${RETIRED[k]})`); fix.push(`delete "${k}"`); }
	if (renamedKey(raw.publish)) { why.push(renamed(raw.publish)); fix.push(`change "publish": "${raw.publish}" to "${RENAMED[raw.publish]}"`); }
	if (!why.length) return null;
	return `${why.join("; ")}. roundhouse config can't repair this file: it validates the whole file, so it refuses each change while a retired value remains. Edit ${CONFIG} by hand (${fix.join(" and ")}, in one edit), commit it to main, then start the loop again; or move it aside, run roundhouse init to write a new one and copy back the settings you keep`;
}

// Why integration/publish/autoMerge (missing: their defaults) are refused, or null: the project's defaults, or one
// issue's choices over them (src/publish/plan.ts resolvePlan). The retired publish values name their new ones (and "pr"
// that a merge request now waits for a person unless autoMerge is true). "merge-request" pushes the branch, so it needs
// push. A file's retired keys and values are retiredProblem's.
export function publishProblem({ integration = "issue", publish = "merge", autoMerge = false, push = true }: { integration?: unknown; publish?: unknown; autoMerge?: unknown; push?: unknown } = {}) {
	if (renamedKey(publish)) return renamed(publish);
	if (publish !== "merge" && publish !== "merge-request") return `publish must be "merge" or "merge-request", got ${JSON.stringify(publish)}`;
	if (integration !== "issue" && integration !== "epic") return `integration must be "issue" or "epic", got ${JSON.stringify(integration)}`;
	if (typeof autoMerge !== "boolean") return `autoMerge must be true or false, got ${JSON.stringify(autoMerge)}`;
	if (publish === "merge-request" && push === false) return 'publish "merge-request" pushes the branch: it needs push true';
	return null;
}

export const userConfigFile = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) => pathsOf(platform).join(userConfigDir(env, platform), "config.json");

export const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function overlay(key: string, u: unknown, p: unknown): unknown {
	if (!isObject(u) || !isObject(p)) return p;
	if (key === "route") return { ...u, ...p, ...(isObject(u.tiers) && isObject(p.tiers) && { tiers: { ...u.tiers, ...p.tiers } }), ...(isObject(u.roles) && isObject(p.roles) && { roles: { ...u.roles, ...p.roles } }) };
	return ["limits", "budget", "model", "intake", "ask", "checks", "board"].includes(key) ? { ...u, ...p } : p;
}

export const loadConfig = (root: string, env?: NodeJS.ProcessEnv) => readConfig(root, env).config;

// A digest of the effective settings, key order aside: a loop records the one it started with (it reads settings once, at
// start), and status compares it with the settings now to say a restart would apply a change.
export const settingsDigest = (config: Config): string => createHash("sha256")
	.update(JSON.stringify(config, (_k, v: unknown) => (isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v)))
	.digest("hex").slice(0, 16);

// A config error naming the files to fix (none: there is no project file to fix).
const configError = (message: string, ...files: string[]) => Object.assign(new Error(message), { files });

// The effective config and where each top-level key came from: user, project or default (a key both files set is project).
export function readConfig(root: string, env: NodeJS.ProcessEnv = process.env) {
	const projectFile = join(root, CONFIG), userFile = userConfigFile(env);
	let raw: unknown;
	try { raw = readJson(projectFile, null); } catch (e) { throw configError(`${projectFile} isn't valid JSON: ${errorMessage(e)}`, projectFile); }
	if (raw === null) throw configError(existsSync(join(root, LEGACY_CONFIG)) ? `${root} still has ${LEGACY_CONFIG}, which ${CONFIG} replaces: stop its loop and sessions, then run roundhouse upgrade (docs/files.md#upgrading)` : `${CONFIG} is missing in ${root}: run roundhouse init`);
	let user: unknown;
	try { user = readJson(userFile, {}); } catch (e) { throw configError(`${userFile} isn't valid JSON: ${errorMessage(e)}`, userFile); }
	return mergeConfig(raw, user, { projectFile, userFile });
}

// The checks for a reader of a .roundhouse/config.json read raw (roundhouse verify reads main's committed copy, status the main
// checkout's): its checks overlaid on the user config's as mergeConfig does, a project null being the built-in default.
// { checks } or { problem }; the merged checks are what's validated, so a user value the project's hides is no problem,
// and the problem names the files as mergeConfig does (file: the project copy's name in it).
export function committedChecks(projectChecks: unknown, env: NodeJS.ProcessEnv = process.env, file = CONFIG): { checks: ChecksConfig } | { problem: string } {
	if (projectChecks === null) return { checks: { ...CHECKS } };
	const userFile = userConfigFile(env);
	let user: unknown;
	try { user = readJson(userFile, {}); } catch (e) { return { problem: `${userFile} isn't valid JSON: ${errorMessage(e)}` }; }
	const u = isObject(user) ? user.checks : undefined;
	const [checks, from] = projectChecks === undefined ? [u, userFile]
		: isObject(u) && isObject(projectChecks) ? [{ ...u, ...projectChecks }, `${file} merged over ${userFile}`]
		: [projectChecks, file];
	const bad = checksProblem(checks);
	return bad ? { problem: `${from}: ${bad}` } : { checks: { ...CHECKS, ...(isObject(checks) ? checks : {}) } };
}

// readConfig on contents already read (roundhouse config validates a candidate file this way before writing it). raw
// null: no project file, so only the user file's keys are validated (roundhouse config --user outside a project).
export function mergeConfig(raw: unknown, user: unknown, { projectFile, userFile }: { projectFile: string; userFile: string }): { config: Config; sources: ConfigSources } {
	const userOnly = raw === null;
	const project = userOnly ? {} : raw;
	if (!isObject(project)) throw configError(`${projectFile} must be a JSON object`, projectFile);
	const removed = Object.keys(project).filter((k) => k in REMOVED);
	if (removed.length) { const it = removed.length > 1 ? "them" : "it"; throw configError(`${projectFile}: ${removed.map((k) => `${k} is no longer a setting (${REMOVED[k]})`).join("; ")}: remove ${it}; "clone" replaces ${it} (true by default; false makes plain checkouts that carry no ignored files)`, projectFile); }
	const retired = retiredProblem(project);
	if (retired) throw configError(`${projectFile}: ${retired}`, projectFile);
	const unknown = Object.keys(project).filter((k) => !PROJECT_KEYS.includes(k));
	if (unknown.length) throw configError(`${projectFile}: ${unknown.join(", ")} ${unknown.length > 1 ? "are not settings" : "is not a setting"}: it takes only ${PROJECT_KEYS.join(", ")}`, projectFile);
	if (!isObject(user)) throw configError(`${userFile} must be a JSON object of ${USER_KEYS.join(", ")}`, userFile);
	const docs: [Obj, string][] = [[project, projectFile], [user, userFile]];
	for (const [doc, file] of docs) if (isObject(doc.route) && "judge" in doc.route) throw configError(`${file}: route.judge moved to model.judge with model.judgeType "systemone"`, file);
	const refused = Object.keys(user).filter((k) => !USER_KEYS.includes(k));
	if (refused.length) throw configError(`${userFile}: ${refused.map((k) => PROJECT_KEYS.includes(k) ? `${k} is project-only` : `${k} is not a setting`).join("; ")}: the user config takes only ${USER_KEYS.join(", ")}; set the rest in each project's ${CONFIG}`, userFile);
	const c: Obj = { ...DEFAULTS, ...user }, from: Record<string, string> = {};
	for (const k of PROJECT_KEYS) from[k] = "default";
	for (const k of Object.keys(user)) from[k] = "user";
	for (const [k, v] of Object.entries(project)) {
		if (v === null) { if (k in DEFAULTS) c[k] = DEFAULT_VALUES[k]; else if (OBJECT_KEYS.includes(k)) c[k] = {}; else if (k !== "precheck") c[k] = null; }
		else c[k] = k in user ? overlay(k, user[k], v) : v;
		from[k] = k in user && v !== null && isObject(user[k]) && isObject(v) && c[k] !== v ? "both" : "project";
	}
	// Absolute on either platform (win32's reading covers /x too: \x, C:\x, C:/x; C:x is drive-relative): the same config is
	// read by clones on any OS.
	const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string" && s && !win32.isAbsolute(s) && !/^[A-Za-z]:/.test(s));
	// A .. entry, under either separator, would link or ignore something outside the repo.
	const escaping = (k: string, list: string[]) => { const e = list.find((s) => s.split(/[\\/]/).includes("..")); return e !== undefined && `${k} entry ${JSON.stringify(e)} must not contain a .. segment`; };
	const checked: [string, string | false | null][] = [
		["check", (typeof c.check !== "string" || !c.check.trim()) && "check must be a command"],
		["precheck", c.precheck !== undefined && (typeof c.precheck !== "string" || !c.precheck.trim()) && "precheck must be a command (or left out)"],
		["worktrees", (typeof c.worktrees !== "string" || !c.worktrees) && "worktrees must be a path"],
		["shared", !strings(c.shared) ? "shared must be a list of relative paths" : escaping("shared", c.shared)],
		["clone", typeof c.clone !== "boolean" && "clone must be true or false"],
		["lock", c.lock !== null && typeof c.lock !== "string" && "lock must be a command or null"],
		["model", modelProblem(c.model)],
		["push", typeof c.push !== "boolean" && "push must be true or false"],
		["publish", typeof c.push === "boolean" && publishProblem(c)],
		["holdWhenLocked", typeof c.holdWhenLocked !== "boolean" && "holdWhenLocked must be true or false"],
		["keepAwake", !(typeof c.keepAwake === "boolean" || oneOf(KEEP_AWAKE, c.keepAwake)) && `keepAwake must be "off", "idle", "display" or "system" (false is "off", true "system"), got ${JSON.stringify(c.keepAwake)}`],
		["budget", budgetProblem(c.budget)],
		["limits", limitsProblem(c.limits)],
		["notify", c.notify !== null && (typeof c.notify !== "string" || !c.notify.trim()) && "notify must be a command or null"],
		["route", routeProblem(c.route, judgeTypeOf(c.model))],
		["authors", !(Array.isArray(c.authors) && c.authors.every((a) => typeof a === "string" && a.trim())) && "authors must be a list of kata actors"],
		["intake", intakeProblem(c.intake)],
		["ask", askProblem(c.ask)],
		["checks", checksProblem(c.checks)],
		["board", boardProblem(c.board)],
		["source", sourceProblem(c.source)],
		["mcpServers", mcpProblem(c.mcpServers)],
		["tasks", tasksProblem(c.tasks)],
	];
	const bad = checked.filter((e): e is [string, string] => Boolean(e[1]) && (!userOnly || USER_KEYS.includes(e[0])));
	if (bad.length) {
		const files: Record<string, string[]> = { user: [userFile], both: [projectFile, userFile] }, byFile = new Map<string, string[]>(), named = new Set<string>();
		for (const [k, why] of bad) {
			const fs = files[from[k] ?? ""] ?? [projectFile], f = fs.join(" merged over ");
			for (const x of fs) named.add(x);
			byFile.set(f, [...(byFile.get(f) ?? []), why]);
		}
		throw configError([...byFile].map(([f, whys]) => `${f}: ${whys.join("; ")}`).join("; "), ...named);
	}
	if (typeof c.keepAwake === "boolean") c.keepAwake = c.keepAwake ? "system" : "off";
	c.limits = { ...LIMITS, ...(isObject(c.limits) ? c.limits : {}) };
	c.intake = { defaultPriority: 2, ...(isObject(c.intake) ? c.intake : {}) };
	c.ask = { timeoutSeconds: 600, ...(isObject(c.ask) ? c.ask : {}) };
	c.checks = { ...CHECKS, ...(isObject(c.checks) ? c.checks : {}) };
	c.board = { ...BOARD, ...(isObject(c.board) ? c.board : {}) };
	if (isObject(c.source)) c.source = { every: 300, ...c.source };
	if (isObject(c.tasks)) c.tasks = Object.fromEntries(Object.entries(c.tasks).map(([n, t]) => [n, { timeout: 600, ...(isObject(t) ? t : {}) }]));
	// Every key was validated above (or defaulted), so c has Config's shape; TS can't follow the validators' checks.
	return { config: c as Config, sources: Object.fromEntries(Object.entries(from).map(([k, s]) => [k, s === "both" ? "project" : s])) as ConfigSources };
}

const selector = (v: unknown) => v == null || (typeof v === "string" && Boolean(v.trim()));

const ROLE_KEYS = ["default", "generator", "evaluator", "judge"];

const PRESET_KEYS = ["generatorPreset", "evaluatorPreset"];

const JUDGE_TYPES = ["llm", "systemone"];

// What the judge is: "llm" (any model, asked through omp -p) unless model.judgeType says "systemone" (a SystemOne model, only served through omp's auth gateway).
export const judgeTypeOf = (model: unknown): string => (isObject(model) && typeof model.judgeType === "string" && model.judgeType) || "llm";

const unknownKeys = (name: string, v: Obj, keys: readonly string[]) => {
	const extra = Object.keys(v).filter((k) => !keys.includes(k));
	return extra.length ? `${name} has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}: only ${keys.slice(0, -1).join(", ")} and ${keys.at(-1)}` : null;
};

function modelProblem(m: unknown) {
	if (selector(m)) return null;
	if (!isObject(m)) return "model must be a non-blank omp model selector, null, or an object with only default, generator, evaluator and judge selectors, generatorPreset and evaluatorPreset omp preset names and a judgeType of llm or systemone";
	return unknownKeys("model", m, [...ROLE_KEYS, "judgeType", ...PRESET_KEYS]) || Object.entries(m).filter(([k, v]) => k === "judgeType" ? !(v == null || oneOf(JUDGE_TYPES, v)) : !selector(v)).map(([k, v]) => k === "judgeType" ? `model.judgeType ${JSON.stringify(v)} is not a judgeType of llm or systemone` : `model.${k} ${JSON.stringify(v)} must be a non-blank omp ${PRESET_KEYS.includes(k) ? "preset name" : "model selector"} or null`).join("; ") || null;
}

function budgetProblem(b: unknown) {
	if (b === null) return null;
	if (!isObject(b)) return `budget must be null or an object with only issue and run, each ${numWord(BOUNDS.budget)} of USD`;
	return unknownKeys("budget", b, ["issue", "run"]) || Object.entries(b).filter(([, v]) => !(v === null || (Number.isFinite(v) && within(v, BOUNDS.budget)))).map(([k, v]) => `budget.${k} ${JSON.stringify(v)} must be ${numWord(BOUNDS.budget)} of USD or null`).join("; ") || null;
}

function limitsProblem(l: unknown) {
	if (l === undefined) return null;
	if (!isObject(l)) return `limits must be an object with only noProgress, rounds and infra, each ${intWord(BOUNDS.limit)}`;
	return unknownKeys("limits", l, Object.keys(LIMITS)) || Object.entries(l).filter(([, v]) => !(Number.isInteger(v) && within(v, BOUNDS.limit))).map(([k, v]) => `limits.${k} ${JSON.stringify(v)} must be ${intWord(BOUNDS.limit)}`).join("; ") || null;
}

function intakeProblem(i: unknown) {
	if (i === undefined) return null;
	if (!isObject(i)) return "intake must be an object with only defaultPriority";
	const extra = Object.keys(i).filter((k) => k !== "defaultPriority");
	if (extra.length) return `intake has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}: only defaultPriority`;
	if (i.defaultPriority !== undefined && !(Number.isInteger(i.defaultPriority) && within(i.defaultPriority, BOUNDS.priority)))
		return `intake.defaultPriority ${JSON.stringify(i.defaultPriority)} must be an integer from ${BOUNDS.priority.min} to ${BOUNDS.priority.max}`;
	return null;
}

function askProblem(a: unknown) {
	if (a === undefined) return null;
	if (!isObject(a) || Object.keys(a).some((k) => k !== "timeoutSeconds")) return "ask must be an object with only timeoutSeconds";
	if (a.timeoutSeconds !== undefined && !(Number.isInteger(a.timeoutSeconds) && within(a.timeoutSeconds, BOUNDS.askTimeout)))
		return `ask.timeoutSeconds ${JSON.stringify(a.timeoutSeconds)} must be a whole number of seconds, ${BOUNDS.askTimeout.min} or more`;
	return null;
}

function sourceProblem(s: unknown) {
	if (s == null) return null;
	if (!isObject(s)) return "source must be null or an object with command and every";
	const extra = Object.keys(s).filter((k) => k !== "command" && k !== "every");
	if (extra.length) return `source has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}: only command and every`;
	if (typeof s.command !== "string" || !s.command.trim()) return "source.command must be a command (sh -c)";
	if (s.every !== undefined && !(Number.isInteger(s.every) && within(s.every, BOUNDS.every))) return `source.every ${JSON.stringify(s.every)} must be a whole number of seconds, ${BOUNDS.every.min} or more`;
	return null;
}

// Why mcpServers is refused, or null. Each name reaches omp twice, as its mcp.allowedServers and as --only-mcp's
// comma-separated list, and omp matches names exactly: so a name is one plain word (no comma or space to split or
// trim), and two names differing only in case are refused as ambiguous. An empty list is refused because omp reads
// mcp.allowedServers [] as no limit at all: every server it discovers.
export const MCP_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export function mcpProblem(v: unknown) {
	if (v == null) return null;
	if (!Array.isArray(v)) return `mcpServers must be a list of MCP server names, or null for every server omp discovers, got ${JSON.stringify(v)}`;
	if (!v.length) return "mcpServers must name at least one MCP server: omp reads an empty list as every server (leave it out, or null, for that)";
	const bad = v.find((n) => typeof n !== "string" || !MCP_NAME.test(n));
	if (bad !== undefined) return `mcpServers entry ${JSON.stringify(bad)} is not an MCP server name: letters, digits, ".", "_" and "-", with no space or comma`;
	const seen = new Map();
	for (const n of v) {
		const was = seen.get(n.toLowerCase());
		if (was !== undefined) return was === n ? `mcpServers names ${JSON.stringify(n)} twice` : `mcpServers names ${JSON.stringify(was)} and ${JSON.stringify(n)}, which differ only in case: ambiguous, name one`;
		seen.set(n.toLowerCase(), n);
	}
	return null;
}

// Why tasks (above) is refused, or null: every problem of every task, each naming its key.
const TASK_NAME = /^[a-z0-9-]+$/, TASK_KEYS = ["every", "at", "command", "issue", "if", "timeout", "worktree"], ISSUE_KEYS = ["title", "body", "priority", "labels"];

function issueProblem(at: string, v: unknown) {
	if (!isObject(v)) return `${at}.issue must be an object with a title, and optionally body, priority and labels`;
	const out = [], extra = Object.keys(v).filter((k) => !ISSUE_KEYS.includes(k));
	if (extra.length) out.push(`${at}.issue has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}: only title, body, priority and labels`);
	if (typeof v.title !== "string" || !v.title.trim()) out.push(`${at}.issue.title must be the issue's title (a non-blank string)`);
	if ("body" in v && typeof v.body !== "string") out.push(`${at}.issue.body must be a string`);
	if ("priority" in v && !(Number.isInteger(v.priority) && within(v.priority, BOUNDS.priority))) out.push(`${at}.issue.priority ${JSON.stringify(v.priority)} must be a whole number from ${BOUNDS.priority.min} to ${BOUNDS.priority.max}`);
	if ("labels" in v && !(Array.isArray(v.labels) && v.labels.every((l) => typeof l === "string" && l.trim()))) out.push(`${at}.issue.labels must be a list of labels (non-blank strings)`);
	return out.join("; ") || null;
}

function tasksProblem(t: unknown) {
	if (t == null) return null;
	if (!isObject(t)) return "tasks must be an object of named tasks, each { every or at, command or issue }";
	const out = [];
	const command = (v: unknown) => typeof v === "string" && Boolean(v.trim());
	for (const [name, x] of Object.entries(t)) {
		const at = `tasks.${name}`;
		if (!TASK_NAME.test(name)) { out.push(`${at}: a task's name must be lowercase letters, digits and -`); continue; }
		if (!isObject(x)) { out.push(`${at} must be an object with every or at, and command or issue`); continue; }
		const extra = Object.keys(x).filter((k) => !TASK_KEYS.includes(k));
		if (extra.length) out.push(`${at} has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}: only every, at, command, issue, if, timeout and worktree`);
		if (("every" in x) === ("at" in x)) out.push(`${at} needs exactly one trigger, every or at`);
		if ("every" in x && !(Number.isInteger(x.every) && within(x.every, BOUNDS.every))) out.push(`${at}.every ${JSON.stringify(x.every)} must be a whole number of seconds, ${BOUNDS.every.min} or more`);
		if ("at" in x && !(typeof x.at === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(x.at))) out.push(`${at}.at ${JSON.stringify(x.at)} must be "HH:MM", 24-hour local time`);
		if ("command" in x && "issue" in x) out.push(`${at} has both command and issue: exactly one action`);
		else if (!("command" in x) && !("issue" in x)) out.push(`${at} needs exactly one action: command or issue`);
		if ("command" in x && !command(x.command)) out.push(`${at}.command must be a command (sh -c)`);
		if ("issue" in x) {
			const why = issueProblem(at, x.issue);
			if (why) out.push(why);
			for (const k of ["timeout", "worktree"]) if (k in x) out.push(`${at}.${k} can't be set beside issue: an issue is filed, nothing runs for it`);
		}
		if ("if" in x && !command(x.if)) out.push(`${at}.if must be a command (sh -c)`);
		if ("timeout" in x && !("issue" in x) && !(Number.isFinite(x.timeout) && within(x.timeout, BOUNDS.timeout))) out.push(`${at}.timeout ${JSON.stringify(x.timeout)} must be ${numWord(BOUNDS.timeout)} of seconds`);
		if ("worktree" in x && !("issue" in x) && typeof x.worktree !== "boolean") out.push(`${at}.worktree ${JSON.stringify(x.worktree)} must be true or false`);
	}
	return out.join("; ") || null;
}

// The board's default: a column per status, titled as the status, and Done for 3 days (see board above).
export const BOARD = Object.freeze({ columns: Object.freeze(STATUSES.map((s) => Object.freeze({ title: s[0].toUpperCase() + s.slice(1), statuses: Object.freeze([s]) }))), doneDays: 3 });

function boardProblem(b: unknown) {
	if (b === undefined) return null;
	if (!isObject(b)) return "board must be an object with only columns and doneDays";
	const out = [], extra = Object.keys(b).filter((k) => k !== "columns" && k !== "doneDays");
	if (extra.length) out.push(`board has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}: only columns and doneDays`);
	if (b.doneDays !== undefined && !(Number.isInteger(b.doneDays) && within(b.doneDays, BOUNDS.doneDays))) out.push(`board.doneDays ${JSON.stringify(b.doneDays)} must be a whole number of days from ${BOUNDS.doneDays.min} to ${BOUNDS.doneDays.max}`);
	const cols = b.columns;
	if (cols !== undefined) {
		if (!Array.isArray(cols) || !cols.length) out.push("board.columns must be a non-empty list of { title, statuses }");
		else {
			const seen = new Map();
			cols.forEach((c, n) => {
				const at = `board.columns[${n}]`;
				if (!isObject(c)) return out.push(`${at} must be an object with a title and statuses`);
				if (typeof c.title !== "string" || !c.title.trim()) out.push(`${at} needs a title (a non-blank string)`);
				if (!Array.isArray(c.statuses) || !c.statuses.length) return out.push(`${at}${typeof c.title === "string" && c.title.trim() ? ` (${c.title})` : ""} needs statuses: a non-empty list of ${STATUSES.join(", ")}`);
				for (const s of c.statuses) {
					if (!oneOf(STATUSES, s)) out.push(`${at} has unknown status ${JSON.stringify(s)}: only ${STATUSES.join(", ")}`);
					else if (seen.has(s)) out.push(`board.columns lists status ${s} more than once: a status belongs to one column`);
					else seen.set(s, n);
				}
			});
		}
	}
	return out.join("; ") || null;
}

// route.roles as { generator, evaluator }, each "auto" (the judge picks) or the tier it is pinned to.
export const routeRoles = (r: unknown): { generator: string; evaluator: string } => { const v = (isObject(r) ? r.roles : undefined) ?? "auto"; return typeof v === "string" ? { generator: v, evaluator: v } : { generator: "auto", evaluator: "auto", ...(isObject(v) ? v : {}) }; };

// model.judge with model.judgeType "systemone" is any omp selector for a SystemOne judge model (typesafe/jev-1.14.0, openrouter/typesafe/jev-1.14,
// @judge, a comma list): it goes to omp's gateway as the request's model, and omp resolves it (makeGateway).
export const TIERS = ["light", "standard", "heavy"];

function routeProblem(r: unknown, judgeType: string) {
	if (r === null) return null;
	if (!isObject(r)) return "route must be null or an object with tiers, roles and subagents";
	const extra = Object.keys(r).filter((k) => !["tiers", "roles", "subagents"].includes(k));
	if (extra.length) return `route has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}: only tiers, roles and subagents`;
	if (r.subagents !== undefined && !oneOf(TIERS, r.subagents)) return `route.subagents ${JSON.stringify(r.subagents)} must be ${TIERS.join(", ")}`;
	const choices = ["auto", ...TIERS];
	const v = r.roles;
	if (v !== undefined) {
		const why = `must be ${choices.join(", ")}`;
		if (typeof v === "string") { if (!choices.includes(v)) return `route.roles ${JSON.stringify(v)} ${why}`; }
		else if (!v || typeof v !== "object" || Array.isArray(v)) return "route.roles must be a string or { generator, evaluator }";
		else {
			const unknown = Object.keys(v).filter((k) => k !== "generator" && k !== "evaluator");
			if (unknown.length) return `route.roles has unknown key${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")}: only generator and evaluator`;
			const bad = Object.entries(v).find(([, t]) => !oneOf(choices, t));
			if (bad) return `route.roles.${bad[0]} ${JSON.stringify(bad[1])} ${why}`;
		}
	}
	const t = r.tiers;
	if (!isObject(t) || Object.keys(t).length !== TIERS.length || !TIERS.every((k) => { const s = t[k]; return typeof s === "string" && s.trim(); }))
		return "route.tiers must have exactly light, standard and heavy, each a non-blank omp model selector";
	if (judgeType !== "systemone" && !Object.values(routeRoles(r)).every((t) => t !== "auto"))
		return 'route.roles with a role on "auto" needs a SystemOne judge: set model.judgeType to "systemone" (and model.judge), or pin both roles to a tier';
	return null;
}
