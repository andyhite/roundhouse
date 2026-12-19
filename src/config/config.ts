// roundhouse config [--user] [--json]: every setting the scope takes, one row per leaf (limits.rounds, route.tiers.light):
//   its schema (type, enum or range, default, a doc line, whether the user config takes it), the user file's value, the
//   project file's value, the effective value and where it came from (user, project or default, as status --json's
//   config.sources but per leaf: a leaf a replacing file leaves out reads default). The project scope (the default)
//   needs a repo and reads its main checkout's .roundhouse/config.json, as status does; --user reads the user config alone.
// roundhouse config set (--user | --project) <key> <json-value> and unset (--user | --project) <key>: dotted keys reach
//   leaves. The candidate files are merged and validated as the loop does at startup (mergeConfig in src/config/load.ts) before
//   anything is written; a refusal prints the loop's own message and changes nothing (exit 1).
//   --user writes the user config through a temp file and a rename, key order kept, 2-space JSON.
//   Every set and unset reads, checks and writes under config.lock beside the user config (waited for up to 10 s), so two
//   writes at once, to the user config or a task draft, apply one after the other and neither loses the other's change.
//   With neither lockf nor flock on PATH (powershell on Windows) a write is refused before it reads anything, exit 1, nothing
//   changed; reads (config, view, doctor) need no lock.
//   --project changes main's committed .roundhouse/config.json (verify, merge and the main check read that copy): one commit
//   built on main's tree (approve.ts commitToMain), main fast-forwarded where it is checked out or the ref moved by
//   compare-and-swap; a main checkout with local changes to .roundhouse/config.json is refused, and so is a write when
//   main moved since its config was read (approve, merge, a commit): nothing changed, the newer commit kept. Not pushed: the next
//   roundhouse merge pushes main. Unset of a project key falls back to the user value or the default; a project null
//   is the built-in default, whatever the user config sets.
//   Writes are the human's: under ROUNDHOUSE_MANAGED=1 they refuse before reading anything (bashRefusal in src/integrations/session-guard.ts refuses
//   them typed). Changes apply at the next loop start.
// roundhouse config view [--json] [--names JSON] [<dir>...]: the block's settings page (settingsView, src/config/settings.ts)
//   for the user config and each dir's project, as JSON (--json changes nothing); a dir whose config can't be read is a
//   disabled page saying why. With no dir, cwd's project when cwd is in one that is set up. --names is the block's
//   display names ({ [dir]: name }, as tower's): a page is titled by its dir's, which its Name row holds.
// A route.* leaf write that leaves the route incomplete (routeProblem in src/config/load.ts: every tier) is refused with the
//   one-step write's shape, since no leaf can be first.
// set --text <key> <text>: the value is what a settings field holds, read by the key's schema (fromText) instead of JSON.
// set --new <key> <value>: refused when the key is set already (for tasks.<name>, when a task or draft of that name exists).
// --checkout <uuid> (any verb; the terminal Settings page passes its project's id): refused (exit 1, nothing read or
//   changed) unless the checkout cwd is in holds that identity now (notProject in src/runtime/project-state.ts).
// --rev <rev> (set and unset; the terminal Settings page passes the rev of the row it reviewed): refused (exit 1, nothing
//   written, the value now named) unless what the write is bound to still has that rev (revOf): a route.* key the whole
//   route, a tasks.<name>… key the whole task (main's, else its draft), any other key itself, in the scope's own file.
//   config --json's keys and tasks, and config view's rows, carry it as `rev`.
// Tasks (project-only): every task main's file holds, and every draft, has a row per leaf (TASK_SCHEMA:
//   tasks.<name>.every … .issue.labels), and the project report's `tasks` says of each { name, task (as the file or draft
//   holds it), draft, line (its last run and next due, as status words them), running (a run holds it now), wait (ms a
//   Run now may take) }. A write to a task main lacks is a draft (the state dir's task-drafts.json, this clone's) while
//   the task lacks a trigger or an action, so it can be built a leaf at a time; any other problem is refused, as two
//   triggers or two actions are. The write that completes it commits it to main and drops the draft. unset tasks.<name>
//   removes the task, or its draft. A write to a task main holds must leave it valid.
// main(deps) as src/issues/reply.ts's: argv as after `roundhouse`, commands through run, returns the exit code (0 done, 1
// refused or failed, 2 usage).
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { commitToMain, mainWorktree } from "../publish/approve.ts";
import type { CommandOptions, RunCommand } from "../runtime/command.ts";
import { runCommand } from "../runtime/command.ts";
import { BOARD, BOUNDS, CHECKS, CONFIG, DEFAULTS, errorMessage, isObject, LIMITS, mergeConfig, TIERS, USER_KEYS, userConfigFile } from "./load.ts";
import type { Config, ConfigSources } from "./load.ts";
import { atomicWrite, readJson, readJsonSafe } from "../runtime/files.ts";
import { lockOwner, ownerAlive } from "../runtime/owner-lock.ts";
import { checkoutOf, isUuid, notProject, projectState, requireState } from "../runtime/project-state.ts";
import type { Flock } from "../runtime/project-state.ts";
import { fileLock } from "../runtime/file-lock.ts";
import { pidAlive } from "../runtime/process.ts";
import { settingsView } from "./settings.ts";
import type { ProjectPage } from "./settings.ts";
import { nextDue, taskRecord, taskWhen } from "../loop/tasks.ts";

type Obj = Record<string, unknown>;
type Alive = (pid: unknown) => boolean;
// One setting's schema (see SCHEMA): user says whether the user config takes it; enum/min/max/exclusiveMin bound it.
type Leaf = { label: string; type: string; default: unknown; doc: string; enum?: readonly string[]; optionLabels?: Partial<Record<string, string>>; min?: number; max?: number; exclusiveMin?: number; optional?: boolean; user: boolean };
export type SchemaKey = Leaf & { key: string };
export type TaskLeaf = Leaf & { leaf: string };
// A row of the report (see reportKeys): its schema, what each file sets, the effective value and where it comes from.
// rev: what a write with --rev must find (see the header), from the scope's file (a task key's: the task's).
export type ReportKey = SchemaKey & { task?: string; draft?: boolean; userValue?: unknown; projectValue?: unknown; value: unknown; source: string; rev: string };
export type TaskReport = { name: string; task: unknown; draft: boolean; line: string | null; running: boolean; wait: number; rev: string };
// What `config --json` prints (see report).
export type ConfigReport = { scope: "user" | "project"; userFile: string; projectFile: string | null; running: boolean; sources?: ConfigSources; keys: ReportKey[]; tasks?: TaskReport[] };
// flock: how config.lock is asked for (fileLock by default; a test grants it in-process); sleep(ms) between asks.
export type ConfigDeps = { argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; alive?: Alive; stdout?: (text: string) => void; stderr?: (text: string) => void; flock?: Flock; sleep?: (ms: number) => Promise<void> };
// Where a config is read from: cwd, the environment, the command runner and the pid check.
type WhereDeps = { cwd: string; env: NodeJS.ProcessEnv; run: RunCommand; alive?: Alive };

const usage = "usage: roundhouse config [--user] [--json] | roundhouse config view [--json] [--names JSON] [<dir>...] | roundhouse config set [--user | --project] [--text] [--new] <key> <value> | roundhouse config unset [--user | --project] <key> (each takes --checkout <uuid>; set and unset take --rev <rev>)";
// A refusal: its text for stderr, its exit code, and why ("unset" for a project with no .roundhouse/config.json).
function fail(text: string, code = 1, why: string | null = null): never { throw Object.assign(new Error(text), { code, why }); }
const ROUTE_TIERS = ["auto", ...TIERS];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const TIER_NAMES = Object.fromEntries(TIERS.map((t) => [t, cap(t)]));
const TIER_LABELS = { auto: "Auto (the judge picks)", ...TIER_NAMES };

// Every leaf: key, type, default, label (the settings row's name: sentence case, a few words), doc, and enum or min/max
// (inclusive) or exclusiveMin (the value must be above it), as the loop's validation accepts, where the value is bounded.
// An enum's optionLabels name the values that aren't readable as they are; the value written
// stays the raw one.
export const SCHEMA: SchemaKey[] = [
	{ key: "check", label: "Check command", type: "string", default: null, doc: "Command (sh -c) that passes with exit 0; required." },
	{ key: "precheck", label: "Precheck command", type: "string", default: null, doc: "The check's fast part, run by a generator's verify tool; the full check runs at merge." },
	{ key: "worktrees", label: "Worktrees folder", type: "string", default: DEFAULTS.worktrees, doc: "Where session worktrees go, relative to the repo root." },
	{ key: "shared", label: "Shared paths", type: "string[]", default: DEFAULTS.shared, doc: "Main-checkout paths (globs) symlinked into every worktree." },
	{ key: "clone", label: "Clone worktrees", type: "boolean", default: DEFAULTS.clone, doc: "New worktrees are clones of the main checkout (omp worktree add), ignored files carried; false: plain checkouts." },
	{ key: "lock", label: "Resource lock", type: "string|null", default: null, doc: "Executable guarding a resource one session uses at a time." },
	{ key: "push", label: "Push main after publishing", type: "boolean", default: DEFAULTS.push, doc: "Push main after publishing." },
	{ key: "integration", label: "Integration", type: "enum", enum: ["issue", "epic"], default: DEFAULTS.integration, doc: "What an issue that doesn't choose lands on: issue (each issue on main by itself) or epic (an issue with children integrates them on its own branch, which publishes once)." },
	{ key: "publish", label: "Publish method", type: "enum", enum: ["merge", "merge-request"], optionLabels: { merge: "Merge to main", "merge-request": "Merge request" }, default: DEFAULTS.publish, doc: "How roundhouse merge publishes an issue that doesn't choose: the check, then main fast-forwarded; or a merge request (pull request) CI checks." },
	{ key: "autoMerge", label: "Merge requests merge themselves", type: "boolean", default: DEFAULTS.autoMerge, doc: "A merge request merges once its checks pass; off: it waits for a person to approve and merge it." },
	{ key: "holdWhenLocked", label: "Hold while screen is locked", type: "boolean", default: DEFAULTS.holdWhenLocked, doc: "Hold new sessions while the screen is locked (macOS and Linux)." },
	{ key: "keepAwake", label: "Keep awake", type: "enum", enum: ["off", "idle", "display", "system"], optionLabels: { off: "Off", idle: "No idle sleep", display: "Display on too", system: "No sleep at all" }, default: DEFAULTS.keepAwake, doc: "What a running loop and its sessions keep awake: off, idle, display or system." },
	...["default", "generator", "evaluator", "judge"].map((r) => ({ key: `model.${r}`, label: `${cap(r)} model`, type: "string|null", default: r === "judge" ? "@smol" : null, doc: `omp model selector for ${r === "default" ? "generator and evaluator sessions" : r === "judge" ? "the judge's yes/no checks, and the routing tiers and intake with the systemone type" : `${r} sessions`}.` })),
	...["generator", "evaluator"].map((r) => ({ key: `model.${r}Preset`, label: `${cap(r)} preset`, type: "string|null", default: null, doc: `omp model preset (modelPresets) ${r} sessions start on, beside their model; not set: omp's default preset.` })),
	{ key: "model.judgeType", label: "Judge type", type: "enum", enum: ["llm", "systemone"], optionLabels: { llm: "LLM", systemone: "SystemOne" }, default: "llm", doc: "What kind of model the judge is: an LLM (any model), or a SystemOne judge model such as typesafe/jev-latest, which also picks routing tiers and judges intake." },
	{ key: "budget.issue", label: "Budget per issue", type: "number|null", ...BOUNDS.budget, default: null, doc: "USD an issue's sessions may spend before it stops being launched." },
	{ key: "budget.run", label: "Budget per run", type: "number|null", ...BOUNDS.budget, default: null, doc: "USD a run may spend before the loop drains." },
	{ key: "limits.noProgress", label: "No-progress sessions", type: "integer", ...BOUNDS.limit, default: LIMITS.noProgress, doc: "Sessions in a row that may leave an issue unchanged." },
	{ key: "limits.rounds", label: "Review rounds", type: "integer", ...BOUNDS.limit, default: LIMITS.rounds, doc: "Evaluations in a row that may send an issue back." },
	{ key: "limits.infra", label: "Infrastructure failures", type: "integer", ...BOUNDS.limit, default: LIMITS.infra, doc: "Crashed sessions or Tern failures in a row that drain the loop." },
	{ key: "notify", label: "Notification command", type: "string|null", default: null, doc: "Command (sh -c) run for every loop notification, the message as $1." },
	...TIERS.map((t) => ({ key: `route.tiers.${t}`, label: `${cap(t)} tier model`, type: "string", default: null, doc: `omp selector for ${t} issues.` })),
	...["generator", "evaluator"].map((r) => ({ key: `route.roles.${r}`, label: `${cap(r)} tier`, type: "enum", enum: ROUTE_TIERS, optionLabels: TIER_LABELS, default: "auto", doc: `The ${r}'s tier: auto (the judge picks) or one pinned.` })),
	{ key: "route.subagents", label: "Subagent tier", type: "enum", enum: TIERS, optionLabels: TIER_NAMES, default: null, doc: "The tier every subagent of a routed session runs on." },
	{ key: "authors", label: "Trusted authors", type: "string[]", default: DEFAULTS.authors, doc: "Kata actors, besides you and roundhouse's own, whose new issues intake admits." },
	{ key: "intake.defaultPriority", label: "Default priority", type: "integer", ...BOUNDS.priority, default: 2, doc: "Priority intake gives an issue that has none when no judge is set." },
	{ key: "ask.timeoutSeconds", label: "Question timeout", type: "integer", ...BOUNDS.askTimeout, default: 600, doc: "Seconds a session's question waits for you before it's left on the issue (blocked, waiting on you); 0 skips the ask." },
	{ key: "checks.concurrent", label: "Concurrent checks", type: "integer", ...BOUNDS.concurrent, default: CHECKS.concurrent, doc: "How many checks roundhouse verify runs at once." },
	{ key: "checks.scope", label: "Check slot scope", type: "enum", enum: ["repo", "machine"], optionLabels: { repo: "This repo", machine: "This machine" }, default: CHECKS.scope, doc: "Share the check slots within this repo or across the machine." },
	{ key: "checks.timeout", label: "Check timeout", type: "number", ...BOUNDS.timeout, default: CHECKS.timeout, doc: "Seconds one run of the check may take." },
	{ key: "board.columns", label: "Board columns", type: "json", default: BOARD.columns, doc: 'The Board tab\'s columns, in order: a JSON list of { "title": "<text>", "statuses": ["<status>", …] }; a status in no column is not on the board.' },
	{ key: "board.doneDays", label: "Done window", type: "integer", ...BOUNDS.doneDays, default: BOARD.doneDays, doc: "Days back the Board's Done column and the Issues tab's closed control reach; 0 removes both." },
	{ key: "source.command", label: "Tracker command", type: "string", default: null, doc: "Command (sh -c) printing the outside tracker's tickets as JSON, which roundhouse sync mirrors into kata." },
	{ key: "source.every", label: "Sync interval", type: "integer", ...BOUNDS.every, default: 300, doc: "Seconds between a running loop's syncs of the tracker, 60 or more." },
	{ key: "mcpServers", label: "Allowed servers", type: "string[]|null", default: null, doc: "The only MCP servers generator and evaluator sessions and their subagents load (omp 19.4.3 or newer); not set: every server omp discovers. Limits MCP discovery, not what a session's shell can reach." },
].map((s) => ({ ...s, user: USER_KEYS.includes(s.key.split(".")[0]) }));

// A task's leaves (tasksProblem in src/config/load.ts), each row's key tasks.<name>.<leaf>. optional: a blank field unsets it.
export const TASK_SCHEMA: TaskLeaf[] = [
	{ leaf: "every", label: "Every", type: "integer", ...BOUNDS.every, default: null, doc: "Seconds between runs, 60 or more (the trigger, or Daily at)." },
	{ leaf: "at", label: "Daily at", type: "string", default: null, doc: 'Local time it runs once a day, "HH:MM" (the trigger, or Every).' },
	{ leaf: "if", label: "Only if", type: "string", optional: true, default: null, doc: "Command (sh -c) that must exit 0 for a run to go ahead; otherwise the run is skipped." },
	{ leaf: "command", label: "Command", type: "string", default: null, doc: "Command (sh -c) the task runs (the action, or an issue)." },
	{ leaf: "worktree", label: "Worktree", type: "boolean", optional: true, default: false, doc: "Run on a branch of its own whose commits roundhouse merge publishes; off: headless at main." },
	{ leaf: "timeout", label: "Timeout", type: "number", optional: true, ...BOUNDS.timeout, default: 600, doc: "Seconds the command may run before it is stopped." },
	{ leaf: "issue.title", label: "Issue title", type: "string", default: null, doc: "Title of the issue it files for an agent (the action, or a command)." },
	{ leaf: "issue.body", label: "Issue body", type: "string", optional: true, default: null, doc: "The issue's body." },
	{ leaf: "issue.priority", label: "Issue priority", type: "integer", optional: true, ...BOUNDS.priority, default: null, doc: "0 to 4; unset, intake gives it one." },
	{ leaf: "issue.labels", label: "Issue labels", type: "string[]", optional: true, default: [], doc: "Labels the issue gets." },
].map((s) => ({ ...s, user: false }));
// A key's schema: SCHEMA's, or a task leaf's with its key; undefined for neither.
export function schemaOf(key: string): (Leaf & { key: string; task?: string }) | undefined {
	const m = /^tasks\.([^.]+)\.(.+)$/.exec(key), t = m && TASK_SCHEMA.find((s) => s.leaf === m[2]);
	return m && t ? { ...t, key, task: m[1] } : SCHEMA.find((s) => s.key === key);
}
const draftsFile = (state: string) => join(state, "task-drafts.json");
const readDrafts = (state: string | null): Obj => { const d = state ? readJsonSafe(draftsFile(state), {}) : {}; return isObject(d) ? d : {}; };

// A string where an object is expected stands for one: model "x" is { default: "x" }, route.roles "heavy" both roles'.
const expand = (prefix: string, v: unknown) => typeof v !== "string" ? v : prefix === "model" ? { default: v } : prefix === "route.roles" ? { generator: v, evaluator: v } : v;
// The value at path, undefined when unset; null when an ancestor is null (a project null is the built-in default).
export function leaf(obj: unknown, path: string[]): unknown {
	let v = obj;
	for (const [i, k] of path.entries()) {
		v = expand(path.slice(0, i).join("."), v);
		if (v === null && i > 0) return null;
		if (!isObject(v) || !(k in v)) return undefined;
		v = v[k];
	}
	return v;
}
// What a write to path is bound to (--rev): a route leaf the whole route, a task's leaf the whole task, else the key.
const boundPath = (path: string[]) => (path[0] === "route" ? ["route"] : path[0] === "tasks" ? path.slice(0, 2) : path);
// A bound value's revision; an unset one has its own.
export const revOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v === undefined ? [] : [v])).digest("hex").slice(0, 16);
// Where a leaf's effective value comes from, under readConfig's overlay: the project file replaces a key, except at
// these objects, which merge entry by entry when both files hold objects.
const MERGES = new Set(["limits", "budget", "model", "intake", "ask", "checks", "board", "route", "route.tiers", "route.roles"]);
export function sourceOf(path: string[], user: unknown, project: unknown): "user" | "project" | "default" {
	const raw = (o: unknown, pre: string[]) => pre.reduce<unknown>((v, k) => (isObject(v) ? v[k] : undefined), o);
	for (let i = 1; i <= path.length; i++) {
		const pre = path.slice(0, i), pv = raw(project, pre);
		if (pv === undefined) return leaf(user, path) !== undefined ? "user" : "default";
		if (i === path.length) return "project";
		if (!(MERGES.has(pre.join(".")) && isObject(pv) && isObject(raw(user, pre)))) return leaf(project, path) === undefined ? "default" : "project";
	}
	return "default"; // only an empty path gets here, and no key is empty
}
// obj with path set to value (or removed, value undefined), as a copy; emptied objects on the way are removed too.
export function edited(obj: unknown, path: string[], value: unknown): Obj {
	const set = (o: unknown, i: number): Obj => {
		const k = path[i], cur = isObject(o) ? { ...o } : {};
		if (i === path.length - 1) { if (value === undefined) delete cur[k]; else cur[k] = value; return cur; }
		const below = expand(path.slice(0, i + 1).join("."), cur[k]);
		if (value === undefined && !isObject(below)) return cur;
		const next = set(below, i + 1);
		if (value === undefined && !Object.keys(next).length) delete cur[k]; else cur[k] = next;
		return cur;
	};
	return set(obj, 0);
}

// The value a settings field's text stands for, by the key's schema: a list is comma-separated, a number parsed, a
// blank nullable value null, a blank optional task leaf undefined (unset); anything else as typed, for the loop's
// validation to judge.
export function fromText(key: string, text: string): unknown {
	const s = schemaOf(key);
	if (!s) fail(`${key} is not a setting. Nothing changed.`);
	const t = text.trim(), nullable = s.type.endsWith("|null") || (s.type === "enum" && s.default === null);
	if (t === "" && s.optional) return undefined;
	if (t === "" && nullable) return null;
	if (s.type.startsWith("string[]")) return t.split(",").map((x) => x.trim()).filter(Boolean);
	if (s.type === "boolean") return t === "true" ? true : t === "false" ? false : fail(`${key} must be true or false. Nothing changed.`);
	if (s.type === "json") try { return JSON.parse(t); } catch { fail(`${key} must be JSON, got ${JSON.stringify(text)}. Nothing changed.`); }
	if (/^(number|integer)/.test(s.type)) return t !== "" && Number.isFinite(Number(t)) ? Number(t) : fail(`${key} must be a number, got ${JSON.stringify(text)}. Nothing changed.`);
	return s.type === "enum" ? t : text;
}

// Where cwd's config lives and what both files hold; refusals throw (fail).
async function where({ cwd, env, run, alive }: WhereDeps) {
	const userFile = userConfigFile(env);
	const readFile = (file: string, fallback: unknown): unknown => { try { return readJson(file, fallback); } catch (e) { return fail(`${file} isn't valid JSON: ${errorMessage(e)}. Nothing changed.`); } };
	const user = readFile(userFile, {});
	const checkout = await checkoutOf(run, cwd, env);
	const common = checkout?.common ?? null, root = checkout?.root ?? null, projectFile = root ? join(root, CONFIG) : null;
	// A read: with no usable state there are no drafts, task records or loop (nothing is made); a draft write asks requireState.
	const found = checkout ? await projectState(checkout, { env }) : null, state = found?.ok ? found.dir : null;
	const running = state !== null && ownerAlive(lockOwner(join(state, "loop.lock")), alive);
	const merge = (raw: unknown, u: unknown) => { try { return mergeConfig(raw, u, { projectFile: projectFile ?? CONFIG, userFile }); } catch (e) { return fail(`${errorMessage(e)}. Nothing changed.`); } };
	return { userFile, readFile, user, common, state, root, projectFile, running, merge };
}

// A report's keys: each SCHEMA key (only the user's for the user scope) with what each file sets and the merged value;
// for a project, then each task's leaves (TASK_SCHEMA): main's file's tasks, then the drafts main lacks (draft: true).
export function reportKeys(user: unknown, project: unknown, config: Config, userScope: boolean, drafts: Obj = {}): ReportKey[] {
	const keys: ReportKey[] = SCHEMA.filter((s) => !userScope || s.user).map((s) => {
		const path = s.key.split("."), v = leaf(config, path);
		return { ...s, userValue: s.user ? leaf(user, path) : undefined, projectValue: userScope ? undefined : leaf(project, path), value: v === undefined ? s.default : v, source: sourceOf(path, user, project), rev: revOf(leaf(userScope ? user : project, boundPath(path))) };
	});
	if (userScope) return keys;
	for (const { name, task, draft } of tasksOf(project, drafts)) for (const s of TASK_SCHEMA) {
		const v = leaf(task, s.leaf.split("."));
		keys.push({ ...s, key: `tasks.${name}.${s.leaf}`, task: name, ...(draft && { draft }), projectValue: v, value: v ?? leaf(config.tasks?.[name], s.leaf.split(".")) ?? s.default, source: v === undefined ? "default" : "project", rev: revOf(task) });
	}
	return keys;
}
// The project file's tasks, then the drafts it lacks: [{ name, task, draft }].
const tasksOf = (project: unknown, drafts: Obj): { name: string; task: unknown; draft: boolean }[] => {
	const main = isObject(project) && isObject(project.tasks) ? project.tasks : {};
	return [...Object.entries(main).map(([name, task]) => ({ name, task, draft: false })), ...Object.entries(drafts).filter(([n]) => !(n in main)).map(([name, task]) => ({ name, task, draft: true }))];
};
// The project report's tasks (see the header): records from statusDir (the state dir; null: none yet), now in ms, alive(pid).
export function reportTasks(project: unknown, drafts: Obj, config: Config, statusDir: string | null, now: number, alive: Alive = pidAlive): TaskReport[] {
	return tasksOf(project, drafts).map(({ name, task, draft }) => {
		const t = (!draft && config.tasks?.[name]) || task, rec = statusDir ? taskRecord(statusDir, name) : null;
		const tt = isObject(t) ? t : {}, started = isObject(rec) ? rec.started : undefined, holder = isObject(rec) && isObject(rec.running) ? rec.running : null;
		const timing = { every: typeof tt.every === "number" ? tt.every : undefined, at: typeof tt.at === "string" ? tt.at : undefined };
		const line = draft ? null : taskWhen({ last: started == null ? null : rec, next: nextDue(timing, rec, now) }, now);
		return { name, task, draft, line, running: Boolean(holder && alive(holder.pid)), wait: ((Number(tt.timeout) || 600) + (tt.worktree ? config.checks.timeout : 0) + 60) * 1000, rev: revOf(task) };
	});
}

// What `config --json` prints for cwd: the user scope alone, or cwd's project over it.
async function report(deps: WhereDeps, userScope: boolean): Promise<ConfigReport> {
	const { userFile, readFile, user, common, state, root, projectFile, running, merge } = await where(deps);
	if (!userScope && !common) fail("roundhouse config: not in a git repository; roundhouse config --user reads the user config alone.");
	const project = userScope || !projectFile ? null : readFile(projectFile, null);
	if (!userScope && project === null) fail(`${CONFIG} is missing in ${root}: run roundhouse init, or roundhouse config --user for the user config alone.`, 1, "unset");
	const { config, sources } = merge(project, user);
	const drafts = userScope ? {} : readDrafts(state);
	const keys = reportKeys(user, project, config, userScope, drafts);
	const tasks = userScope || !common ? undefined : reportTasks(project, drafts, config, state, Number(deps.env.ROUNDHOUSE_NOW) || Date.now(), deps.alive);
	return { scope: userScope ? "user" : "project", userFile, projectFile: userScope ? null : projectFile, running, sources: userScope ? undefined : sources, keys, tasks };
}

export async function main({ argv: given0, cwd = process.cwd(), env = process.env, run = runCommand, alive = pidAlive, stdout = console.log, stderr = console.error, flock, sleep = Bun.sleep }: ConfigDeps): Promise<number> {
	const must = async (cmd: string[], opts: CommandOptions = {}): Promise<string> => {
		const r = await run(cmd, { cwd, env, ...opts });
		if (r.code) fail(`${cmd.slice(0, 3).join(" ")}: ${r.err || r.out || `status ${r.code}`}`);
		return r.out;
	};
	let tmp: string | null = null, unlock: (() => void) | null = null;
	try {
		// --checkout <uuid> and --rev <rev>: taken out wherever they stand, checked below once the managed-session refusal has had its say
		const flag = (name: string) => { const i = given0.indexOf(name); return i > 0 ? i : null; };
		const ci = flag("--checkout"), ri = flag("--rev"), bound = ci ? given0[ci + 1] : null, rev = ri ? given0[ri + 1] ?? "" : null;
		if (ci && !isUuid(bound)) fail(usage, 2);
		const cut = [ci, ri].flatMap((i) => (i ? [i, i + 1] : []));
		const argv = given0.filter((_, i) => !cut.includes(i));
		const [, verb, ...given] = argv;
		const write = verb === "set" || verb === "unset";
		if (rev !== null && (!write || !/^[0-9a-f]{16}$/.test(rev))) fail(usage, 2);
		// A project-only key (tasks.<name>… or a schema key the user config doesn't take) may leave out --project.
		const at = given.find((a) => !a.startsWith("--"));
		const args = write && !["--user", "--project"].includes(given[0]) && at && (at.startsWith("tasks.") || schemaOf(at)?.user === false) ? ["--project", ...given] : given;
		const flags: string[] = [];
		let i = 1;
		while (write && ["--text", "--new"].includes(args[i])) flags.push(args[i++]);
		const text = flags.includes("--text"), fresh = flags.includes("--new");
		const rest = write ? [args[0], ...args.slice(i)] : args;
		if (write) {
			if (rest.length !== (verb === "set" ? 3 : 2) || (flags.length && verb !== "set") || !["--user", "--project"].includes(rest[0]) || !rest[1] || rest[1].split(".").some((k) => !k)) fail(usage, 2);
		} else if (verb !== "view" && !argv.slice(1).every((a) => a === "--user" || a === "--json")) fail(usage, 2);
		if (write && env.ROUNDHOUSE_MANAGED === "1") fail("roundhouse config set and unset are the human's: they refuse in a loop's session (ROUNDHOUSE_MANAGED=1). Nothing changed.");
		if (bound) { const why = await notProject(run, cwd, env, bound); if (why) fail(`${why} Nothing changed.`); }

		if (verb === "view") {
			const deps = { env, run, alive };
			const user = await report({ ...deps, cwd }, true);
			// --names: unreadable, or a blank name, is the folder's name
			const ni = args.indexOf("--names");
			let names: unknown = {};
			if (ni >= 0) try { names = JSON.parse(args[ni + 1]) ?? {}; } catch {}
			const label = (dir: string) => { const n = isObject(names) ? names[dir] : undefined; return typeof n === "string" && n.trim() ? n : undefined; };
			const page = async (dir: string): Promise<ProjectPage> => {
				try { return { dir, name: label(dir) ?? basename(dir), label: label(dir), report: await report({ ...deps, cwd: dir }, false) }; }
				catch (e) { return { dir, name: label(dir) ?? basename(dir), error: isObject(e) && e.why === "unset" ? "Set up first" : errorMessage(e) }; }
			};
			const dirs = args.filter((a, i) => a !== "--json" && (ni < 0 || (i !== ni && i !== ni + 1)));
			const projects = dirs.length ? await Promise.all(dirs.map(page)) : [await page(cwd)].filter((p) => !("error" in p));
			stdout(JSON.stringify(settingsView(user, projects)));
			return 0;
		}
		if (!write) {
			const r = await report({ cwd, env, run, alive }, argv.includes("--user"));
			if (argv.includes("--json")) stdout(JSON.stringify(r, null, 2));
			else {
				const w = Math.max(...r.keys.map((k) => k.key.length));
				stdout(`${r.projectFile ? `${r.projectFile} over ${r.userFile}` : r.userFile}:\n${r.keys.map((k) => `  ${k.key.padEnd(w)}  ${JSON.stringify(k.value)}  (${k.source})`).join("\n")}`);
			}
			return 0;
		}

		// one write at a time (see the header): everything it reads is read with the lock held. No lock tool (127) is a refusal like any other failure: unlocked writes could lose changes.
		const lock = join(dirname(userConfigFile(env)), "config.lock");
		mkdirSync(dirname(lock), { recursive: true });
		flock ??= (f) => fileLock(f, (name) => Bun.which(name, { PATH: env.PATH ?? "" }));
		for (const until = Date.now() + 10_000; ;) {
			const held = await flock(lock);
			if ("release" in held) { unlock = held.release; break; }
			// (127 falls to the failure below: its error names the tools and the next step)
			if (held.code !== 75) fail(`couldn't take ${lock}: ${"error" in held && held.error ? held.error : `status ${held.code}`}. Nothing changed.`);
			if (Date.now() > until) fail(`another roundhouse config write still holds ${lock}. Nothing changed: run it again once that one is done.`);
			await sleep(25);
		}
		const { userFile, readFile, user, common, state, projectFile, running, merge: validate } = await where({ cwd, env, run, alive });
		const restart = running ? " The loop running here keeps its settings until it restarts." : "";
		const [scope, key, raw] = rest, path = key.split("."), bp = boundPath(path);
		// --rev: refused when what the write is bound to changed since its rev was read (see the header)
		const unchanged = (now: unknown) => {
			if (rev === null || revOf(now) === rev) return;
			const what = bp[0] === "route" ? "The route" : bp[0] === "tasks" && bp.length > 1 ? `Task ${bp[1]}` : key;
			fail(`${what} changed since it was shown: ${now === undefined ? "it isn't set now" : `it is ${JSON.stringify(now)} now`}. Nothing changed: look at it again, then write once more.`);
		};
		const merge = (p: unknown, u: unknown) => {
			try { return validate(p, u); } catch (e) {
				if (path[0] !== "route" || path.length < 2 || !/route\.tiers/.test(errorMessage(e))) throw e;
				fail(`${errorMessage(e).replace(/\. Nothing changed\.$/, "")}: set route in one step: roundhouse config set ${scope} route '{"tiers":{"light":"<selector>","standard":"<selector>","heavy":"<selector>"}}'. Nothing changed.`);
			}
		};
		let value: unknown;
		if (verb === "set" && text) value = fromText(key, raw);
		else if (verb === "set") try {
			value = JSON.parse(raw);
			// a string key's bare word is that text, even one that reads as JSON (command true)
			if (schemaOf(key)?.type === "string" && typeof value !== "string") value = raw;
		} catch {
			// A bare word for a text or choice key is that text (model.judge x); anything else must be JSON.
			if (/^(string|enum)(\|null)?$/.test(schemaOf(key)?.type ?? "")) value = raw;
			else fail(`${JSON.stringify(raw)} isn't JSON: quote a string ('"x"'). Nothing changed.`, 2);
		}
		const said = value !== undefined ? `set ${key} to ${JSON.stringify(value)}` : `unset ${key}`;

		if (scope === "--user") {
			unchanged(leaf(user, bp));
			if (verb === "unset" && leaf(user, path) === undefined) { stdout(`${key} isn't set in ${userFile}. Nothing changed.`); return 0; }
			const next = edited(user, path, value);
			const here = projectFile ? readFile(projectFile, null) : null;
			merge(here, next);
			mkdirSync(dirname(userFile), { recursive: true });
			atomicWrite(userFile, `${JSON.stringify(next, null, 2)}\n`);
			stdout(`${userFile}: ${said}. It applies at the next loop start.${restart}`);
			return 0;
		}

		if (!common) fail("roundhouse config --project: not in a git repository. Nothing changed.");
		// the main commit read is the one the new commit builds on: main moved since is refused (commitToMain)
		const head = await run(["git", "rev-parse", "--verify", "-q", "refs/heads/main^{commit}"], { cwd, env });
		const shown = head.code ? head : await run(["git", "show", `${head.out}:${CONFIG}`], { cwd, env, trim: false });
		let base: unknown;
		try { base = shown.code ? null : JSON.parse(shown.out); } catch (e) { fail(`main's committed ${CONFIG} isn't valid JSON: ${errorMessage(e)}. Nothing changed.`); }
		if (base === null) fail(`main has no committed ${CONFIG}: run roundhouse init and commit it. Nothing changed.`);
		// a task main lacks: built in its draft until it has a trigger and an action (see the header)
		const name = path[0] === "tasks" && path.length > 1 ? path[1] : null;
		const baseTasks = isObject(base) ? base.tasks : undefined;
		const drafts = name ? readDrafts(state) : {}, inMain = name !== null && isObject(baseTasks) && name in baseTasks;
		unchanged(name === null ? leaf(base, bp) : isObject(baseTasks) && inMain ? baseTasks[name] : drafts[name]);
		if (fresh && (name ? inMain || name in drafts : leaf(base, path) !== undefined)) fail(`${name ? `tasks.${name}: a task named ${name} exists already` : `${key} is set already`}. Nothing changed.`);
		const keepDrafts = async (d: Obj) => {
			const file = draftsFile((await requireState(run, cwd, { env }).catch((e: unknown) => fail(`${errorMessage(e)}. Nothing changed.`))).dir);
			atomicWrite(file, `${JSON.stringify(d, null, 2)}\n`);
			return file;
		};
		let task: unknown;
		if (name && !inMain && (name in drafts || verb === "set")) {
			task = path.length === 2 ? value : edited(isObject(drafts[name]) ? drafts[name] : {}, path.slice(2), value);
			if (task === undefined || (isObject(task) && !Object.keys(task).length)) {
				const { [name]: _, ...left } = drafts;
				await keepDrafts(left);
				stdout(`${key}: the draft task ${name} is removed. Main is unchanged.`);
				return 0;
			}
			const taskObj = isObject(task) ? task : null;
			const needs = taskObj ? [!("every" in taskObj || "at" in taskObj) && "a trigger (every or at)", !("command" in taskObj || "issue" in taskObj) && "an action (command or issue)"].filter(Boolean) : [];
			if (taskObj && needs.length) {
				// any problem but the missing parts is refused: checked with stand-ins for them
				merge(edited(base, ["tasks", name], { ...(!("every" in taskObj || "at" in taskObj) && { every: 60 }), ...(!("command" in taskObj || "issue" in taskObj) && { command: "true" }), ...taskObj }), user);
				let why = "";
				try { mergeConfig(edited(base, ["tasks", name], task), user, { projectFile: CONFIG, userFile }); } catch (e) { why = ` (${errorMessage(e)})`; }
				const file = await keepDrafts({ ...drafts, [name]: task });
				stdout(`${key}: ${said}, kept as a draft in ${file}${why}. Main gets tasks.${name} once it has ${needs.join(" and ")}.`);
				return 0;
			}
		}
		if (value === undefined && leaf(base, path) === undefined) { stdout(`${key} isn't set in main's ${CONFIG}. Nothing changed.`); return 0; }
		const next = edited(base, name !== null && task !== undefined ? ["tasks", name] : path, task !== undefined ? task : value);
		merge(next, user);
		const mainWt = await mainWorktree(must);
		if (mainWt && (await must(["git", "status", "--porcelain", "--", CONFIG], { cwd: mainWt })).trim())
			fail(`${join(mainWt, CONFIG)} has local changes: commit or discard them first, so main's committed copy is the one changed. Nothing changed.`);
		tmp = mkdtempSync(join(tmpdir(), "roundhouse-config-"));
		const file = join(tmp, CONFIG), indent = /^\t/m.test(shown.out) ? "\t" : 2;
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, `${JSON.stringify(next, null, indent)}\n`);
		const message = `roundhouse config: ${verb} ${key}`;
		const { commit, moved } = await commitToMain({ run, must, cwd, env, tmp, message, reason: message, base: head.out, stage: async (index: CommandOptions) => {
			const blob = (await must(["git", "hash-object", "-w", file])).trim();
			await must(["git", "update-index", "--add", "--cacheinfo", `100644,${blob},${CONFIG}`], index);
		} });
		if (moved.code) fail(`couldn't move main to the new commit (${moved.err || moved.out}). Main is untouched, keeping what moved it: look at ${key} again, then run it again.`);
		if (name && name in drafts) { const { [name]: _, ...left } = drafts; await keepDrafts(left); }
		stdout(`${CONFIG}: ${said}, committed to main as ${commit.slice(0, 12)}. Not pushed: the next roundhouse merge pushes main. It applies at the next loop start.${restart}`);
		return 0;
	} catch (e) {
		stderr(errorMessage(e));
		return isObject(e) && typeof e.code === "number" ? e.code : 1;
	} finally {
		unlock?.();
		if (tmp) rmSync(tmp, { recursive: true, force: true });
	}
}
