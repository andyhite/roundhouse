// settingsView(user, projects): the block's settings page (a Tern `prefs` node, tern/host/main.luau's settingsNode), from what
// `roundhouse config --json` reports (src/config/config.ts report): user is the --user report, projects [{ dir, name,
// report }] for each listed project (name what it shows under), or [{ dir,
// name, error }] for one that can't be read (its page disabled with the error).
// Returns { pages, leads, sections }:
// - pages: Global (the user config), then each project under the Projects group; `changed` is how many leaves that
//   scope's file sets.
// - leads: page id -> the line under its title, while a loop it affects runs.
// - sections: every page's, each with its `page`; a row id is `<key>@<page id>` (a page id is "global" or the
//   project's dir), so a search across pages names each row apart. A row's control follows its schema: boolean a
//   switch, enum a choice, integer a stepper, the rest text (a list comma-separated). A text row holds only what its
//   file sets: what applies without it (the default, or a project's inherited value) is its placeholder. A project row
//   shows the effective value, `changed` when the project file sets it, and `defaultLabel` the value it falls back to
//   and where from. A page
//   whose loop runs starts with an Applying section: Restart (Restart all on Global, for the loops running).
// A project's page has no Name row: the display name is the Dashboard's project dialog's, not a config key.
// Writes: a row carries the `roundhouse config` argv its action runs, scope flag and route JSON included; tern/host/main.luau
// runs it as given (in the page's repo, Global's in HOME) and builds none itself. An argv element is a string, a part,
// or a list of parts joined into one: a part is a string, { value: true } (the text the row's change carries, as typed)
// or { draft: <row id> } (that draft row's text, trimmed; JSON-encoded with json: true). A leaf row's `set` is its
// change (`config set --<scope> --text <key> <value>`, fromText reads it), `unset` its Reset and a choice's Not set.
// Routing: a route needs all three tiers at once, so a page with no route (none applies there) can't
// write its leaves one at a time. Its Routing section then holds only those three, as rows marked `draft` whose text the
// block keeps, and a Turn on routing row (act route-on) whose `needs` are their row ids: once all three hold something
// the block runs its `run`, the three as one `route`. A page with a route edits each leaf, and its Turn off routing row
// (act route-off) runs its `run`: unset the file's route, or set it null where a user route would apply.
// A row is named by its schema label; its hint is the doc line with the keypath after
// it, so the search (on label and hint) finds a row by either. A choice's options carry the schema's optionLabels; the
// value stays raw.
// Tasks (a project's page only: they are project-only): a Tasks section with a New task draft row and Add task (act
// task-add, its `needs` the name row; `run` writes the task, `then` the row the block edits next), then a section
// per task (main's, then this clone's drafts), titled by its name: its head (act task-run: Run now, `task` its name,
// `wait` the ms it may take; disabled for a draft, or while a run of it holds it), Trigger and Action choices whose
// `swaps` are the one write each other option makes (`swaps[value]` the argv setting the whole task as JSON; `then[value]`
// the row the block edits after it), the trigger's stepper or HH:MM field, Only if, the action's rows, and Remove (act
// task-remove, `run` what it unsets, `confirm` the row it shows once pressed, until a second press removes it).
// A `then` row is { id, set } (id parts like an argv element's), so the block can edit and write it before the read
// that draws it.
// A row whose write is bound to what was reviewed carries its `rev` (config --json's, see src/config/config.ts): a leaf
// row its key's, a routing row the route's, a task's rows (but Run now) the task's. A write may pass it as --rev.

import type { ConfigReport, ReportKey, TaskReport } from "./config.ts";
import { isObject } from "./load.ts";

type Obj = Record<string, unknown>;
// A row of a section: id and control always, the rest (hint, run, draft, needs, swaps, …) as the block reads them.
type Row = { id: string; label?: string | null; control: Obj; [extra: string]: unknown };
export type Section = { id: string; title: string; page: string; rows: Row[] };
type Page = { id: string; label: string; icon: string; changed?: number; group?: string; disabled?: string };
export type SettingsView = { pages: Page[]; leads: Record<string, string>; sections: Section[] };
// One listed project: its report, or why it can't be read.
export type ProjectPage = { dir: string; name: string; label?: string; report: ConfigReport; error?: undefined } | { dir: string; name: string; label?: undefined; report?: undefined; error: string };
const SECTIONS: [string, string, (k: string) => boolean][] = [
	["models", "Models", (k) => k.startsWith("model.")],
	["routing", "Routing", (k) => k.startsWith("route.")],
	["budget", "Budget and limits", (k) => /^(budget|limits)\.|^(holdWhenLocked|keepAwake)$/.test(k)],
	["checks", "Checks", (k) => /^(check|precheck|lock)$|^checks\./.test(k)],
	["worktrees", "Worktrees", (k) => ["worktrees", "shared", "clone"].includes(k)],
	["publishing", "Publishing", (k) => ["push", "integration", "publish", "autoMerge"].includes(k)],
	["intake", "Intake and questions", (k) => k === "authors" || /^(intake|ask)\./.test(k)],
	["source", "Source", (k) => k.startsWith("source.")],
	["board", "Board", (k) => k.startsWith("board.")],
	["notifications", "Notifications", (k) => k === "notify"],
	["mcp", "MCP servers", (k) => k === "mcpServers"],
];
// The leaves a route can't be without (routeProblem in src/config/load.ts), written together by Turn on routing.
const ROUTE_NEEDS = /^route\.tiers\./;
const RESTART = "Running loops read settings when they start";
// Steppers whose unit is too small to step by one.
const STEPS: Record<string, number> = { "ask.timeoutSeconds": 60 };
const scope = (page: string) => (page === "global" ? "--user" : "--project");
// A leaf row's writes (see the header).
const writes = (page: string, key: string) => ({ set: ["config", "set", scope(page), "--text", key, { value: true }], unset: ["config", "unset", scope(page), key] });

const shown = (v: unknown) => (v === null || v === undefined ? "not set" : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join(", ") || "none" : typeof v === "object" ? JSON.stringify(v) : String(v));
const hint = (k: { doc: string; key: string }) => `${k.doc} (${k.key})`;
const text = (v: unknown) => (v === null || v === undefined ? "" : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v));
// What an unset key falls back to past its schema default (resolveModels in src/config/models.ts): a role's model to the page's Default
// model, and that to omp's own default role, @default.
const fallback = (keys: ReportKey[], k: ReportKey, inherited: unknown) => inherited
	?? (/^model\.(generator|evaluator)$/.test(k.key) ? keys.find((x) => x.key === "model.default")?.value : null)
	?? (/^model\.(default|generator|evaluator)$/.test(k.key) ? "@default" : null);

// One key's control: set is what this scope's file sets (undefined when unset), inherited what applies without it.
export function control(k: ReportKey, set: unknown, inherited: unknown): Obj {
	// a file's null turns a setting off: the loop reads the default
	const value = set === undefined ? inherited : set ?? k.default;
	if (k.type === "boolean") return { k: "switch", on: value === true };
	if (k.type === "enum") {
		const options = [...(k.default === null ? [{ value: "", label: "Not set" }] : []), ...(k.enum ?? []).map((v) => ({ value: v, label: k.optionLabels?.[v] ?? v }))];
		return { k: "choice", value: value ?? "", options };
	}
	if (k.type === "integer") return { k: "number", value: value ?? k.default ?? k.min ?? 0, min: k.min, max: k.max, step: STEPS[k.key] ?? 1 };
	return { k: "text", value: text(set), mono: true, placeholder: text(inherited) || (k.key === "mcpServers" ? "Every server omp finds (comma-separated to limit)" : k.type === "string[]" ? "None (comma-separated)" : "Not set") };
}

// The models a route replaces: with one, every role launches on a tier (a failed judgment on the standard one).
const ROLE_MODELS = /^model\.(default|generator|evaluator)$/;
// A page's sections. off: how its Turn off routing removes the route, "unset" or "null" (see the header). A routed page
// leaves out the role models, which nothing it launches runs.
function rows(page: string, keys: ReportKey[], row: (k: ReportKey) => Row, off: "unset" | "null"): Section[] {
	const light = keys.find((k) => k.key === "route.tiers.light"), routed = light?.value != null, rev = light?.rev;
	return SECTIONS.map(([id, title, has]) => {
		// autoMerge only acts on a merge request: with merge as the publish method nothing reads it, so it isn't offered
		const merging = keys.find((k) => k.key === "publish")?.value !== "merge-request";
		let list = keys.filter((k) => has(k.key) && !(routed && ROLE_MODELS.test(k.key)) && !(merging && k.key === "autoMerge")).map(row);
		if (id === "routing" && routed) list.push({ id: `route-off@${page}`, label: "Turn off routing", hint: "Removes the route: sessions run on the Models section's models.", rev, run: off === "null" ? ["config", "set", scope(page), "route", "null"] : ["config", "unset", scope(page), "route"], control: { k: "action", act: "route-off", label: "Turn off" } });
		else if (id === "routing") {
			const tiers = keys.filter((k) => ROUTE_NEEDS.test(k.key));
			list = tiers.map((k) => ({ id: `${k.key}@${page}`, label: k.label, hint: hint(k), draft: true, rev, control: { k: "text", value: "", mono: true, placeholder: "Not set" } }));
			// the route as JSON, each tier its draft's text, in the order a person reads them
			const route = ['{"tiers":{', ...tiers.flatMap((k, i) => [`${i ? "," : ""}${JSON.stringify(k.key.replace(ROUTE_NEEDS, ""))}:`, { draft: `${k.key}@${page}`, json: true }]), "}}"];
			list.push({ id: `route-on@${page}`, label: "Turn on routing", hint: "Writes the three tier models together, as one route.", needs: list.map((r) => r.id), rev, run: ["config", "set", scope(page), "route", route], control: { k: "action", act: "route-on", label: "Turn on" } });
		}
		return { id: `${id}@${page}`, title, page, rows: list };
	}).filter((s) => s.rows.length);
}

// A project page's Tasks section and a section per task (see the header). keys: the report's (its task leaves among
// them); tasks: the report's tasks.
function taskSections(dir: string, keys: ReportKey[], tasks: TaskReport[] | undefined): Section[] {
	const name = `task-name@${dir}`;
	const out: Section[] = [{ id: `tasks@${dir}`, title: "Tasks", page: dir, rows: [
		{ id: name, label: "New task", hint: `Its name: lowercase letters, digits and -. ${RESTART} (tasks too); Run now runs a task as the file has it now.`, draft: true, control: { k: "text", value: "", mono: true, placeholder: "Name" } },
		{ id: `task-add@${dir}`, label: "Add task", hint: "Adds it daily at 09:00, running the command you type next (kept in this clone until it is in).", needs: [name], run: ["config", "set", "--project", "--new", ["tasks.", { draft: name }], JSON.stringify({ at: "09:00" })],
			then: { id: ["tasks.", { draft: name }, `.command@${dir}`], set: ["config", "set", "--project", "--text", ["tasks.", { draft: name }, ".command"], { value: true }] }, control: { k: "action", act: "task-add", label: "Add task" } },
	] }];
	const priority = keys.find((x) => x.key === "intake.defaultPriority")?.value ?? 2;
	for (const t of tasks ?? []) {
		const n = t.name, task = isObject(t.task) ? t.task : {}, key = `tasks.${n}`, issue = isObject(task.issue) ? task.issue : {}, rev = t.rev;
		const k = (l: string) => { const found = keys.find((x) => x.key === `${key}.${l}`); if (!found) throw new Error(`the report has no ${key}.${l} key`); return found; };
		const id = (l: string) => `${key}.${l}@${dir}`;
		const field = (l: string, control: Obj): Row => ({ id: id(l), label: k(l).label, hint: hint(k(l)), ...writes(dir, `${key}.${l}`), rev, ...(k(l).optional && { changed: k(l).projectValue !== undefined, defaultLabel: `Default: ${shown(k(l).default)}` }), control });
		// the argv writing the whole task with drop's keys gone and add's set: a choice's one write
		const swap = (drop: string[], add: Obj) => ["config", "set", "--project", key, JSON.stringify({ ...Object.fromEntries(Object.entries(task).filter(([x]) => !drop.includes(x))), ...add })];
		const trigger = "every" in task ? "every" : "at", action = "issue" in task ? "issue" : "command";
		const needs = [!("every" in task || "at" in task) && "a trigger", !("command" in task || "issue" in task) && "an action"].filter(Boolean);
		const rows: Row[] = [
			{ id: `task-run.${n}@${dir}`, label: t.draft ? "Draft: not in the file yet" : t.line, task: n, wait: t.wait,
				hint: t.draft ? `Kept in this clone until it has ${needs.join(" and ") || "what it lacks"}; then it is written to main.` : "Its last run and when it is next due. Run now runs it as the file has it, loop running or not.",
				...(t.draft ? { disabled: "A draft can't run yet." } : t.running && { disabled: "Running now: the loop's run, or another roundhouse task run." }),
				control: { k: "action", act: "task-run", label: "Run now" } },
			{ id: id("trigger"), label: "Trigger", hint: `Every N seconds, or once a day at a local time (${key}.every or ${key}.at).`, rev,
				swaps: trigger === "every" ? { at: swap(["every"], { at: "09:00" }) } : { every: swap(["at"], { every: 3600 }) },
				control: { k: "choice", style: "segmented", value: trigger, options: [{ value: "every", label: "Every" }, { value: "at", label: "Daily at" }] } },
			trigger === "every" ? field("every", { k: "number", value: task.every, min: 60, step: 60, unit: "s" }) : field("at", { k: "text", value: text(task.at), mono: true, placeholder: "HH:MM" }),
			field("if", { k: "text", value: text(task.if), mono: true, placeholder: "Always runs" }),
			{ id: id("action"), label: "Action", hint: `Run a command, or file an issue for an agent (${key}.command or ${key}.issue).`, rev,
				swaps: action === "command" ? { issue: swap(["command", "worktree", "timeout"], { issue: { title: `Task ${n}` } }) } : { command: swap(["issue"], t.draft ? {} : { command: "true" }) },
				then: action === "command" ? { issue: { id: id("issue.title"), set: writes(dir, `${key}.issue.title`).set } } : { command: { id: id("command"), set: writes(dir, `${key}.command`).set } },
				control: { k: "choice", style: "segmented", value: action, options: [{ value: "command", label: "Command" }, { value: "issue", label: "Issue" }] } },
			...(action === "command" ? [
				field("command", { k: "text", value: text(task.command), mono: true, placeholder: "Not set" }),
				field("worktree", { k: "switch", on: task.worktree === true }),
				field("timeout", { k: "number", value: task.timeout ?? 600, min: 60, step: 60, unit: "s" }),
			] : [
				field("issue.title", { k: "text", value: text(issue.title), placeholder: "Not set" }),
				field("issue.body", { k: "text", value: text(issue.body), placeholder: "None" }),
				field("issue.priority", { k: "number", value: issue.priority ?? priority, min: 0, max: 4 }),
				field("issue.labels", { k: "text", value: text(issue.labels), placeholder: "None (comma-separated)" }),
			]),
			{ id: `task-remove.${n}@${dir}`, label: "Remove task", hint: t.draft ? "Drops the draft." : `Removes ${n} from main's .roundhouse/config.json.`, rev, run: ["config", "unset", "--project", key],
				confirm: { label: `Remove ${n}?`, hint: "Press Remove again to remove it; Esc keeps it.", button: "Remove" },
				control: { k: "action", act: "task-remove", label: "Remove…" } },
		];
		out.push({ id: `task.${n}@${dir}`, title: n, page: dir, rows });
	}
	return out;
}

export function settingsView(user: ConfigReport, projects: ProjectPage[]): SettingsView {
	const running = projects.filter((p) => p.report?.running);
	const pages: Page[] = [{ id: "global", label: "Global", icon: "globe", changed: user.keys.filter((k) => k.userValue !== undefined).length }];
	const leads: Record<string, string> = {};
	const sections: Section[] = [];
	if (running.length) {
		leads.global = `${RESTART}. Running now: ${running.map((p) => p.name).join(", ")}.`;
		sections.push({ id: "applying@global", title: "Applying", page: "global", rows: [{ id: "restart-all@global", label: "Restart all", hint: `Restarts ${running.map((p) => p.name).join(", ")}.`, control: { k: "action", act: "restart-all", label: "Restart all" } }] });
	}
	sections.push(...rows("global", user.keys, (k) => ({
		id: `${k.key}@global`, label: k.label, hint: hint(k), ...writes("global", k.key), rev: k.rev,
		changed: k.userValue !== undefined, defaultLabel: `Default: ${shown(k.default)}`,
		control: control(k, k.userValue, fallback(user.keys, k, k.default)),
	}), "unset"));
	for (const p of projects) {
		if (!p.report) {
			pages.push({ id: p.dir, label: p.name, group: "Projects", icon: "folder", disabled: p.error });
			continue;
		}
		const keys = p.report.keys;
		pages.push({ id: p.dir, label: p.name, group: "Projects", icon: "folder", changed: keys.filter((k) => k.projectValue !== undefined && !k.task).length });
		if (p.report.running) {
			leads[p.dir] = `${RESTART}. This project's loop is running.`;
			sections.push({ id: `applying@${p.dir}`, title: "Applying", page: p.dir, rows: [{ id: `restart@${p.dir}`, label: "Restart loop", hint: RESTART, control: { k: "action", act: "restart", label: "Restart" } }] });
		}
		const userRoute = keys.find((k) => k.key === "route.tiers.light")?.userValue != null;
		sections.push(...rows(p.dir, keys, (k) => ({
			id: `${k.key}@${p.dir}`, label: k.label, hint: hint(k), ...writes(p.dir, k.key), rev: k.rev,
			changed: k.projectValue !== undefined,
			defaultLabel: k.user && k.userValue !== undefined ? `Global: ${shown(k.userValue)}` : `Default: ${shown(k.default)}`,
			control: control(k, k.projectValue, fallback(keys, k, k.user && k.userValue !== undefined ? k.userValue : k.default)),
		}), userRoute ? "null" : "unset"));
		sections.push(...taskSections(p.dir, keys, p.report.tasks));
	}
	return { pages, leads, sections };
}
